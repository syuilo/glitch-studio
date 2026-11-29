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
	centerOffset: vec2f,
	joinedDoor: u32,
	floodedDoors: u32,
};

struct Level {
	rooms: array<Room, ROOM_COUNT>,
};

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<uniform> level: Level;

const EPSILON = 0.00032;
const SURFACE_BIAS = 3.0 * EPSILON;
const VIEW_DISTANCE = 6.0;
const REFLECTION_DISTANCE = 2.4;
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

fn cellCenter(cell: vec2i) -> vec2f {
	return vec2f(cell) + 0.5;
}

fn rectangleClearance(position: vec2f, halfExtent: vec2f) -> f32 {
	let margins = halfExtent - abs(position);
	return min(margins.x, margins.y);
}

fn archClearance(lateral: f32, height: f32) -> f32 {
	return min(height, CORRIDOR_HALF_WIDTH - length(vec2f(lateral, max(0.0, height - ARCH_SPRING_HEIGHT))));
}

fn corridorClearance(along: f32, arch: f32) -> f32 {
	// 開口を共有する通路同士が区画境界を越えて重なるため、境界に偽の壁ができない。
	return min(arch, min(along + 0.045, 0.575 - along));
}

fn hasWater(room: Room) -> bool {
	return room.poolHalfExtent.x > 0.0 || room.floodedDoors != 0u;
}

fn waterClearance(room: Room, position: vec2f) -> f32 {
	var clearance = -1.0;
	if (room.poolHalfExtent.x > 0.0) {
		clearance = rectangleClearance(position - room.centerOffset, room.poolHalfExtent);
	}
	let crossX = CORRIDOR_HALF_WIDTH - abs(position.y);
	let crossZ = CORRIDOR_HALF_WIDTH - abs(position.x);
	if ((room.floodedDoors & DOOR_POSITIVE_X) != 0u) { clearance = max(clearance, corridorClearance(position.x, crossX)); }
	if ((room.floodedDoors & DOOR_NEGATIVE_X) != 0u) { clearance = max(clearance, corridorClearance(-position.x, crossX)); }
	if ((room.floodedDoors & DOOR_POSITIVE_Z) != 0u) { clearance = max(clearance, corridorClearance(position.y, crossZ)); }
	if ((room.floodedDoors & DOOR_NEGATIVE_Z) != 0u) { clearance = max(clearance, corridorClearance(-position.y, crossZ)); }
	return clearance;
}

