import { normalizeRandomSeed, randomAt } from '@gs/shared/utility/random-at.ts';

export const GRID_SIZE = 7;
export const PROBES_PER_ROOM = 12;
export const DOOR_POSITIVE_X = 1;
export const DOOR_NEGATIVE_X = 2;
export const DOOR_POSITIVE_Z = 4;
export const DOOR_NEGATIVE_Z = 8;

const ROUTE_ROOM_COUNT = 18;
const SIDE_ROOM_COUNT = 6;
const TURN_RADIUS = 0.14;
const START_ROOM_APPROACH = 0.31;

type Point = readonly [x: number, z: number];
type Room = {
	halfExtent: Point;
	ceiling: number;
	doors: number;
	poolHalfExtent: Point;
	pillarRadius: number;
	skylightStrength: number;
	skylightCenter: Point;
	lightSlope: Point;
	centerOffset: Point;
	joinedDoor: number;
	floodedDoors: number;
};
type PathSection = { startDistance: number; endDistance: number } & (
	| { kind: 'line'; start: Point; direction: Point }
	| { kind: 'turn'; center: Point; incoming: Point; outgoing: Point }
);

const emptyRoom: Room = {
	halfExtent: [0, 0], ceiling: 0, doors: 0, poolHalfExtent: [0, 0], pillarRadius: 0,
	skylightStrength: 0, skylightCenter: [0, 0], lightSlope: [0, 0],
	centerOffset: [0, 0], joinedDoor: 0, floodedDoors: 0,
};

const directions = [
	{ x: 1, z: 0, door: DOOR_POSITIVE_X, opposite: DOOR_NEGATIVE_X },
	{ x: -1, z: 0, door: DOOR_NEGATIVE_X, opposite: DOOR_POSITIVE_X },
	{ x: 0, z: 1, door: DOOR_POSITIVE_Z, opposite: DOOR_NEGATIVE_Z },
	{ x: 0, z: -1, door: DOOR_NEGATIVE_Z, opposite: DOOR_POSITIVE_Z },
];

function roomIndex([x, z]: Point): number {
	return x + z * GRID_SIZE;
}

function insideGrid([x, z]: Point): boolean {
	return x >= 0 && z >= 0 && x < GRID_SIZE && z < GRID_SIZE;
}

function directionBetween(from: Point, to: Point) {
	return directions.find(({ x, z }) => to[0] - from[0] === x && to[1] - from[1] === z)!;
}

function createLargeRoom(rooms: Room[], first: Point, second: Point, mainPool: boolean, random: () => number) {
	const direction = directionBetween(first, second);
	const longHalfExtent = 0.85 + 0.07 * random();
	const shortHalfExtent = 0.39 + 0.064 * random();
	const halfExtent: Point = direction.x === 0 ? [shortHalfExtent, longHalfExtent] : [longHalfExtent, shortHalfExtent];
	const hasPool = mainPool || random() < 0.52;
	const hasSkylight = mainPool || random() < 0.49;
	const ceiling = 0.67 + 0.20 * random();
	const apertureAlong = 0.19 + 0.16 * random();
	const angle = Math.atan2(direction.z, direction.x) + (random() - 0.5) * Math.PI;
	const sharedRoom: Room = {
		...emptyRoom,
		halfExtent, ceiling,
		poolHalfExtent: hasPool ? [halfExtent[0] - 0.114, halfExtent[1] - 0.104] : [0, 0],
		pillarRadius: hasSkylight ? 0 : 0.040,
		skylightStrength: hasSkylight ? 1.10 + 0.42 * random() : 0,
		skylightCenter: [direction.x * apertureAlong, direction.z * apertureAlong],
		lightSlope: [0.37 * Math.cos(angle), 0.37 * Math.sin(angle)],
	};
	const firstIndex = roomIndex(first);
	const secondIndex = roomIndex(second);
	// 物理的には同じ長方形の部屋を両方の区画で読む。外側の通路は各区画の中心に接続したままにする。
	rooms[firstIndex] = { ...sharedRoom, doors: rooms[firstIndex].doors, floodedDoors: rooms[firstIndex].floodedDoors,
		joinedDoor: direction.door, centerOffset: [direction.x * 0.5, direction.z * 0.5] };
	rooms[secondIndex] = { ...sharedRoom, doors: rooms[secondIndex].doors, floodedDoors: rooms[secondIndex].floodedDoors,
		joinedDoor: direction.opposite, centerOffset: [-direction.x * 0.5, -direction.z * 0.5] };
}

