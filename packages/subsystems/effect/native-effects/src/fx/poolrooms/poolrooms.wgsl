struct Frame {
	camera: vec3f,
	wavePhase: f32,
	forward: vec3f,
	pixelAngle: f32,
	right: vec3f,
	lightIntensity: f32,
	up: vec3f,
	causticsStrength: f32,
	tileGloss: f32,
	flashlightIntensity: f32,
	flashlightSourceSize: f32,
};

struct Room {
	halfExtent: vec2f,
	ceiling: f32,
	doors: u32,
	poolHalfExtent: vec2f,
	pillarRadius: f32,
	skylightStrength: f32,
	skylightCenter: vec2f,
	lightSlope: vec2f,
	portalLight: vec4f,
};

struct Level {
	rooms: array<Room, ROOM_COUNT>,
};

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<uniform> level: Level;

const EPSILON = 0.00032;
const SURFACE_BIAS = 3.0 * EPSILON;
const VIEW_DISTANCE = 6.0;
const FLOOR_REFLECTION_DISTANCE = 2.4;
const CORRIDOR_HALF_WIDTH = 0.122;
const ARCH_SPRING_HEIGHT = 0.224;
const POOL_FLOOR = -0.118;
const WATER_HEIGHT = -0.014;
const SKYLIGHT_DEPTH = 0.070;
const SKYLIGHT_HALF_EXTENT = vec2f(0.132, 0.106);
const DAYLIGHT = vec3f(1.0, 0.96, 0.83);
const FLASHLIGHT_COLOR = vec3f(0.90, 0.96, 1.0);
const DISTANT_COLOR = vec3f(0.0025, 0.005, 0.006);
const UP = vec3f(0.0, 1.0, 0.0);

const MISS = 0u;
const SOLID = 1u;
const WATER = 2u;

struct Hit {
	distance: f32,
	cell: vec2i,
	surface: u32,
	scatteredLight: f32,
};

fn readRoom(cell: vec2i) -> Room {
	return level.rooms[u32(cell.x + cell.y * GRID_SIZE)];
}

fn roomCenter(cell: vec2i) -> vec2f {
	return vec2f(cell) + 0.5;
}

fn rectangleClearance(position: vec2f, halfExtent: vec2f) -> f32 {
	let margins = halfExtent - abs(position);
	return min(margins.x, margins.y);
}

fn ambientIllumination(room: Room, position: vec3f) -> f32 {
	if (frame.lightIntensity <= 0.0) { return 0.022; }
	let axial = vec4f(0.5 - position.x, 0.5 + position.x, 0.5 - position.z, 0.5 + position.z);
	let acrossPortal = position.zzxx;
	let throughPortals = room.portalLight * exp(-AMBIENT_FALLOFF * sqrt(axial * axial + acrossPortal * acrossPortal));
	let fromDoor = max(max(throughPortals.x, throughPortals.y), max(throughPortals.z, throughPortals.w));
	let distanceToSkylight = length(vec3f(position.xz - room.skylightCenter, room.ceiling - position.y));
	let fromSkylight = 1.27 * room.skylightStrength * exp(-AMBIENT_FALLOFF * distanceToSkylight);
	let alongX = abs(position.x) > abs(position.z);
	let along = select(position.z, position.x, alongX);
	let across = select(position.x, position.z, alongX);
	let portal = select(2u, 0u, alongX) + select(1u, 0u, along >= 0.0);
	var blend = 0.0;
	if (room.portalLight[portal] > 0.0) {
		// 区画の境界に近い通路では、両側の部屋に共通する開口からの光へ滑らかに寄せる。
		blend = smoothstep(0.31, 0.5, abs(along)) * (1.0 - smoothstep(CORRIDOR_HALF_WIDTH, 0.22, abs(across)));
	}
	return 0.022 + frame.lightIntensity * mix(max(fromDoor, fromSkylight), throughPortals[portal], blend);
}

fn archClearance(lateral: f32, height: f32) -> f32 {
	return min(height, CORRIDOR_HALF_WIDTH - length(vec2f(lateral, max(0.0, height - ARCH_SPRING_HEIGHT))));
}

