struct IrradianceProbe {
	average: vec4f,
	directionX: vec4f,
	directionY: vec4f,
	directionZ: vec4f,
};

const PROBE_HEIGHT_LOW = 0.080;
const PROBE_HEIGHT_HIGH = 0.254;
const PROBE_ROOM_SPREAD = 0.61;
const PROBE_RAY_DISTANCE = 3.6;
const PROBE_WORKGROUP_SIZE = 64u;
const PROBE_SAMPLES = 2u * PROBE_WORKGROUP_SIZE;
const INDIRECT_FLOOR = vec3f(0.006, 0.010, 0.012);

@group(0) @binding(2) var<storage, read> irradianceProbes: array<IrradianceProbe>;
@group(0) @binding(3) var<storage, read_write> bakedIrradianceProbes: array<IrradianceProbe>;
var<workgroup> probeSamples: array<IrradianceProbe, PROBE_WORKGROUP_SIZE>;

fn firstProbeIndex(cell: vec2i) -> u32 {
	return PROBES_PER_ROOM * u32(cell.x + cell.y * GRID_SIZE);
}

fn roomProbeOwner(room: Room, cell: vec2i) -> vec2i {
	return vec2i(floor(cellCenter(cell) + room.centerOffset - room.halfExtent));
}

fn roomProbeLowerHeight(room: Room) -> f32 {
	return select(PROBE_HEIGHT_LOW, -0.24, isBridge(room));
}

fn roomProbeUpperHeight(room: Room) -> f32 {
	return select(PROBE_HEIGHT_HIGH, 0.48 * room.ceiling, room.joinedDoors != 0u || isBridge(room));
}

fn incomingAtProbe(index: u32, normal: vec3f) -> vec3f {
	let probe = irradianceProbes[index];
	return max(vec3f(0.0), probe.average.rgb
		+ probe.directionX.rgb * normal.x + probe.directionY.rgb * normal.y + probe.directionZ.rgb * normal.z);
}

fn interpolateRoomProbes(index: u32, normal: vec3f, position: vec2f) -> vec3f {
	let near = mix(incomingAtProbe(index, normal), incomingAtProbe(index + 1u, normal), position.x);
	let far = mix(incomingAtProbe(index + 2u, normal), incomingAtProbe(index + 3u, normal), position.x);
	return mix(near, far, position.y);
}

fn indirectLightAt(room: Room, cell: vec2i, local: vec3f, normal: vec3f) -> vec3f {
	if (frame.lightIntensity <= 0.0) { return INDIRECT_FLOOR; }
	let roomPosition = clamp(0.5 + (local.xz - room.centerOffset) / (2.0 * PROBE_ROOM_SPREAD * room.halfExtent), vec2f(0.0), vec2f(1.0));
	let first = firstProbeIndex(roomProbeOwner(room, cell));
	let alongX = abs(local.x) > abs(local.z);
	let along = select(local.z, local.x, alongX);
	let across = select(local.x, local.z, alongX);
	let positiveDoor = select(DOOR_POSITIVE_Z, DOOR_POSITIVE_X, alongX);
	let negativeDoor = select(DOOR_NEGATIVE_Z, DOOR_NEGATIVE_X, alongX);
	let exitDoor = select(negativeDoor, positiveDoor, along > 0.0);
	var openingLight = vec3f(0.0);
	var openingWeight = 0.0;
	if ((room.doors & exitDoor) != 0u && (exitDoor & room.joinedDoors) == 0u) {
		let centerOnAxis = select(room.centerOffset.y, room.centerOffset.x, alongX);
		let roomEdge = select(room.halfExtent.y, room.halfExtent.x, alongX) + select(-centerOnAxis, centerOnAxis, along > 0.0);
		openingWeight = smoothstep(min(roomEdge, 0.32), 0.5, abs(along))
			* (1.0 - smoothstep(CORRIDOR_HALF_WIDTH, 0.22, abs(across)));
		if (openingWeight > 0.0) {
			// 開口は+X/+Z側だけを計算し、開口を挟む両側が同じバッファ位置を読む。
			let axisStep = select(vec2i(0, 1), vec2i(1, 0), alongX);
			let owner = cell - select(axisStep, vec2i(0), along > 0.0);
			let portal = firstProbeIndex(owner) + select(10u, 8u, alongX);
			let betweenHeights = clamp((local.y - PROBE_HEIGHT_LOW) / (PROBE_HEIGHT_HIGH - PROBE_HEIGHT_LOW), 0.0, 1.0);
			openingLight = mix(incomingAtProbe(portal, normal), incomingAtProbe(portal + 1u, normal), betweenHeights);
		}
	}
	var lighting = openingLight;
	if (openingWeight < 1.0) {
		let lower = interpolateRoomProbes(first, normal, roomPosition);
		let upper = interpolateRoomProbes(first + 4u, normal, roomPosition);
		let lowerHeight = roomProbeLowerHeight(room);
		let betweenHeights = clamp((local.y - lowerHeight) / (roomProbeUpperHeight(room) - lowerHeight), 0.0, 1.0);
		lighting = mix(mix(lower, upper, betweenHeights), openingLight, openingWeight);
	}
	return INDIRECT_FLOOR + frame.lightIntensity * lighting;
}