function addRoomAndCorridorVariations(rooms: Room[], route: readonly Point[], random: () => number) {
	const largePoolIndex = 2 + Math.floor(random() * 2);
	createLargeRoom(rooms, route[largePoolIndex], route[largePoolIndex + 1], true, random);

	// 広いプール室の出口から複数の通路を続けて水没させる。開口を挟む両側に水域を設定する。
	const floodStart = largePoolIndex + 1;
	const floodEnd = Math.min(floodStart + 2 + Math.floor(random() * 2), route.length - 1);
	for (let index = floodStart; index < floodEnd; index++) {
		const first = route[index];
		const second = route[index + 1];
		const direction = directionBetween(first, second);
		rooms[roomIndex(first)].floodedDoors |= direction.door;
		rooms[roomIndex(second)].floodedDoors |= direction.opposite;
	}

	const galleryChoices = route.length - floodEnd - 2;
	if (galleryChoices > 0) {
		const galleryIndex = floodEnd + 1 + Math.floor(random() * galleryChoices);
		createLargeRoom(rooms, route[galleryIndex], route[galleryIndex + 1], false, random);
	}
}

function buildCameraPath(route: readonly Point[]) {
	const corners = route.map(([x, z], index) => {
		const previous = route[(index + route.length - 1) % route.length];
		const next = route[(index + 1) % route.length];
		const incoming: Point = [x - previous[0], z - previous[1]];
		const outgoing: Point = [next[0] - x, next[1] - z];
		const turns = incoming[0] !== outgoing[0] || incoming[1] !== outgoing[1];
		const radius = turns ? TURN_RADIUS : 0;
		const entry: Point = [x + 0.5 - incoming[0] * radius, z + 0.5 - incoming[1] * radius];
		const exit: Point = [x + 0.5 + outgoing[0] * radius, z + 0.5 + outgoing[1] * radius];
		return { incoming, outgoing, entry, exit, radius };
	});

	const sections: PathSection[] = [];
	let length = 0;
	for (const [index, corner] of corners.entries()) {
		const previous = corners[(index + corners.length - 1) % corners.length];
		const { entry, incoming, outgoing, radius } = corner;
		const lineLength = 1 - previous.radius - radius;
		sections.push({ kind: 'line', start: previous.exit, direction: incoming, startDistance: length, endDistance: length + lineLength });
		length += lineLength;
		if (radius > 0) {
			// 通路の中心線を接線にした円弧で角を曲がる。狭い部屋でも円弧は中央の空間に収まる。
			// 直線と円弧を実際の長さで並べると、時刻から引いた距離だけ等速に進める。
			const turnLength = radius * Math.PI / 2;
			const center: Point = [entry[0] + outgoing[0] * radius, entry[1] + outgoing[1] * radius];
			sections.push({ kind: 'turn', center, incoming, outgoing, startDistance: length, endDistance: length + turnLength });
			length += turnLength;
		}
	}

	return {
		sections, length,
		startDistance: sections[0].endDistance + corners[0].radius - START_ROOM_APPROACH,
	};
}