fn corridorClearance(along: f32, arch: f32) -> f32 {
	// 開口を共有する通路同士が区画境界を越えて重なるため、境界に偽の壁ができない。
	return min(arch, min(along + 0.045, 0.575 - along));
}

fn solidClearance(room: Room, position: vec3f) -> f32 {
	// 空洞の合成は空洞内を正に揃えて max を取る。得られる歩幅は実際の固体までの距離を越えない。
	var clearance = min(rectangleClearance(position.xz, room.halfExtent), min(position.y, room.ceiling - position.y));
	if ((room.doors & (DOOR_POSITIVE_X | DOOR_NEGATIVE_X)) != 0u) {
		let arch = archClearance(position.z, position.y);
		if ((room.doors & DOOR_POSITIVE_X) != 0u) { clearance = max(clearance, corridorClearance(position.x, arch)); }
		if ((room.doors & DOOR_NEGATIVE_X) != 0u) { clearance = max(clearance, corridorClearance(-position.x, arch)); }
	}
	if ((room.doors & (DOOR_POSITIVE_Z | DOOR_NEGATIVE_Z)) != 0u) {
		let arch = archClearance(position.x, position.y);
		if ((room.doors & DOOR_POSITIVE_Z) != 0u) { clearance = max(clearance, corridorClearance(position.z, arch)); }
		if ((room.doors & DOOR_NEGATIVE_Z) != 0u) { clearance = max(clearance, corridorClearance(-position.z, arch)); }
	}
	if (room.poolHalfExtent.x > 0.0) {
		let pit = min(rectangleClearance(position.xz, room.poolHalfExtent), min(position.y - POOL_FLOOR, 0.08 - position.y));
		clearance = max(clearance, pit);
	}
	if (room.skylightStrength > 0.0) {
		let shaft = min(rectangleClearance(position.xz - room.skylightCenter, SKYLIGHT_HALF_EXTENT),
			min(position.y - room.ceiling + 0.07, room.ceiling + SKYLIGHT_DEPTH - position.y));
		clearance = max(clearance, shaft);
	}
	if (room.pillarRadius > 0.0) {
		let nearestPillar = abs(position.xz) - (room.halfExtent - 0.049);
		clearance = min(clearance, length(nearestPillar) - room.pillarRadius);
	}
	return clearance;
}

fn nonzeroDirection(direction: vec3f) -> vec3f {
	let magnitude = max(abs(direction), vec3f(1e-7));
	return select(-magnitude, magnitude, direction >= vec3f(0.0));
}

fn beamLight(room: Room, origin: vec3f, direction: vec3f, start: f32, end: f32) -> f32 {
	if (room.skylightStrength == 0.0 || end <= start) { return 0.0; }
	// 光の方向に沿って天窓に投影すると、斜めの光の筋を直方体としてクリップできる。
	// 各区画を抜けるときに区間長を積分するため、小さな天窓もレイの歩幅によらず見える。
	let projected = origin.xz - room.skylightCenter + room.lightSlope * (room.ceiling + 0.5 * SKYLIGHT_DEPTH - origin.y);
	let projectedDirection = direction.xz - room.lightSlope * direction.y;
	let projectedOrigin = vec3f(projected.x, origin.y, projected.y);
	let projectedRay = nonzeroDirection(vec3f(projectedDirection.x, direction.y, projectedDirection.y));
	let extent = SKYLIGHT_HALF_EXTENT - abs(room.lightSlope) * (0.5 * SKYLIGHT_DEPTH);
	let lower = (vec3f(-extent.x, 0.0, -extent.y) - projectedOrigin) / projectedRay;
	let upper = (vec3f(extent.x, room.ceiling, extent.y) - projectedOrigin) / projectedRay;
	let entry = min(lower, upper);
	let exit = max(lower, upper);
	let near = max(start, max(entry.x, max(entry.y, entry.z)));
	let far = min(end, min(exit.x, min(exit.y, exit.z)));
	let lengthInBeam = max(0.0, far - near);
	return room.skylightStrength * exp(-0.30 * near) * (1.0 - exp(-0.83 * lengthInBeam));
}

