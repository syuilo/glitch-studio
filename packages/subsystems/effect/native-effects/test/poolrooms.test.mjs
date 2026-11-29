import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	BRIDGE_ALONG_X, BRIDGE_ALONG_Z, COLUMN_HALL, COLUMN_SPACING, DOOR_NEGATIVE_X, DOOR_NEGATIVE_Z, DOOR_POSITIVE_X, DOOR_POSITIVE_Z,
	GRID_SIZE, generatePoolroomsLevel, samplePoolroomsCameraPath,
} from '../src/fx/poolrooms/level.ts';

const directions = [
	[1, 0, DOOR_POSITIVE_X, DOOR_NEGATIVE_X], [-1, 0, DOOR_NEGATIVE_X, DOOR_POSITIVE_X],
	[0, 1, DOOR_POSITIVE_Z, DOOR_NEGATIVE_Z], [0, -1, DOOR_NEGATIVE_Z, DOOR_POSITIVE_Z],
];

// 【Seedで再現するマップの開口がつながり、カメラが通路内を周回する】
// 区画の片側だけに開口があると描画上の行き止まりが生まれる。複数のSeedで両側の開口を照合する。
// 大部屋の形と水没した通路は区画境界をまたぐので、両側で定義が一致し、カメラ経路上に現れることも確認する。
// 柱のある広間を通り、橋の床を踏む経路を進み、横窓のプール室へ入れることを同じ周回で確認する。
// 部屋を直線で結ぶだけでは曲がり角で進行方向が跳ねるので、閉路の継ぎ目でも姿勢が連続することを確認する。
test('generates connected rooms and a continuous closed camera path from the seed', () => {
	assert.deepEqual(generatePoolroomsLevel(13), generatePoolroomsLevel(13));
	assert.notDeepEqual(generatePoolroomsLevel(13), generatePoolroomsLevel(14));

	for (let seed = -16; seed < 32; seed++) {
		const { rooms, cameraPath } = generatePoolroomsLevel(seed);
		for (const [index, room] of rooms.entries()) {
			const x = index % GRID_SIZE;
			const z = Math.floor(index / GRID_SIZE);
			assert.equal(room.floodedDoors & ~room.doors, 0);
			assert.equal(room.floodedDoors & room.joinedDoors, 0);
			assert.equal(room.joinedDoors & ~room.doors, 0);
			for (const [offsetX, offsetZ, door, opposite] of directions) {
				if ((room.doors & door) === 0) continue;
				const neighborX = x + offsetX;
				const neighborZ = z + offsetZ;
				assert.ok(neighborX >= 0 && neighborX < GRID_SIZE && neighborZ >= 0 && neighborZ < GRID_SIZE);
				const neighbor = rooms[neighborX + neighborZ * GRID_SIZE];
				assert.ok((neighbor.doors & opposite) !== 0);
				assert.equal((room.floodedDoors & door) !== 0, (neighbor.floodedDoors & opposite) !== 0);
				assert.equal((room.joinedDoors & door) !== 0, (neighbor.joinedDoors & opposite) !== 0);
				if ((room.joinedDoors & door) !== 0) {
					assert.deepEqual([x + room.centerOffset[0], z + room.centerOffset[1]],
						[neighborX + neighbor.centerOffset[0], neighborZ + neighbor.centerOffset[1]]);
					assert.deepEqual(room.halfExtent, neighbor.halfExtent);
					assert.deepEqual(room.poolHalfExtent, neighbor.poolHalfExtent);
					assert.deepEqual(room.openingCenter, neighbor.openingCenter);
					assert.deepEqual(room.lightSlope, neighbor.lightSlope);
					assert.equal(room.openingStrength, neighbor.openingStrength);
					assert.equal(room.ceiling, neighbor.ceiling);
					assert.equal(room.kind, neighbor.kind);
					assert.equal(room.bridgeCenter, neighbor.bridgeCenter);
					assert.ok(room.ceiling > 0.60 && Math.max(...room.halfExtent) > 0.80);
				}
			}
		}

		const occupied = rooms.flatMap((room, index) => room.doors === 0 ? [] : [index]);
		const reached = new Set([occupied[0]]);
		for (const index of reached) {
			for (const [offsetX, offsetZ, door] of directions) {
				if ((rooms[index].doors & door) !== 0) reached.add(index + offsetX + offsetZ * GRID_SIZE);
			}
		}
		assert.equal(reached.size, occupied.length);
		assert.equal(rooms.filter(room => room.kind === COLUMN_HALL).length, 4, 'the flooded colonnade occupies four cells');

		function at(distance) {
			return samplePoolroomsCameraPath(cameraPath, distance - cameraPath.startDistance);
		}
		let previousCell = null;
		let hallCrossings = 0;
		let floodedCrossings = 0;
		let columnHallCrossings = 0;
		let crossesBridge = false;
		let visitsWindowPool = false;
		for (let distance = 0; distance < cameraPath.length; distance += 0.0125) {
			const [x, z] = at(distance);
			const cellX = Math.floor(x);
			const cellZ = Math.floor(z);
			const room = rooms[cellX + cellZ * GRID_SIZE];
			if (previousCell != null && (previousCell.x !== cellX || previousCell.z !== cellZ)) {
				const previousRoom = rooms[previousCell.x + previousCell.z * GRID_SIZE];
				const direction = directions.find(([offsetX, offsetZ]) => previousCell.x + offsetX === cellX && previousCell.z + offsetZ === cellZ);
				assert.ok(direction != null && (previousRoom.doors & direction[2]) !== 0);
				const joined = (previousRoom.joinedDoors & direction[2]) !== 0;
				hallCrossings += Number(joined && room.kind === 0);
				columnHallCrossings += Number(joined && room.kind === COLUMN_HALL);
				floodedCrossings += Number((previousRoom.floodedDoors & direction[2]) !== 0);
			}
			previousCell = { x: cellX, z: cellZ };
			const localX = x - cellX - 0.5;
			const localZ = z - cellZ - 0.5;
			const roomX = localX - room.centerOffset[0];
			const roomZ = localZ - room.centerOffset[1];
			const absoluteX = Math.abs(roomX);
			const absoluteZ = Math.abs(roomZ);
			const insideRoom = absoluteX < room.halfExtent[0] - 0.03 && absoluteZ < room.halfExtent[1] - 0.03;
			const followsDoorX = Math.abs(localZ) < 0.035 && (room.doors & (localX > 0 ? DOOR_POSITIVE_X : DOOR_NEGATIVE_X)) !== 0;
			const followsDoorZ = Math.abs(localX) < 0.035 && (room.doors & (localZ > 0 ? DOOR_POSITIVE_Z : DOOR_NEGATIVE_Z)) !== 0;
			assert.ok(insideRoom || followsDoorX || followsDoorZ, 'camera keeps clearance from room and corridor edges');
			if (room.kind === COLUMN_HALL) {
				const columnCenter = position => COLUMN_SPACING * (Math.round(position / COLUMN_SPACING - 0.5) + 0.5);
				const distanceToPillar = Math.hypot(roomX - columnCenter(roomX), roomZ - columnCenter(roomZ));
				assert.ok(distanceToPillar > room.pillarRadius + 0.03, 'camera keeps clearance from the colonnade');
			} else if (room.pillarRadius > 0) {
				const distanceToPillar = Math.hypot(absoluteX - room.halfExtent[0] + 0.049, absoluteZ - room.halfExtent[1] + 0.049);
				assert.ok(distanceToPillar > room.pillarRadius + 0.03, 'camera keeps clearance from pillars');
			}
			if (room.kind === BRIDGE_ALONG_X || room.kind === BRIDGE_ALONG_Z) {
				const along = (room.kind === BRIDGE_ALONG_X ? roomZ : roomX) - room.bridgeCenter;
				const across = room.kind === BRIDGE_ALONG_X ? roomX : roomZ;
				assert.ok(Math.abs(along) < 0.11 || (along * room.bridgeExit > 0 && Math.abs(across) < 0.11), 'camera stays above the bridge deck');
				crossesBridge = true;
			}
			if (room.openingWall !== 0 && absoluteX < room.poolHalfExtent[0] && absoluteZ < room.poolHalfExtent[1]) visitsWindowPool = true;
		}
		assert.ok(hallCrossings >= 1 && floodedCrossings >= 2, 'the camera visits a large room and a stretch of flooded corridors');
		assert.ok(columnHallCrossings >= 1 && crossesBridge && visitsWindowPool, 'the loop traverses all three new landmarks');

		const seam = at(0);
		const [beforeX, beforeZ] = at(-0.001);
		const [afterX, afterZ] = at(0.001);
		assert.deepEqual(at(cameraPath.length), seam);
		assert.deepEqual(at(-Number.EPSILON), seam);
		assert.ok(Math.hypot(afterX + beforeX - 2 * seam[0], afterZ + beforeZ - 2 * seam[1]) < 0.00001);
	}
});
