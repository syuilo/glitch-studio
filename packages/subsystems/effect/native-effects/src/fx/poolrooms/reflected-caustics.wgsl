const CAUSTIC_APERTURE_SAMPLES = array(
	vec2f(0.0, 0.0), vec2f(-0.56, -0.35), vec2f(0.56, -0.35), vec2f(0.0, 0.65),
);

struct CausticReceiver {
	position: vec3f,
	normal: vec3f,
	footprint: f32,
};

fn causticPathClear(origin: vec3f, direction: vec3f, distance: f32) -> bool {
	let hit = traceScene(origin, direction, distance, 48u, false, false);
	return hit.surface == MISS && hit.distance >= distance;
}

fn columnHallPathClear(start: vec2f, end: vec2f, radius: f32) -> bool {
	// 広間では、線分が通る格子だけを調べる。柱が格子内に収まるので近くの柱ごとにレイマーチを減速させる必要がない。
	let path = end - start;
	let inverseLengthSquared = 1.0 / max(1e-12, dot(path, path));
	let step = select(vec2i(-1), vec2i(1), path >= vec2f(0.0));
	let inversePath = 1.0 / nonzeroDirection(vec3f(path, 0.0)).xy;
	let interval = abs(inversePath) * COLUMN_SPACING;
	var column = vec2i(floor(start / COLUMN_SPACING));
	let boundary = vec2f(column + max(step, vec2i(0))) * COLUMN_SPACING;
	var nextCrossing = max(vec2f(0.0), (boundary - start) * inversePath);
	loop {
		if (all(column >= vec2i(COLUMN_MIN_INDEX)) && all(column <= vec2i(COLUMN_MAX_INDEX))) {
			let offset = columnHallPosition(vec2f(column)) - start;
			let along = clamp(dot(offset, path) * inverseLengthSquared, 0.0, 1.0);
			let closest = offset - along * path;
			if (dot(closest, closest) <= radius * radius) { return false; }
		}
		let exit = min(nextCrossing.x, nextCrossing.y);
		if (exit >= 1.0) { break; }
		let crossed = nextCrossing <= vec2f(exit);
		column += select(vec2i(0), step, crossed);
		nextCrossing += select(vec2f(0.0), interval, crossed);
	}
	return true;
}

fn reflectedPathClear(room: Room, center: vec2f, receiver: vec3f, water: vec3f, toSource: vec3f, sourceDistance: f32) -> bool {
	let fromWater = receiver - water;
	// プールの内側から床の高さを越え、採光口と受光点まで同じ部屋を通る線分は柱だけを調べればよい。
	// 通路や縁をかすめる場合は部屋の境界も含めた距離場で、両区間を追う。
	if (receiver.y >= 0.0 && receiver.y <= room.ceiling && !isBridge(room) && (room.pillarRadius == 0.0 || room.kind == COLUMN_HALL)
		&& rectangleClearance(receiver.xz - center, room.halfExtent) > 0.0) {
		let centeredWater = water.xz - center;
		let rimToReceiver = centeredWater - (WATER_HEIGHT / fromWater.y) * fromWater.xz;
		let rimToSource = centeredWater - (WATER_HEIGHT / toSource.y) * toSource.xz;
		let pool = room.poolHalfExtent;
		let clearance = min(rectangleClearance(centeredWater, pool),
			min(rectangleClearance(rimToReceiver, pool), rectangleClearance(rimToSource, pool)));
		if (clearance > SURFACE_BIAS) {
			if (room.pillarRadius == 0.0) { return true; }
			return columnHallPathClear(receiver.xz - center, centeredWater, room.pillarRadius)
				&& columnHallPathClear(centeredWater, centeredWater + toSource.xz * sourceDistance, room.pillarRadius);
		}
	}
	let distanceToWater = length(fromWater);
	return causticPathClear(receiver, -fromWater / distanceToWater, distanceToWater)
		&& causticPathClear(water, toSource, sourceDistance);
}

fn waterReflectionFocus(phases: vec3f, curvatureScale: f32, footprint: f32) -> f32 {
	// 波の傾きの微分から、近接する反射レイの束が広がる面積を近似する。
	// 集光点のピークを抑え、画素より細い模様は平均の照度へ寄せる。
	let derivatives = -sin(phases);
	let curvatureX = dot(WATER_SLOPE_X * WATER_WAVE_NUMBER_X, derivatives);
	let curvatureZ = dot(WATER_SLOPE_Z * WATER_WAVE_NUMBER_Z, derivatives);
	let mixedCurvature = dot(0.5 * (WATER_SLOPE_Z * WATER_WAVE_NUMBER_X + WATER_SLOPE_X * WATER_WAVE_NUMBER_Z), derivatives);
	let mixed = curvatureScale * mixedCurvature;
	let area = (1.0 - curvatureScale * curvatureX) * (1.0 - curvatureScale * curvatureZ) - mixed * mixed;
	let focus = inverseSqrt(0.17 + area * area);
	return mix(0.33 + focus, 1.0, smoothstep(0.006, 0.027, footprint));
}