fn traceScene(origin: vec3f, direction: vec3f, maximumDistance: f32, maximumSteps: u32, includeWater: bool, includeBeam: bool) -> Hit {
	var cell = vec2i(floor(origin.xz));
	let cellStep = select(vec2i(-1), vec2i(1), direction.xz >= vec2f(0.0));
	let firstBoundary = vec2f(cell + max(cellStep, vec2i(0)));
	let inverseDirection = 1.0 / nonzeroDirection(direction).xz;
	let cellInterval = abs(inverseDirection);
	var nextBoundary = max(vec2f(0.0), (firstBoundary - origin.xz) * inverseDirection);
	var distance = 0.0;
	var remainingSteps = maximumSteps;
	var scatteredLight = 0.0;
	loop {
		if (any(cell < vec2i(0)) || any(cell >= vec2i(GRID_SIZE))) { break; }
		let room = readRoom(cell);
		if (room.halfExtent.x <= 0.0) { break; }
		let center = roomCenter(cell);
		let localOrigin = origin - vec3f(center.x, 0.0, center.y);
		let cellExit = min(nextBoundary.x, nextBoundary.y);
		var waterDistance = maximumDistance + 1.0;
		if (includeWater && room.poolHalfExtent.x > 0.0 && direction.y < -1e-6) {
			let intersection = (WATER_HEIGHT - origin.y) / direction.y;
			let footprint = localOrigin.xz + direction.xz * intersection;
			if (intersection >= distance && intersection <= cellExit && rectangleClearance(footprint, room.poolHalfExtent) > 0.0) {
				waterDistance = intersection;
			}
		}
		let entryDistance = distance;
		let limit = min(maximumDistance, min(cellExit, waterDistance));
		var surface = MISS;
		while (remainingSteps > 0u) {
			remainingSteps -= 1u;
			let clearance = solidClearance(room, localOrigin + direction * distance);
			if (clearance <= EPSILON) {
				surface = SOLID;
				break;
			}
			// 歩幅を区画の出口までに制限する。隣の部屋の壁を現在の距離場で飛び越えない。
			if (clearance >= limit - distance) {
				distance = limit;
				surface = select(MISS, WATER, limit == waterDistance);
				break;
			}
			distance += clearance;
		}
		if (includeBeam) { scatteredLight += beamLight(room, localOrigin, direction, entryDistance, distance); }
		if (surface != MISS || distance >= maximumDistance || remainingSteps == 0u) {
			return Hit(distance, cell, surface, scatteredLight);
		}
		let crossed = nextBoundary <= vec2f(cellExit);
		cell += select(vec2i(0), cellStep, crossed);
		nextBoundary += select(vec2f(0.0), cellInterval, crossed);
	}
	return Hit(distance, cell, MISS, scatteredLight);
}

fn solidNormal(room: Room, position: vec3f) -> vec3f {
	let sampleA = vec3f(1.0, -1.0, -1.0);
	let sampleB = vec3f(-1.0, -1.0, 1.0);
	let sampleC = vec3f(-1.0, 1.0, -1.0);
	let sampleD = vec3f(1.0, 1.0, 1.0);
	let gradient = sampleA * solidClearance(room, position + sampleA * EPSILON)
		+ sampleB * solidClearance(room, position + sampleB * EPSILON)
		+ sampleC * solidClearance(room, position + sampleC * EPSILON)
		+ sampleD * solidClearance(room, position + sampleD * EPSILON);
	return gradient * inverseSqrt(max(dot(gradient, gradient), 1e-12));
}

struct TileMaterial {
	albedo: vec3f,
	glaze: f32,
	glazeNormal: vec3f,
};