fn solidClearance(room: Room, position: vec3f) -> f32 {
	// 空洞の合成は空洞内を正に揃えて max を取る。得られる歩幅は実際の固体までの距離を越えない。
	let roomPosition = position.xz - room.centerOffset;
	var clearance = min(rectangleClearance(roomPosition, room.halfExtent), min(position.y, room.ceiling - position.y));
	let corridorDoors = room.doors & ~room.joinedDoor;
	if ((corridorDoors & (DOOR_POSITIVE_X | DOOR_NEGATIVE_X)) != 0u) {
		let arch = archClearance(position.z, position.y);
		if ((corridorDoors & DOOR_POSITIVE_X) != 0u) { clearance = max(clearance, corridorClearance(position.x, arch)); }
		if ((corridorDoors & DOOR_NEGATIVE_X) != 0u) { clearance = max(clearance, corridorClearance(-position.x, arch)); }
	}
	if ((corridorDoors & (DOOR_POSITIVE_Z | DOOR_NEGATIVE_Z)) != 0u) {
		let arch = archClearance(position.x, position.y);
		if ((corridorDoors & DOOR_POSITIVE_Z) != 0u) { clearance = max(clearance, corridorClearance(position.z, arch)); }
		if ((corridorDoors & DOOR_NEGATIVE_Z) != 0u) { clearance = max(clearance, corridorClearance(-position.z, arch)); }
	}
	if (hasWater(room)) {
		let pit = min(waterClearance(room, position.xz), min(position.y - POOL_FLOOR, 0.08 - position.y));
		clearance = max(clearance, pit);
	}
	if (room.skylightStrength > 0.0) {
		let shaft = min(rectangleClearance(roomPosition - room.skylightCenter, SKYLIGHT_HALF_EXTENT),
			min(position.y - room.ceiling + 0.07, room.ceiling + SKYLIGHT_DEPTH - position.y));
		clearance = max(clearance, shaft);
	}
	if (room.pillarRadius > 0.0) {
		let nearestPillar = abs(roomPosition) - (room.halfExtent - 0.049);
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
	let projected = origin.xz - room.centerOffset - room.skylightCenter + room.lightSlope * (room.ceiling + 0.5 * SKYLIGHT_DEPTH - origin.y);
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
		let center = cellCenter(cell);
		let localOrigin = origin - vec3f(center.x, 0.0, center.y);
		let cellExit = min(nextBoundary.x, nextBoundary.y);
		var waterDistance = maximumDistance + 1.0;
		if (includeWater && hasWater(room) && direction.y < -1e-6) {
			let intersection = (WATER_HEIGHT - origin.y) / direction.y;
			if (intersection >= distance && intersection <= cellExit && waterClearance(room, localOrigin.xz + direction.xz * intersection) > 0.0) {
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
	let atOpening = position.xz - room.centerOffset - room.skylightCenter + slope * (room.ceiling - position.y);
	let atTop = atOpening + slope * SKYLIGHT_DEPTH;
	return min(rectangleClearance(atOpening, SKYLIGHT_HALF_EXTENT), rectangleClearance(atTop, SKYLIGHT_HALF_EXTENT));
}

fn unitDaylight(room: Room, position: vec3f, normal: vec3f, cell: vec2i) -> f32 {
	if (room.skylightStrength == 0.0 || position.y >= room.ceiling) { return 0.0; }
	let toLight = lightDirection(room);
	let center = cellCenter(cell);
	let margin = skylightMargin(room, position - vec3f(center.x, 0.0, center.y), room.lightSlope);
	if (margin <= 0.0) { return 0.0; }
	let shadowOrigin = position + normal * SURFACE_BIAS;
	let shadowLength = (room.ceiling + SKYLIGHT_DEPTH - shadowOrigin.y) / toLight.y - SURFACE_BIAS;
	let occluder = traceScene(shadowOrigin, toLight, shadowLength, 40u, false, false);
	if (occluder.surface != MISS || occluder.distance < shadowLength) { return 0.0; }
	return room.skylightStrength * smoothstep(0.0, 0.018, margin);
}

fn visibleDaylight(room: Room, position: vec3f, normal: vec3f, cell: vec2i) -> f32 {
	if (frame.lightIntensity <= 0.0) { return 0.0; }
	return frame.lightIntensity * unitDaylight(room, position, normal, cell);
}

fn hitsSkylight(room: Room, position: vec3f) -> bool {
	return room.skylightStrength > 0.0 && position.y > room.ceiling + SKYLIGHT_DEPTH - 2.0 * EPSILON;
}

fn unitSkylightRadiance(room: Room) -> vec3f {
	return DAYLIGHT * (2.8 * room.skylightStrength);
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
		// 光源を視点に置くので主レイの受光点は可視性を共有できる。反射先では遮蔽を調べる。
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

struct SolidSurface {
	radiance: vec3f,
	indirect: vec3f,
	normal: vec3f,
	glazeNormal: vec3f,
	glaze: f32,
};

fn solidSurface(hit: Hit, position: vec3f, direction: vec3f, viewDistance: f32, blur: f32, visibleFromCamera: bool) -> SolidSurface {
	let room = readRoom(hit.cell);
	let center = cellCenter(hit.cell);
	let local = position - vec3f(center.x, 0.0, center.y);
	if (hitsSkylight(room, position)) {
		let sky = unitSkylightRadiance(room) * frame.lightIntensity;
		return SolidSurface(sky, vec3f(0.0), -UP, -UP, 0.0);
	}
	let normal = solidNormal(room, local);
	let footprint = (frame.pixelAngle * viewDistance + blur) / max(0.26, abs(dot(normal, direction)));
	let material = tileMaterial(position, normal, footprint);
	let occlusion = smoothstep(0.005, 0.069, solidClearance(room, local + 0.075 * normal));
	let indirect = indirectLightAt(room, hit.cell, local, normal);
	let direct = max(0.0, dot(normal, lightDirection(room))) * visibleDaylight(room, position, normal, hit.cell);
	let caustics = reflectedWaterCaustics(room, local, center, normal, footprint);
	var radiance = material.albedo * (indirect * (0.6 + 0.4 * occlusion) + DAYLIGHT * (direct + caustics));
	let glaze = material.glaze * frame.tileGloss;
	let flashlight = flashlightAt(position, visibleFromCamera);
	if (flashlight > 0.0) {
		let toCamera = normalize(frame.camera - position);
		let diffuse = max(0.0, dot(normal, toCamera));
		let halfVector = toCamera - direction;
		let halfNormal = halfVector * inverseSqrt(max(dot(halfVector, halfVector), 1e-12));
		let surfaceSpread = mix(0.108, 0.052, frame.tileGloss);
		let gloss = glaze * flashlightHighlight(dot(material.glazeNormal, halfNormal), surfaceSpread);
		radiance += FLASHLIGHT_COLOR * (flashlight * (material.albedo * diffuse + gloss));
	}
	return SolidSurface(radiance, indirect, normal, material.glazeNormal, glaze);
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
	if (!hasWater(room) || room.skylightStrength == 0.0 || frame.lightIntensity == 0.0 || frame.causticsStrength == 0.0
		|| local.y <= 0.0 || local.y > room.ceiling || rectangleClearance(local.xz - room.centerOffset, room.halfExtent) < -EPSILON) {
		return 0.0;
	}
	// 天窓を水面の下に鏡映し、受光点と鏡像を結ぶ線から水面上の反射点を求める。
	// 水面から縁の高さまでを通れる場所に限ると、模様が乾いた床やプールの縁を貫いて現れない。
	let apertureCenter = room.skylightCenter + room.centerOffset;
	let skylightImage = vec3f(apertureCenter.x, 2.0 * WATER_HEIGHT - room.ceiling - 0.5 * SKYLIGHT_DEPTH, apertureCenter.y);
	let reflectedPath = skylightImage - local;
	let fraction = (WATER_HEIGHT - local.y) / reflectedPath.y;
	let waterPosition = local.xz + fraction * reflectedPath.xz;
	let atRimHeight = local.xz - (local.y / reflectedPath.y) * reflectedPath.xz;
	let poolMargin = min(waterClearance(room, waterPosition), waterClearance(room, atRimHeight));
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

struct WaterSurface {
	transmitted: vec3f,
	indirect: vec3f,
	normal: vec3f,
	fresnel: f32,
	glint: f32,
};

fn fresnelReflectance(cosine: f32, frontReflectance: f32) -> f32 {
	return frontReflectance + (1.0 - frontReflectance) * pow(1.0 - clamp(cosine, 0.0, 1.0), 5.0);
}

fn waterSurface(hit: Hit, position: vec3f, direction: vec3f, viewDistance: f32, blur: f32, visibleFromCamera: bool) -> WaterSurface {
	let room = readRoom(hit.cell);
	let center = cellCenter(hit.cell);
	let local = position - vec3f(center.x, 0.0, center.y);
	let normal = waterNormal(position.xz);
	let transmitted = refract(direction, normal, 1.0 / 1.333);
	let indirectSky = indirectLightAt(room, hit.cell, local, UP);
	let flashlight = flashlightAt(position, visibleFromCamera);
	let fresnel = fresnelReflectance(dot(-direction, normal), 0.021);
	let glint = 0.55 * flashlight * flashlightHighlight(dot(-direction, normal), 0.076);
	// 水底と側面も空洞のSDFで求める。屈折レイが開口を通れば、隣の区画の同じ水域を進む。
	let bottom = traceScene(position, transmitted, 0.4, 48u, false, false);
	if (bottom.surface != SOLID) {
		let waterColor = vec3f(0.10, 0.43, 0.49) * (indirectSky + vec3f(0.16 * flashlight));
		return WaterSurface(waterColor, indirectSky, normal, fresnel, glint);
	}
	let travel = bottom.distance;
	let receiver = position + transmitted * travel;
	let receiverRoom = readRoom(bottom.cell);
	let receiverCenter = cellCenter(bottom.cell);
	let receiverLocal = receiver - vec3f(receiverCenter.x, 0.0, receiverCenter.y);
	let receiverNormal = solidNormal(receiverRoom, receiverLocal);
	let footprint = (frame.pixelAngle * (viewDistance + travel) + blur) / max(0.26, abs(dot(receiverNormal, transmitted)));
	let tile = tileMaterial(receiver, receiverNormal, footprint).albedo;
	let indirect = indirectLightAt(receiverRoom, bottom.cell, receiverLocal, receiverNormal);
	let underwaterFlashlight = flashlight * max(0.0, dot(receiverNormal, -transmitted));
	var underwater = tile * (indirect * vec3f(0.57, 0.94, 1.0) + 0.72 * FLASHLIGHT_COLOR * underwaterFlashlight);
	if (room.skylightStrength > 0.0 && frame.lightIntensity > 0.0) {
		let toWater = -refract(-lightDirection(room), UP, 1.0 / 1.333);
		let waterEntry = receiver + toWater * ((WATER_HEIGHT - receiver.y) / toWater.y);
		let poolMargin = waterClearance(room, waterEntry.xz - center);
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
	let waterColor = vec3f(0.10, 0.43, 0.49) * (indirect + vec3f(0.16 * flashlight));
	let floorColor = underwater * transmission + waterColor * (1.0 - transmission);
	return WaterSurface(floorColor, indirectSky, normal, fresnel, glint);
}

fn waterRadiance(surface: WaterSurface, reflected: vec3f) -> vec3f {
	return mix(surface.transmitted, reflected, surface.fresnel) + FLASHLIGHT_COLOR * surface.glint;
}

fn roomReflection(position: vec3f, normal: vec3f, direction: vec3f, viewDistance: f32, roughness: f32, fallback: vec3f) -> vec3f {
	if (dot(direction, normal) <= 0.0) { return fallback; }
	let origin = position + SURFACE_BIAS * normal;
	let hit = traceScene(origin, direction, REFLECTION_DISTANCE, 72u, true, false);
	if (hit.surface == MISS) { return fallback; }
	let reflectedPosition = origin + direction * hit.distance;
	let totalDistance = viewDistance + hit.distance;
	// 1本の反射レイの広がりに応じて、反射先の目地や光の細部を粗く評価する。
	let blur = 0.16 * roughness * hit.distance;
	var radiance: vec3f;
	if (hit.surface == WATER) {
		let water = waterSurface(hit, reflectedPosition, direction, totalDistance, blur, false);
		radiance = waterRadiance(water, water.indirect);
	} else {
		radiance = solidSurface(hit, reflectedPosition, direction, totalDistance, blur, false).radiance;
	}
	let weight = exp(-(0.28 + roughness) * hit.distance)
		* (1.0 - smoothstep(0.75 * REFLECTION_DISTANCE, REFLECTION_DISTANCE, hit.distance));
	return mix(fallback, radiance, weight);
}

fn shadeSolid(hit: Hit, position: vec3f, direction: vec3f) -> vec3f {
	let surface = solidSurface(hit, position, direction, hit.distance, 0.0, true);
	if (surface.glaze <= 0.0) { return surface.radiance; }
	let reflected = reflect(direction, surface.glazeNormal);
	let roughness = mix(0.30, 0.045, frame.tileGloss);
	let reflection = roomReflection(position, surface.normal, reflected, hit.distance, roughness, surface.indirect);
	let fresnel = fresnelReflectance(dot(-direction, surface.glazeNormal), 0.04);
	return mix(surface.radiance, reflection, surface.glaze * fresnel);
}

fn shadeWater(hit: Hit, position: vec3f, direction: vec3f) -> vec3f {
	let water = waterSurface(hit, position, direction, hit.distance, 0.0, true);
	let reflected = roomReflection(position, UP, reflect(direction, water.normal), hit.distance, 0.025, water.indirect);
	return waterRadiance(water, reflected);
}

@fragment
fn fs(@location(0) position: vec2f) -> @location(0) vec4f {
	let direction = normalize(frame.forward + position.x * frame.right + position.y * frame.up);
	let hit = traceScene(frame.camera, direction, VIEW_DISTANCE, 96u, true, frame.lightIntensity > 0.0);
	let worldPosition = frame.camera + direction * hit.distance;
	var color = DISTANT_COLOR;
	if (hit.surface == SOLID) {
		color = shadeSolid(hit, worldPosition, direction);
	} else if (hit.surface == WATER) {
		color = shadeWater(hit, worldPosition, direction);
	}
	let transmittance = exp(-0.28 * hit.distance);
	color = mix(DISTANT_COLOR, color, transmittance) + DAYLIGHT * (hit.scatteredLight * frame.lightIntensity);
	return vec4f(color, 1.0);
}