fn reflectedCausticSample(room: Room, center: vec2f, opening: DaylightOpening, apertureSample: vec3f, toSun: vec3f, receiver: CausticReceiver) -> f32 {
	// 平面鏡で採光口の近傍が映る水面をサンプルし、実際の波の法線で反射先を求める。
	// 採光口の複数の位置から光を集めることで、光の縁と集光の強弱が滑らかに動く。
	let fraction = (receiver.position.y - WATER_HEIGHT) / (receiver.position.y + apertureSample.y - 2.0 * WATER_HEIGHT);
	let waterPosition = mix(receiver.position.xz, apertureSample.xz, fraction);
	let water = vec3f(waterPosition.x, WATER_HEIGHT, waterPosition.y);
	let fromReceiver = water - receiver.position;
	let receiverDistance = length(fromReceiver);
	let towardWater = fromReceiver / receiverDistance;
	let receiverCosine = dot(receiver.normal, towardWater);
	if (receiverCosine <= 0.0) { return 0.0; }

	let cell = vec2i(floor(waterPosition));
	let poolMargin = waterClearance(readRoom(cell), waterPosition - cellCenter(cell));
	if (poolMargin <= 0.0) { return 0.0; }
	let phases = waterWavePhases(waterPosition);
	let waveNormal = waterNormalFromPhases(phases);
	let waterCosine = dot(-towardWater, waveNormal);
	if (waterCosine <= 0.0) { return 0.0; }
	let toSource = reflect(towardWater, waveNormal);
	let projected = openingCoordinates(opening, toSource);
	if (projected.z <= 0.01 || toSource.y <= 0.0) { return 0.0; }

	let fromOpening = openingCoordinates(opening, water - opening.center);
	let raySlope = projected.xy / projected.z;
	let margin = openingMargin(fromOpening, opening.halfExtent, raySlope);
	if (fromOpening.z >= 0.0 || margin <= 0.0) { return 0.0; }
	let sourceDistance = (OPENING_DEPTH - fromOpening.z) / projected.z;

	let biasedReceiver = receiver.position + SURFACE_BIAS * receiver.normal;
	if (!reflectedPathClear(room, center, biasedReceiver, water, toSource, sourceDistance - SURFACE_BIAS / projected.z)) {
		return 0.0;
	}

	let footprintOnWater = receiver.footprint * (1.0 - fraction);
	let softEdge = smoothstep(0.0, 0.012 + 0.026 * receiverDistance + 2.0 * footprintOnWater, margin);
	let towardCenter = (fromOpening.xy + raySlope * (0.5 * OPENING_DEPTH - fromOpening.z)) / opening.halfExtent;
	let openingArea = 4.0 * opening.halfExtent.x * opening.halfExtent.y;
	let apparentArea = openingArea * projected.z / (sourceDistance * sourceDistance);
	let sky = 1.6 * sqrt(apparentArea / (1.0 + apparentArea)) / (1.0 + dot(towardCenter, towardCenter));
	let sun = 1.3 * exp(-120.0 * max(0.0, 1.0 - dot(toSource, toSun)));
	let pathLength = receiverDistance + sourceDistance;
	let spread = 2.0 * waterCosine * receiverDistance * sourceDistance / pathLength;
	let focus = waterReflectionFocus(phases, spread, footprintOnWater);
	let attenuation = 1.0 / (1.0 + 0.7 * pathLength * pathLength);
	let reflection = fresnelReflectance(waterCosine, 0.021);
	return (sky + sun) * reflection * receiverCosine * focus * attenuation * softEdge * smoothstep(0.0, 0.018, poolMargin);
}

fn reflectedWaterCaustics(room: Room, local: vec3f, center: vec2f, normal: vec3f, footprint: f32) -> f32 {
	if (!hasWater(room) || room.openingStrength == 0.0 || frame.lightIntensity <= 0.0 || frame.causticsStrength <= 0.0
		|| local.y <= WATER_HEIGHT + SURFACE_BIAS || normal.y >= 0.999) {
		return 0.0;
	}
	let worldOffset = vec3f(center.x, 0.0, center.y);
	let receiver = CausticReceiver(local + worldOffset, normal, footprint);
	var opening = daylightOpening(room);
	opening.center += worldOffset;
	let apertureCenter = opening.center + 0.5 * OPENING_DEPTH * opening.outward;
	let toSun = lightDirection(room);
	var illumination = 0.0;
	for (var index = 0u; index < 4u; index++) {
		let offset = CAUSTIC_APERTURE_SAMPLES[index] * opening.halfExtent;
		let apertureSample = apertureCenter + opening.tangent * offset.x + opening.bitangent * offset.y;
		let weight = select(0.2, 0.4, index == 0u);
		illumination += weight * reflectedCausticSample(room, center + room.centerOffset, opening, apertureSample, toSun, receiver);
	}
	return 7.0 * room.openingStrength * frame.lightIntensity * frame.causticsStrength * illumination;
}