fn tileMaterial(position: vec3f, normal: vec3f, pixelFootprint: f32) -> TileMaterial {
	let axis = abs(normal);
	var coordinates = position.xy;
	var tileAxes = mat2x3f(vec3f(1.0, 0.0, 0.0), UP);
	if (axis.y >= max(axis.x, axis.z)) {
		coordinates = position.xz;
		tileAxes = mat2x3f(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 0.0, 1.0));
	} else if (axis.x > axis.z) {
		coordinates = position.zy;
		tileAxes = mat2x3f(vec3f(0.0, 0.0, 1.0), UP);
	}
	let tile = coordinates * 29.0;
	let fromTileCenter = fract(tile) - 0.5;
	let margins = 0.5 - abs(fromTileCenter);
	let edgeDistance = min(margins.x, margins.y);
	let filterWidth = min(0.22, max(0.006, pixelFootprint * 14.5));
	let grout = 1.0 - smoothstep(0.022 - filterWidth, 0.022 + filterWidth, edgeDistance);
	let tint = 0.95 + 0.05 * cos(dot(floor(tile), vec2f(2.39, 4.17)));
	let tileColor = mix(vec3f(0.57, 0.75, 0.69), vec3f(0.84, 0.88, 0.80), smoothstep(-0.03, 0.16, position.y));
	// タイルの縁をわずかに丸めた釉薬の法線を使い、視点の移動で反射面のハイライトが動くようにする。
	let bevel = sign(fromTileCenter) * smoothstep(vec2f(0.30), vec2f(0.48), abs(fromTileCenter));
	let normalOffset = 0.14 * (1.0 - 4.0 * filterWidth) * (tileAxes * bevel);
	let beveledNormal = normal + normalOffset - dot(normalOffset, normal) * normal;
	let glazeNormal = beveledNormal * inverseSqrt(max(dot(beveledNormal, beveledNormal), 1e-12));
	return TileMaterial(mix(tileColor * tint, vec3f(0.35, 0.50, 0.47), grout), 1.0 - grout, glazeNormal);
}

fn lightDirection(room: Room) -> vec3f {
	return normalize(vec3f(room.lightSlope.x, 1.0, room.lightSlope.y));
}

fn skylightMargin(room: Room, position: vec3f, slope: vec2f) -> f32 {
	let atOpening = position.xz - room.skylightCenter + slope * (room.ceiling - position.y);
	let atTop = atOpening + slope * SKYLIGHT_DEPTH;
	return min(rectangleClearance(atOpening, SKYLIGHT_HALF_EXTENT), rectangleClearance(atTop, SKYLIGHT_HALF_EXTENT));
}

fn visibleDaylight(room: Room, position: vec3f, normal: vec3f, cell: vec2i) -> f32 {
	if (room.skylightStrength == 0.0 || frame.lightIntensity <= 0.0 || position.y >= room.ceiling) { return 0.0; }
	let toLight = lightDirection(room);
	let center = roomCenter(cell);
	let margin = skylightMargin(room, position - vec3f(center.x, 0.0, center.y), room.lightSlope);
	if (margin <= 0.0) { return 0.0; }
	let shadowOrigin = position + normal * SURFACE_BIAS;
	let shadowLength = (room.ceiling + SKYLIGHT_DEPTH - shadowOrigin.y) / toLight.y - SURFACE_BIAS;
	let occluder = traceScene(shadowOrigin, toLight, shadowLength, 40u, false, false);
	if (occluder.surface != MISS || occluder.distance < shadowLength) { return 0.0; }
	return frame.lightIntensity * room.skylightStrength * smoothstep(0.0, 0.018, margin);
}

fn flashlightAt(position: vec3f, visibleFromCamera: bool) -> f32 {
	if (frame.flashlightIntensity <= 0.0) { return 0.0; }
	let offset = position - frame.camera;
	let distanceSquared = dot(offset, offset);
	let distance = sqrt(distanceSquared);
	let beamDirection = offset / max(distance, EPSILON);
	let cone = smoothstep(0.872, 0.977, dot(frame.forward, beamDirection));
	if (cone <= 0.0) { return 0.0; }
	if (!visibleFromCamera) {
		// 光源を視点に置くので主レイの受光点は可視性を共有できる。水面に映る面だけ遮蔽を調べる。
		let reach = max(0.0, distance - 3.0 * SURFACE_BIAS);
		let occluder = traceScene(frame.camera, beamDirection, reach, 56u, false, false);
		if (occluder.surface != MISS || occluder.distance < reach) { return 0.0; }
	}
	return frame.flashlightIntensity * cone / (1.0 + 4.0 * distanceSquared);
}

