const OPENING_DEPTH = 0.070;
const SKYLIGHT_HALF_EXTENT = vec2f(0.132, 0.106);
const TALL_HALL_OPENING_HALF_EXTENT = vec2f(0.237, 0.194);
const WINDOW_HALF_EXTENT = vec2f(0.207, 0.093);

struct DaylightOpening {
	center: vec3f,
	tangent: vec3f,
	bitangent: vec3f,
	outward: vec3f,
	halfExtent: vec2f,
	inwardSpan: f32,
};

fn daylightOpening(room: Room) -> DaylightOpening {
	if (room.openingWall == 0u) {
		let center = room.centerOffset + room.openingCenter;
		let extent = select(SKYLIGHT_HALF_EXTENT, TALL_HALL_OPENING_HALF_EXTENT, room.kind == COLUMN_HALL);
		let floorHeight = select(0.0, TUNNEL_FLOOR, isBridge(room));
		return DaylightOpening(vec3f(center.x, room.ceiling, center.y), vec3f(1.0, 0.0, 0.0),
			vec3f(0.0, 0.0, 1.0), UP, extent, room.ceiling - floorHeight);
	}
	let alongX = (room.openingWall & (DOOR_POSITIVE_X | DOOR_NEGATIVE_X)) != 0u;
	let sign = select(-1.0, 1.0, (room.openingWall & (DOOR_POSITIVE_X | DOOR_POSITIVE_Z)) != 0u);
	let outward = sign * select(vec3f(0.0, 0.0, 1.0), vec3f(1.0, 0.0, 0.0), alongX);
	let tangent = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 0.0, 1.0), alongX);
	let wallDistance = select(room.halfExtent.y, room.halfExtent.x, alongX);
	let center = vec3f(room.centerOffset.x, room.openingCenter.y, room.centerOffset.y)
		+ outward * wallDistance + tangent * room.openingCenter.x;
	return DaylightOpening(center, tangent, UP, outward, WINDOW_HALF_EXTENT, 2.0 * wallDistance);
}

fn openingCoordinates(opening: DaylightOpening, offset: vec3f) -> vec3f {
	return vec3f(dot(offset, opening.tangent), dot(offset, opening.bitangent), dot(offset, opening.outward));
}

fn daylightOpeningClearance(room: Room, local: vec3f) -> f32 {
	let opening = daylightOpening(room);
	let aperture = openingCoordinates(opening, local - opening.center);
	return min(rectangleClearance(aperture.xy, opening.halfExtent), OPENING_DEPTH - abs(aperture.z));
}

fn lightDirection(room: Room) -> vec3f {
	if (room.openingWall == 0u) { return normalize(vec3f(room.lightSlope.x, 1.0, room.lightSlope.y)); }
	let opening = daylightOpening(room);
	return normalize(opening.outward + opening.tangent * room.lightSlope.x + opening.bitangent * room.lightSlope.y);
}

fn openingMargin(aperture: vec3f, halfExtent: vec2f, slope: vec2f) -> f32 {
	// 光の経路が開口の内側と外側の両方を通るときだけ光を通す。厚みのある窓枠も影を落とす。
	let atOpening = aperture.xy - aperture.z * slope;
	let atOutside = atOpening + slope * OPENING_DEPTH;
	return min(rectangleClearance(atOpening, halfExtent), rectangleClearance(atOutside, halfExtent));
}

fn beamLight(room: Room, origin: vec3f, direction: vec3f, start: f32, end: f32) -> f32 {
	if (room.openingStrength == 0.0 || end <= start) { return 0.0; }
	// 天窓と横窓で同じ積分を行えるよう、光の方向に沿って採光口の面へ投影してクリップする。
	let opening = daylightOpening(room);
	let aperture = openingCoordinates(opening, origin - opening.center);
	let ray = openingCoordinates(opening, direction);
	let projectedOrigin = vec3f(aperture.xy + room.lightSlope * (0.5 * OPENING_DEPTH - aperture.z), aperture.z);
	let projectedRay = nonzeroDirection(vec3f(ray.xy - room.lightSlope * ray.z, ray.z));
	let extent = opening.halfExtent - abs(room.lightSlope) * (0.5 * OPENING_DEPTH);
	let lower = (vec3f(-extent, -opening.inwardSpan) - projectedOrigin) / projectedRay;
	let upper = (vec3f(extent, 0.0) - projectedOrigin) / projectedRay;
	let entry = min(lower, upper);
	let exit = max(lower, upper);
	let near = max(start, max(entry.x, max(entry.y, entry.z)));
	let far = min(end, min(exit.x, min(exit.y, exit.z)));
	let lengthInBeam = max(0.0, far - near);
	let scattering = select(0.83, 0.46, isBridge(room));
	return room.openingStrength * exp(-0.30 * near) * (1.0 - exp(-scattering * lengthInBeam));
}

fn unitDaylight(room: Room, position: vec3f, normal: vec3f, cell: vec2i) -> f32 {
	if (room.openingStrength == 0.0) { return 0.0; }
	let opening = daylightOpening(room);
	let center = cellCenter(cell);
	let local = position - vec3f(center.x, 0.0, center.y);
	let aperture = openingCoordinates(opening, local - opening.center);
	if (aperture.z >= 0.0) { return 0.0; }
	let margin = openingMargin(aperture, opening.halfExtent, room.lightSlope);
	if (margin <= 0.0) { return 0.0; }
	let toLight = lightDirection(room);
	let shadowOrigin = position + normal * SURFACE_BIAS;
	let fromFace = aperture.z + dot(normal, opening.outward) * SURFACE_BIAS;
	let shadowLength = (OPENING_DEPTH - fromFace) / dot(toLight, opening.outward) - SURFACE_BIAS;
	let occluder = traceScene(shadowOrigin, toLight, shadowLength, 40u, false, false);
	if (occluder.surface != MISS || occluder.distance < shadowLength) { return 0.0; }
	return room.openingStrength * smoothstep(0.0, 0.018, margin);
}

fn visibleDaylight(room: Room, position: vec3f, normal: vec3f, cell: vec2i) -> f32 {
	if (frame.lightIntensity <= 0.0) { return 0.0; }
	return frame.lightIntensity * unitDaylight(room, position, normal, cell);
}

fn hitsDaylightOpening(room: Room, local: vec3f) -> bool {
	if (room.openingStrength == 0.0) { return false; }
	let opening = daylightOpening(room);
	let aperture = openingCoordinates(opening, local - opening.center);
	return aperture.z > OPENING_DEPTH - 2.0 * EPSILON
		&& rectangleClearance(aperture.xy, opening.halfExtent) >= -EPSILON;
}

fn unitOpeningRadiance(room: Room) -> vec3f {
	return DAYLIGHT * (2.8 * room.openingStrength);
}