export function generatePoolroomsLevel(seedValue: number) {
	const seed = normalizeRandomSeed(seedValue);
	let drawIndex = 0;
	const random = () => randomAt(drawIndex++, seed);

	const center = Math.floor((GRID_SIZE - 1) / 2);
	const route: Point[] = [[center - 1, center - 1], [center, center - 1], [center, center], [center - 1, center]];
	const occupied = new Set(route.map(roomIndex));
	while (route.length < ROUTE_ROOM_COUNT) {
		// 既存の辺を、未使用の2部屋を経由するコの字の通路へ置き換えて閉路を伸ばす。
		// 各部屋を一度ずつ通る閉路なので、行き止まりやカメラの折り返しが生じない。
		const detours: { insertAt: number; first: Point; second: Point }[] = [];
		for (const [index, from] of route.entries()) {
			const to = route[(index + 1) % route.length];
			for (const side of [-1, 1]) {
				const offsetX = (to[1] - from[1]) * side;
				const offsetZ = (from[0] - to[0]) * side;
				const first: Point = [from[0] + offsetX, from[1] + offsetZ];
				const second: Point = [to[0] + offsetX, to[1] + offsetZ];
				if (insideGrid(first) && insideGrid(second) && !occupied.has(roomIndex(first)) && !occupied.has(roomIndex(second))) {
					detours.push({ insertAt: index + 1, first, second });
				}
			}
		}
		if (detours.length === 0) break;
		const { insertAt, first, second } = detours[Math.floor(random() * detours.length)];
		route.splice(insertAt, 0, first, second);
		occupied.add(roomIndex(first));
		occupied.add(roomIndex(second));
	}

	if (random() < 0.5) route.reverse();
	const offset = Math.floor(random() * route.length);
	route.push(...route.splice(0, offset));
	const startRoom = roomIndex(route[0]);
	const startIncoming: Point = [route[0][0] - route[route.length - 1][0], route[0][1] - route[route.length - 1][1]];
	const roomPositions = [...route];
	const doors = new Uint32Array(GRID_SIZE * GRID_SIZE);

	function connect(from: Point, to: Point) {
		const direction = directionBetween(from, to);
		doors[roomIndex(from)] |= direction.door;
		doors[roomIndex(to)] |= direction.opposite;
	}

	for (const [index, room] of route.entries()) connect(room, route[(index + 1) % route.length]);

	for (let sideRoomIndex = 0; sideRoomIndex < SIDE_ROOM_COUNT; sideRoomIndex++) {
		const branches: { from: Point; to: Point }[] = [];
		for (const from of roomPositions) {
			for (const { x, z } of directions) {
				const to: Point = [from[0] + x, from[1] + z];
				if (insideGrid(to) && !occupied.has(roomIndex(to))) branches.push({ from, to });
			}
		}
		const { from, to } = branches[Math.floor(random() * branches.length)];
		occupied.add(roomIndex(to));
		roomPositions.push(to);
		connect(from, to);
	}
	// 隣接する部屋の一部に別の通り道を作る。開口は両側の部屋で同じデータから設定する。
	for (const from of roomPositions) {
		const fromIndex = roomIndex(from);
		for (const { x, z, door } of directions) {
			const to: Point = [from[0] + x, from[1] + z];
			const toIndex = roomIndex(to);
			if (insideGrid(to) && toIndex > fromIndex && occupied.has(toIndex) && (doors[fromIndex] & door) === 0 && random() < 0.22) {
				connect(from, to);
			}
		}
	}

	const rooms = Array<Room>(GRID_SIZE * GRID_SIZE).fill(emptyRoom);
	for (const cell of roomPositions) {
		const index = roomIndex(cell);
		const isStart = index === startRoom;
		if (!isStart && random() < 0.32) {
			rooms[index] = { ...emptyRoom, doors: doors[index], halfExtent: [0.19, 0.19], ceiling: 0.335 };
			continue;
		}
		const transpose = random() < 0.5;
		const width = 0.385 + 0.035 * random();
		const depth = isStart ? 0.41 : 0.285 + 0.11 * random();
		const halfExtent: Point = transpose ? [depth, width] : [width, depth];
		const hasPool = isStart || random() < 0.75;
		const hasSkylight = isStart || random() < 0.40;
		const ceiling = 0.47 + 0.13 * random();

		// 最初の部屋では進行方向の奥に天窓を置き、水底と光の筋を同じ視点から見られるようにする。
		const skylightCenter: Point = isStart
			? [0.12 * startIncoming[0], 0.12 * startIncoming[1]]
			: [0.14 * (random() - 0.5), 0.14 * (random() - 0.5)];
		const angle = random() * 2 * Math.PI;
		const lightSlope: Point = isStart
			? [0.31 * startIncoming[0] - 0.16 * startIncoming[1], 0.31 * startIncoming[1] + 0.16 * startIncoming[0]]
			: [0.36 * Math.cos(angle), 0.36 * Math.sin(angle)];
		rooms[index] = {
			...emptyRoom,
			halfExtent, ceiling, doors: doors[index],
			poolHalfExtent: hasPool ? [halfExtent[0] - 0.085, halfExtent[1] - 0.085] : [0, 0],
			// 天窓のある部屋では水面から開口までの見通しを確保し、その間を通る反射光を近似する。
			pillarRadius: !isStart && random() < 0.42 && !hasSkylight ? 0.032 : 0,
			skylightStrength: hasSkylight ? 0.9 + 0.55 * random() : 0,
			skylightCenter, lightSlope,
		};
	}
	addRoomAndCorridorVariations(rooms, route, random);
	return { rooms, cameraPath: buildCameraPath(route) };
}

type CameraPath = ReturnType<typeof buildCameraPath>;

export function samplePoolroomsCameraPath(path: CameraPath, traveledDistance: number): Point {
	let distance = (path.startDistance + traveledDistance) % path.length;
	// 負の端数を加えて周回の終点に丸められた場合も、経路の始点として扱う。
	if (distance < 0) distance = (distance + path.length) % path.length;
	const section = path.sections.find(({ endDistance }) => distance < endDistance)!;
	const offset = distance - section.startDistance;
	if (section.kind === 'line') {
		return [section.start[0] + section.direction[0] * offset, section.start[1] + section.direction[1] * offset];
	}
	const angle = offset / TURN_RADIUS;
	const alongIncoming = Math.sin(angle) * TURN_RADIUS;
	const alongOutgoing = Math.cos(angle) * TURN_RADIUS;
	return [
		section.center[0] + section.incoming[0] * alongIncoming - section.outgoing[0] * alongOutgoing,
		section.center[1] + section.incoming[1] * alongIncoming - section.outgoing[1] * alongOutgoing,
	];
}