fn flashlightHighlight(cosine: f32, surfaceSpread: f32) -> f32 {
	// 光源の見かけの広がりに、材質の粗さと1画素分の角度を加えてハイライトの幅を決める。
	// 幅に応じてピークを補正し、光源を小さくしたときに反射光が狭い範囲へ集まるようにする。
	let spread = vec3f(surfaceSpread, 0.18 * frame.flashlightSourceSize, 0.58 * frame.pixelAngle);
	let exponent = 1.0 / dot(spread, spread);
	return 0.0036 * (exponent + 2.0) * pow(clamp(cosine, 0.0, 1.0), exponent);
}

fn tileEnvironmentReflection(room: Room, local: vec3f, reflected: vec3f, ambient: f32) -> vec3f {
	var radiance = ambient * mix(vec3f(0.10, 0.22, 0.22), vec3f(0.29, 0.33, 0.30), smoothstep(-0.15, 0.75, reflected.y));
	if (reflected.y > 0.035 && room.skylightStrength > 0.0 && frame.lightIntensity > 0.0 && local.y < room.ceiling
		&& rectangleClearance(local.xz, room.halfExtent) >= -EPSILON) {
		// 釉薬に映る天窓の輪郭を、反射距離と粗さに応じて広げる。
		let distance = (room.ceiling - local.y) / reflected.y;
		let blur = 0.010 + min(distance, 0.65) * mix(0.27, 0.09, frame.tileGloss);
		let margin = skylightMargin(room, local, reflected.xz / reflected.y);
		let aperture = smoothstep(-blur, blur, margin);
		radiance += aperture * DAYLIGHT * (2.8 * room.skylightStrength * frame.lightIntensity);
	}
	return radiance;
}

fn litFloorReflection(position: vec3f, normal: vec3f, reflected: vec3f, viewDistance: f32) -> vec3f {
	if (frame.lightIntensity <= 0.0 || reflected.y >= -0.015 || position.y <= SURFACE_BIAS) { return vec3f(0.0); }
	let floorDistance = -position.y / reflected.y;
	if (floorDistance >= FLOOR_REFLECTION_DISTANCE) { return vec3f(0.0); }
	let projected = position.xz + reflected.xz * floorDistance;
	let cell = vec2i(floor(projected));
	if (any(cell < vec2i(0)) || any(cell >= vec2i(GRID_SIZE))) { return vec3f(0.0); }
	let room = readRoom(cell);
	if (room.skylightStrength <= 0.0) { return vec3f(0.0); }
	let local = projected - roomCenter(cell);
	let localAbove = vec3f(local.x, 2.0 * SURFACE_BIAS, local.y);
	// 床の平面との交点を先に調べ、プールのくぼみや壁の中を受光面にしない。
	if (solidClearance(room, localAbove) <= EPSILON || solidClearance(room, vec3f(local.x, -SURFACE_BIAS, local.y)) >= 0.0) {
		return vec3f(0.0);
	}
	let floorPosition = vec3f(projected.x, 0.0, projected.y);
	let daylight = visibleDaylight(room, floorPosition, UP, cell);
	if (daylight <= 0.0) { return vec3f(0.0); }
	// 直射光のある候補だけを追跡する。通路の先も映しつつ、その間にある壁で反射を遮る。
	let origin = position + normal * SURFACE_BIAS;
	let toFloor = floorPosition + 2.0 * SURFACE_BIAS * UP - origin;
	let reach = length(toFloor);
	if (reach <= SURFACE_BIAS) { return vec3f(0.0); }
	let obstruction = traceScene(origin, toFloor / reach, reach, 64u, false, false);
	if (obstruction.surface != MISS || obstruction.distance < reach) { return vec3f(0.0); }
	let footprint = frame.pixelAngle * (viewDistance + floorDistance) / max(0.26, -reflected.y)
		+ 0.013 * (1.0 - frame.tileGloss) * floorDistance;
	let albedo = tileMaterial(floorPosition, UP, footprint).albedo;
	let falloff = exp(-0.28 * floorDistance) * (1.0 - smoothstep(0.75 * FLOOR_REFLECTION_DISTANCE, FLOOR_REFLECTION_DISTANCE, floorDistance));
	return DAYLIGHT * albedo * (daylight * lightDirection(room).y * falloff);
}