fn unitDiffuseRadiance(room: Room, cell: vec2i, position: vec3f, normal: vec3f, albedo: vec3f) -> vec3f {
	let cosine = dot(normal, lightDirection(room));
	if (cosine <= 0.0) { return vec3f(0.0); }
	let direct = cosine * unitDaylight(room, position, normal, cell);
	return DAYLIGHT * albedo * direct;
}

fn bakedAlbedo(room: Room, position: vec3f, normal: vec3f) -> vec3f {
	// ベイクでは床と壁を固定し、水没したタイルへ届く光は水による平均的な吸収を反映する。
	let waterTint = select(vec3f(1.0), vec3f(0.42, 0.72, 0.78), hasWater(room) && position.y < WATER_HEIGHT);
	return waterTint * tileMaterial(position, normal, 0.016).albedo;
}

fn sampleProbePath(origin: vec3f, direction: vec3f, sampleIndex: u32) -> vec3f {
	var radiance = vec3f(0.0);
	var throughput = vec3f(1.0);
	var rayOrigin = origin;
	var rayDirection = direction;
	// 採光口を直接見通す光と、床・壁から回り込む最大2回の拡散反射を集める。
	for (var bounce = 0u; bounce < 2u; bounce++) {
		let hit = traceScene(rayOrigin, rayDirection, PROBE_RAY_DISTANCE, 56u, false, false);
		if (hit.surface != SOLID) { break; }
		let room = readRoom(hit.cell);
		let position = rayOrigin + rayDirection * hit.distance;
		let center = cellCenter(hit.cell);
		let local = position - vec3f(center.x, 0.0, center.y);
		if (hitsDaylightOpening(room, local)) {
			radiance += throughput * unitOpeningRadiance(room);
			break;
		}
		let normal = solidNormal(room, local);
		let albedo = bakedAlbedo(room, position, normal);
		radiance += throughput * unitDiffuseRadiance(room, hit.cell, position, normal, albedo);
		if (bounce == 1u || dot(normal, normal) < 0.5) { break; }

		let index = f32(sampleIndex) + 0.5;
		let radiusSquared = fract(index * 0.75487767);
		let angle = 6.2831853 * fract(index * 0.56984029);
		let tangent = normalize(cross(select(UP, vec3f(1.0, 0.0, 0.0), abs(normal.y) > 0.8), normal));
		let bitangent = cross(normal, tangent);
		rayDirection = sqrt(1.0 - radiusSquared) * normal
			+ sqrt(radiusSquared) * (cos(angle) * tangent + sin(angle) * bitangent);
		rayOrigin = position + SURFACE_BIAS * normal;
		throughput *= albedo;
	}
	return radiance;
}

