import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DOOR_NEGATIVE_X, DOOR_NEGATIVE_Z, DOOR_POSITIVE_X, DOOR_POSITIVE_Z, GRID_SIZE,
	generatePoolroomsLevel, samplePoolroomsCameraPath } from '../src/fx/poolrooms/level.ts';

const directions = [
	[1, 0, DOOR_POSITIVE_X, DOOR_NEGATIVE_X], [-1, 0, DOOR_NEGATIVE_X, DOOR_POSITIVE_X],
	[0, 1, DOOR_POSITIVE_Z, DOOR_NEGATIVE_Z], [0, -1, DOOR_NEGATIVE_Z, DOOR_POSITIVE_Z],
];

// 【Seedで再現するマップの開口がつながり、カメラが通路内を周回する】
// 区画の片側だけに開口があると描画上の行き止まりが生まれる。複数のSeedで両側の開口を照合する。
// 部屋を直線で結ぶだけでは曲がり角で進行方向が跳ねるので、閉路の継ぎ目でも姿勢が連続することを確認する。
test('generates connected rooms and a continuous closed camera path from the seed', () => {
	assert.deepEqual(generatePoolroomsLevel(13), generatePoolroomsLevel(13));
	assert.notDeepEqual(generatePoolroomsLevel(13), generatePoolroomsLevel(14));

	for (let seed = -16; seed < 32; seed++) {
		const { rooms, cameraPath } = generatePoolroomsLevel(seed);
		for (const [index, room] of rooms.entries()) {
			const x = index % GRID_SIZE;
			const z = Math.floor(index / GRID_SIZE);
			for (const [offsetX, offsetZ, door, opposite] of directions) {
				if ((room.doors & door) === 0) continue;
				const neighborX = x + offsetX;
				const neighborZ = z + offsetZ;
				assert.ok(neighborX >= 0 && neighborX < GRID_SIZE && neighborZ >= 0 && neighborZ < GRID_SIZE);
				assert.ok((rooms[neighborX + neighborZ * GRID_SIZE].doors & opposite) !== 0);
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

		function at(distance) {
			return samplePoolroomsCameraPath(cameraPath, distance - cameraPath.startDistance);
		}
		for (let distance = 0; distance < cameraPath.length; distance += 0.0125) {
			const [x, z] = at(distance);
			const room = rooms[Math.floor(x) + Math.floor(z) * GRID_SIZE];
			const localX = x - Math.floor(x) - 0.5;
			const localZ = z - Math.floor(z) - 0.5;
			const absoluteX = Math.abs(localX);
			const absoluteZ = Math.abs(localZ);
			const insideRoom = absoluteX < room.halfExtent[0] - 0.03 && absoluteZ < room.halfExtent[1] - 0.03;
			const followsDoorX = absoluteZ < 0.035 && (room.doors & (localX > 0 ? DOOR_POSITIVE_X : DOOR_NEGATIVE_X)) !== 0;
			const followsDoorZ = absoluteX < 0.035 && (room.doors & (localZ > 0 ? DOOR_POSITIVE_Z : DOOR_NEGATIVE_Z)) !== 0;
			assert.ok(insideRoom || followsDoorX || followsDoorZ, 'camera keeps clearance from room and corridor edges');
			if (room.pillarRadius > 0) {
				const distanceToPillar = Math.hypot(absoluteX - room.halfExtent[0] + 0.049, absoluteZ - room.halfExtent[1] + 0.049);
				assert.ok(distanceToPillar > room.pillarRadius + 0.03, 'camera keeps clearance from pillars');
			}
		}

		const seam = at(0);
		const [beforeX, beforeZ] = at(-0.001);
		const [afterX, afterZ] = at(0.001);
		assert.deepEqual(at(cameraPath.length), seam);
		assert.deepEqual(at(-Number.EPSILON), seam);
		assert.ok(Math.hypot(afterX + beforeX - 2 * seam[0], afterZ + beforeZ - 2 * seam[1]) < 0.00001);
	}
});