fn shadeSolid(hit: Hit, position: vec3f, direction: vec3f, viewDistance: f32, visibleFromCamera: bool) -> vec3f {
	let room = readRoom(hit.cell);
	let center = roomCenter(hit.cell);
	let local = position - vec3f(center.x, 0.0, center.y);
	if (room.skylightStrength > 0.0 && local.y > room.ceiling + SKYLIGHT_DEPTH - 2.0 * EPSILON) {
		return DAYLIGHT * (2.8 * room.skylightStrength * frame.lightIntensity);
	}
	let normal = solidNormal(room, local);
	let footprint = frame.pixelAngle * viewDistance / max(0.26, abs(dot(normal, direction)));
	let material = tileMaterial(position, normal, footprint);
	let occlusion = smoothstep(0.005, 0.069, solidClearance(room, local + 0.075 * normal));
	let illumination = ambientIllumination(room, local);
	let ambient = vec3f(0.22, 0.36, 0.35) * illumination * (0.60 + 0.40 * occlusion) * (0.86 + 0.14 * normal.y);
	let direct = max(0.0, dot(normal, lightDirection(room))) * visibleDaylight(room, position, normal, hit.cell);
	let caustics = reflectedWaterCaustics(room, local, center, normal, footprint);
	var radiance = material.albedo * (ambient + DAYLIGHT * (direct + caustics));
	let glaze = material.glaze * frame.tileGloss;
	if (glaze > 0.0) {
		let reflected = reflect(direction, material.glazeNormal);
		let grazing = 1.0 - clamp(dot(-direction, material.glazeNormal), 0.0, 1.0);
		let fresnel = 0.04 + 0.96 * pow(grazing, 5.0);
		var reflectedRadiance = tileEnvironmentReflection(room, local, reflected, illumination);
		if (visibleFromCamera && dot(normal, reflected) > 0.0) {
			reflectedRadiance += litFloorReflection(position, normal, reflected, viewDistance);
		}
		radiance += reflectedRadiance * (glaze * fresnel);
	}
	let flashlight = flashlightAt(position, visibleFromCamera);
	if (flashlight > 0.0) {
		let toCamera = normalize(frame.camera - position);
		let diffuse = max(0.0, dot(normal, toCamera));
		let halfVector = toCamera - direction;
		let halfNormal = halfVector * inverseSqrt(max(dot(halfVector, halfVector), 1e-12));
		let surfaceSpread = mix(0.108, 0.052, frame.tileGloss);
		let gloss = material.glaze * frame.tileGloss * flashlightHighlight(dot(material.glazeNormal, halfNormal), surfaceSpread);
		radiance += FLASHLIGHT_COLOR * (flashlight * (material.albedo * diffuse + gloss));
	}
	return radiance;
}

fn waterNormal(position: vec2f) -> vec3f {
	let first = dot(position, vec2f(61.0, 18.0)) + 9.0 * frame.wavePhase;
	let second = dot(position, vec2f(-22.0, 88.0)) - 13.0 * frame.wavePhase;
	let third = dot(position, vec2f(97.0, -59.0)) + 17.0 * frame.wavePhase;
	let slope = vec2f(0.071, 0.021) * cos(first) + vec2f(-0.014, 0.056) * cos(second)
		+ vec2f(0.033, -0.020) * cos(third);
	return normalize(vec3f(-slope.x, 1.0, -slope.y));
}

fn cellJitter(cell: vec2i) -> vec2f {
	let bits = bitcast<vec2u>(cell);
	var hash = vec2u((bits.x * 0x9e3779b9u) ^ (bits.y * 0x85ebca6bu), (bits.x * 0x85ebca6bu) ^ (bits.y * 0xc2b2ae35u));
	hash = (hash ^ (hash >> vec2u(16u))) * 0x7feb352du;
	hash = (hash ^ (hash >> vec2u(15u))) * 0x846ca68bu;
	return vec2f((hash ^ (hash >> vec2u(16u))) & vec2u(0x00ffffffu)) / 16777216.0;
}