@compute @workgroup_size(PROBE_WORKGROUP_SIZE)
fn bakeIndirectLight(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
	let roomIndex = group.x / PROBES_PER_ROOM;
	let probe = group.x % PROBES_PER_ROOM;
	let cell = vec2i(i32(roomIndex) % GRID_SIZE, i32(roomIndex) / GRID_SIZE);
	let room = readRoom(cell);
	if (room.halfExtent.x <= 0.0) { return; }
	var origin = cellCenter(cell);
	var upper = false;
	var lowerHeight = PROBE_HEIGHT_LOW;
	var upperHeight = PROBE_HEIGHT_HIGH;
	if (probe < 8u) {
		// 大部屋では物理的な部屋の端の区画だけがプローブを計算し、他の区画も同じ照明を補間する。
		if (any(roomProbeOwner(room, cell) != cell)) { return; }
		let sideX = select(-1.0, 1.0, (probe & 1u) != 0u);
		let sideZ = select(-1.0, 1.0, (probe & 2u) != 0u);
		origin += room.centerOffset + room.halfExtent * PROBE_ROOM_SPREAD * vec2f(sideX, sideZ);
		upper = probe >= 4u;
		lowerHeight = roomProbeLowerHeight(room);
		upperHeight = roomProbeUpperHeight(room);
	} else {
		let alongX = probe < 10u;
		let door = select(DOOR_POSITIVE_Z, DOOR_POSITIVE_X, alongX);
		if ((room.doors & door) == 0u || (door & room.joinedDoors) != 0u) { return; }
		origin += select(vec2f(0.0, 0.5), vec2f(0.5, 0.0), alongX);
		upper = (probe & 1u) != 0u;
	}
	let position = vec3f(origin.x, select(lowerHeight, upperHeight, upper), origin.y);
	var average = vec3f(0.0);
	var directionX = vec3f(0.0);
	var directionY = vec3f(0.0);
	var directionZ = vec3f(0.0);
	for (var sampleIndex = lane; sampleIndex < PROBE_SAMPLES; sampleIndex += PROBE_WORKGROUP_SIZE) {
		let index = f32(sampleIndex) + 0.5;
		let y = 1.0 - 2.0 * index / f32(PROBE_SAMPLES);
		let angle = 6.2831853 * fract(index * 0.61803399);
		let radial = sqrt(max(0.0, 1.0 - y * y));
		let direction = vec3f(radial * cos(angle), y, radial * sin(angle));
		let light = sampleProbePath(position, direction, sampleIndex);
		average += light;
		directionX += light * direction.x;
		directionY += light * direction.y;
		directionZ += light * direction.z;
	}
	// 球面調和関数の定数項と一次項を残す。描画時に法線方向の拡散照度を取り出せる。
	probeSamples[lane] = IrradianceProbe(vec4f(average, 0.0), vec4f(directionX, 0.0),
		vec4f(directionY, 0.0), vec4f(directionZ, 0.0));
	workgroupBarrier();
	for (var stride = PROBE_WORKGROUP_SIZE / 2u; stride > 0u; stride >>= 1u) {
		if (lane < stride) {
			let other = probeSamples[lane + stride];
			probeSamples[lane].average += other.average;
			probeSamples[lane].directionX += other.directionX;
			probeSamples[lane].directionY += other.directionY;
			probeSamples[lane].directionZ += other.directionZ;
		}
		workgroupBarrier();
	}
	if (lane == 0u) {
		let total = probeSamples[0];
		let weight = 1.0 / f32(PROBE_SAMPLES);
		bakedIrradianceProbes[group.x] = IrradianceProbe(total.average * weight, total.directionX * (2.0 * weight),
			total.directionY * (2.0 * weight), total.directionZ * (2.0 * weight));
	}
}