fn causticPattern(surfacePosition: vec2f, footprint: f32) -> f32 {
	// ワールド座標に固定した網目を水面と同じ波で歪ませて、床と壁の間を連続させる。
	let warped = surfacePosition * 35.0 + 3.4 * waterNormal(surfacePosition).xz;
	let cell = vec2i(floor(warped));
	let fraction = fract(warped);
	var nearest = 8.0;
	var second = 8.0;
	for (var z = -1; z <= 1; z++) {
		for (var x = -1; x <= 1; x++) {
			let offset = vec2i(x, z);
			let delta = vec2f(offset) + 0.18 + 0.64 * cellJitter(cell + offset) - fraction;
			let distance = dot(delta, delta);
			second = min(second, max(nearest, distance));
			nearest = min(nearest, distance);
		}
	}
	let sharpness = clamp(footprint * 16.0, 0.025, 0.21);
	return (1.0 - smoothstep(0.025, 0.105 + sharpness, second - nearest)) * (1.0 - 2.0 * sharpness);
}

fn reflectedWaterCaustics(room: Room, local: vec3f, center: vec2f, normal: vec3f, footprint: f32) -> f32 {
	if (room.poolHalfExtent.x <= 0.0 || room.skylightStrength == 0.0 || frame.lightIntensity == 0.0 || frame.causticsStrength == 0.0
		|| local.y <= 0.0 || local.y > room.ceiling || rectangleClearance(local.xz, room.halfExtent) < -EPSILON) {
		return 0.0;
	}
	// 天窓を水面の下に鏡映し、受光点と鏡像を結ぶ線から水面上の反射点を求める。
	// 水面から縁の高さまでを通れる場所に限ると、模様が乾いた床やプールの縁を貫いて現れない。
	let skylightImage = vec3f(room.skylightCenter.x, 2.0 * WATER_HEIGHT - room.ceiling - 0.5 * SKYLIGHT_DEPTH, room.skylightCenter.y);
	let reflectedPath = skylightImage - local;
	let fraction = (WATER_HEIGHT - local.y) / reflectedPath.y;
	let waterPosition = local.xz + fraction * reflectedPath.xz;
	let atRimHeight = local.xz - (local.y / reflectedPath.y) * reflectedPath.xz;
	let poolMargin = min(rectangleClearance(waterPosition, room.poolHalfExtent), rectangleClearance(atRimHeight, room.poolHalfExtent));
	if (poolMargin <= 0.0) { return 0.0; }
	let receiver = max(0.0, dot(normalize(reflectedPath), normal));
	if (receiver <= 0.0) { return 0.0; }
	let toSkylightSlope = reflectedPath.xz / -reflectedPath.y;
	let aperture = skylightMargin(room, vec3f(waterPosition.x, WATER_HEIGHT, waterPosition.y), toSkylightSlope);
	if (aperture <= 0.0) { return 0.0; }
	let pattern = causticPattern(center + waterPosition, footprint * (1.0 - fraction) + 0.002 * local.y);
	let falloff = exp(-1.25 * local.y) * smoothstep(0.0, 0.018, poolMargin) * smoothstep(0.0, 0.018, aperture);
	return 0.52 * room.skylightStrength * frame.lightIntensity * frame.causticsStrength * receiver * pattern * falloff;
}

fn shadeWater(position: vec3f, direction: vec3f, viewDistance: f32, hit: Hit) -> vec3f {
	let room = readRoom(hit.cell);
	let center = roomCenter(hit.cell);
	let normal = waterNormal(position.xz);
	let transmitted = refract(direction, normal, 1.0 / 1.333);
	// 水没部は直方体なので、屈折レイの最初の受光面を側面・底面との交差で求められる。
	let exitXZ = center + select(-room.poolHalfExtent, room.poolHalfExtent, transmitted.xz >= vec2f(0.0));
	let sideDistance = (exitXZ - position.xz) / nonzeroDirection(transmitted).xz;
	let bottomDistance = (POOL_FLOOR - position.y) / transmitted.y;
	let travel = min(bottomDistance, min(sideDistance.x, sideDistance.y));
	var receiverNormal = UP;
	if (travel == sideDistance.x) {
		receiverNormal = vec3f(-sign(transmitted.x), 0.0, 0.0);
	} else if (travel == sideDistance.y) {
		receiverNormal = vec3f(0.0, 0.0, -sign(transmitted.z));
	}
	let receiver = position + transmitted * travel;
	let footprint = frame.pixelAngle * (viewDistance + travel) / max(0.26, abs(dot(receiverNormal, transmitted)));
	let tile = tileMaterial(receiver, receiverNormal, footprint).albedo;
	let illumination = ambientIllumination(room, position - vec3f(center.x, 0.0, center.y));
	let flashlight = flashlightAt(position, true);
	let underwaterFlashlight = flashlight * max(0.0, dot(receiverNormal, -transmitted));
	var underwater = tile * (vec3f(0.15, 0.37, 0.38) * illumination + 0.72 * FLASHLIGHT_COLOR * underwaterFlashlight);
	if (room.skylightStrength > 0.0 && frame.lightIntensity > 0.0) {
		let toWater = -refract(-lightDirection(room), UP, 1.0 / 1.333);
		let waterEntry = receiver + toWater * ((WATER_HEIGHT - receiver.y) / toWater.y);
		let poolMargin = rectangleClearance(waterEntry.xz - center, room.poolHalfExtent);
		if (poolMargin > 0.0) {
			let light = visibleDaylight(room, waterEntry, UP, hit.cell) * max(0.0, dot(toWater, receiverNormal));
			var caustics = 0.0;
			if (light > 0.0 && frame.causticsStrength > 0.0) {
				caustics = 1.38 * frame.causticsStrength * causticPattern(waterEntry.xz, footprint);
			}
			underwater += DAYLIGHT * tile * light * (0.30 + caustics) * smoothstep(0.0, 0.008, poolMargin);
		}
	}
	let transmission = exp(-vec3f(8.0, 2.3, 1.7) * travel);
	let floorColor = underwater * transmission + vec3f(0.014, 0.17, 0.18) * (illumination + 0.38 * flashlight) * (1.0 - transmission);
	let reflected = reflect(direction, normal);
	var reflectedColor = vec3f(0.15, 0.28, 0.28) * illumination;
	if (reflected.y > 0.0) {
		let reflectionOrigin = position + SURFACE_BIAS * UP;
		let reflection = traceScene(reflectionOrigin, reflected, 2.4, 48u, false, false);
		if (reflection.surface == SOLID) {
			reflectedColor = shadeSolid(reflection, reflectionOrigin + reflected * reflection.distance, reflected, viewDistance + reflection.distance, false);
		}
	}
	let fresnel = 0.021 + 0.979 * pow(1.0 - clamp(dot(-direction, normal), 0.0, 1.0), 5.0);
	let glint = 0.55 * flashlight * flashlightHighlight(dot(-direction, normal), 0.076);
	return mix(floorColor, reflectedColor, fresnel) + FLASHLIGHT_COLOR * glint;
}

@fragment
fn fs(@location(0) position: vec2f) -> @location(0) vec4f {
	let direction = normalize(frame.forward + position.x * frame.right + position.y * frame.up);
	let hit = traceScene(frame.camera, direction, VIEW_DISTANCE, 96u, true, frame.lightIntensity > 0.0);
	let worldPosition = frame.camera + direction * hit.distance;
	var color = DISTANT_COLOR;
	if (hit.surface == SOLID) {
		color = shadeSolid(hit, worldPosition, direction, hit.distance, true);
	} else if (hit.surface == WATER) {
		color = shadeWater(worldPosition, direction, hit.distance, hit);
	}
	let transmittance = exp(-0.28 * hit.distance);
	color = mix(DISTANT_COLOR, color, transmittance) + DAYLIGHT * (hit.scatteredLight * frame.lightIntensity);
	return vec4f(color, 1.0);
}
