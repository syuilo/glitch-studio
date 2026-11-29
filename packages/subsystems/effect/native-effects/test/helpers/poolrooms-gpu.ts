import vertexCode from '@gs/shared/gpu/vertex.wgsl?raw';
import { createShaderBuffer } from '@gs/shared/gpu/shader-buffer.ts';
import { createEffectInstance } from '@gs/subsystems_effect_renderer/create-effect-instance.ts';
import type { NativeParameterValues } from '../../src/multipass.ts';
import definition from '../../src/fx/poolrooms/_def_.ts';
import implementation from '../../src/fx/poolrooms/_impl_.ts';
import {
	BRIDGE_ALONG_X, BRIDGE_ALONG_Z, COLUMN_HALL, DOOR_NEGATIVE_X, DOOR_NEGATIVE_Z, DOOR_POSITIVE_X, DOOR_POSITIVE_Z, generatePoolroomsLevel, GRID_SIZE,
} from '../../src/fx/poolrooms/level.ts';
import shader, { uniforms } from '../../src/fx/poolrooms/poolrooms.shader.ts?shader';
import { createTestInputs, nativeEffectProbe } from './native-effect-probe.ts';

type Parameters = NativeParameterValues<typeof definition.paramDefs>;
const probe = nativeEffectProbe(definition, implementation);

function assert(condition: boolean, message: string) {
	if (!condition) throw new Error(message);
}

async function verifyGeometryAcrossCells(device: GPUDevice) {
	const { rooms } = generatePoolroomsLevel(0);
	const directions = [[1, 0, DOOR_POSITIVE_X], [-1, 0, DOOR_NEGATIVE_X], [0, 1, DOOR_POSITIVE_Z], [0, -1, DOOR_NEGATIVE_Z]];
	const hallIndex = rooms.findIndex(room => room.kind === 0 && room.joinedDoors !== 0 && room.poolHalfExtent[0] > 0);
	const [hallX, hallZ] = directions.find(([, , door]) => (door & rooms[hallIndex].joinedDoors) !== 0)!;
	const hallLength = 0.5 + rooms[hallIndex].halfExtent[hallX !== 0 ? 0 : 1];

	const corridorIndex = rooms.findIndex((room, index) => room.joinedDoors === 0 && directions.some(([x, z, door]) =>
		(room.floodedDoors & door) !== 0 && rooms[index + x + z * GRID_SIZE].joinedDoors === 0));
	const [wetX, wetZ] = directions.find(([x, z, door]) => (rooms[corridorIndex].floodedDoors & door) !== 0
		&& rooms[corridorIndex + x + z * GRID_SIZE].joinedDoors === 0)!;
	const wetOriginX = corridorIndex % GRID_SIZE + 0.5 + wetX * 0.44;
	const wetOriginZ = Math.floor(corridorIndex / GRID_SIZE) + 0.5 + wetZ * 0.44;
	const receiverCell = corridorIndex + wetX + wetZ * GRID_SIZE;
	const columnIndex = rooms.findIndex(room => room.kind === COLUMN_HALL);
	const columnRoom = rooms[columnIndex];
	const columnCenter = [columnIndex % GRID_SIZE + 0.5 + columnRoom.centerOffset[0],
		Math.floor(columnIndex / GRID_SIZE) + 0.5 + columnRoom.centerOffset[1]];
	const bridgeIndex = rooms.findIndex(room => (room.kind === BRIDGE_ALONG_X && room.centerOffset[1] + room.bridgeCenter === 0)
		|| (room.kind === BRIDGE_ALONG_Z && room.centerOffset[0] + room.bridgeCenter === 0));
	const bridgeRoom = rooms[bridgeIndex];
	const tunnelLength = bridgeRoom.halfExtent[bridgeRoom.kind === BRIDGE_ALONG_X ? 1 : 0] + Math.abs(bridgeRoom.bridgeCenter);
	const windowIndex = rooms.findIndex(room => room.openingWall !== 0);
	const module = device.createShaderModule({ code: shader + /* wgsl */ `
@group(0) @binding(4) var<storage, read_write> samples: array<vec4f>;
@compute @workgroup_size(1)
fn verifyGeometry() {
	// 通路のアーチより高い位置から、大部屋を区画境界越しに見通す。
	let hall = traceScene(vec3f(${hallIndex % GRID_SIZE + 0.5}, 0.53, ${Math.floor(hallIndex / GRID_SIZE) + 0.5}),
		vec3f(${hallX}, 0.0, ${hallZ}), 2.1, 96u, false, false);
	let above = vec3f(${wetOriginX}, 0.11, ${wetOriginZ});
	let direction = normalize(vec3f(${wetX}, -0.6, ${wetZ}));
	let water = traceScene(above, direction, 0.45, 96u, true, false);
	let surface = above + direction * water.distance;
	let bottom = traceScene(surface, -UP, 0.4, 48u, false, false);
	let crossing = traceScene(vec3f(${wetOriginX}, -0.066, ${wetOriginZ}),
		vec3f(${wetX}, 0.0, ${wetZ}), 0.20, 96u, false, false);
	samples[0] = vec4f(f32(hall.surface), hall.distance, f32(water.surface), f32(water.cell.x + water.cell.y * GRID_SIZE));
	samples[1] = vec4f(surface.y, f32(bottom.surface), surface.y - bottom.distance, select(-1.0, crossing.distance, crossing.surface == MISS));

	// 広間の区画境界を挟んで別々の柱に当たる。柱の間を通るレイは床下でも境界で止まらない。
	let colonnade = vec3f(${columnCenter[0]}, 0.28, ${columnCenter[1]});
	let east = vec3f(1.0, 0.0, 0.0);
	let row = colonnade + vec3f(-0.26, 0.0, 0.5 * COLUMN_SPACING);
	let firstColumn = traceScene(row, east, 0.24, 96u, false, false);
	let nextColumn = traceScene(row + east * COLUMN_SPACING, east, 0.24, 96u, false, false);
	let hallWater = traceScene(colonnade, -UP, 0.5, 96u, true, false);
	let hallUnderwater = traceScene(vec3f(colonnade.x - 0.16, -0.066, colonnade.z), east, 0.32, 96u, false, false);
	samples[2] = vec4f(select(-1.0, firstColumn.distance, firstColumn.surface == SOLID),
		select(-1.0, nextColumn.distance, nextColumn.surface == SOLID),
		select(-1.0, colonnade.y - hallWater.distance, hallWater.surface == WATER),
		select(-1.0, hallUnderwater.distance, hallUnderwater.surface == MISS));

	// 橋の中央、手すり、その外側のトンネル底を別々の高さに描画する。
	let bridge = vec3f(${bridgeIndex % GRID_SIZE + 0.5}, 0.155, ${Math.floor(bridgeIndex / GRID_SIZE) + 0.5});
	let bridgeRoom = level.rooms[${bridgeIndex}];
	let alongTunnel = select(east, vec3f(0.0, 0.0, 1.0), bridgeRoom.kind == BRIDGE_ALONG_X) * select(1.0, -1.0, bridgeRoom.bridgeExit > 0.0);
	let deck = traceScene(bridge, -UP, 1.0, 96u, true, false);
	let rail = traceScene(bridge + alongTunnel * 0.103, -UP, 1.0, 96u, true, false);
	let tunnel = traceScene(bridge + alongTunnel * 0.265, -UP, 1.0, 96u, true, false);
	let towardFarEnd = -sign(bridgeRoom.bridgeCenter) * select(east, vec3f(0.0, 0.0, 1.0), bridgeRoom.kind == BRIDGE_ALONG_X);
	let farEnd = traceScene(vec3f(bridge.x, -0.24, bridge.z), towardFarEnd, 3.1, 96u, false, false);
	samples[3] = vec4f(select(-1.0, bridge.y - deck.distance, deck.surface == SOLID),
		select(-1.0, bridge.y - rail.distance, rail.surface == SOLID),
		select(-1.0, bridge.y - tunnel.distance, tunnel.surface == SOLID),
		select(-1.0, farEnd.distance, farEnd.surface == SOLID));

	let windowCell = vec2i(${windowIndex % GRID_SIZE}, ${Math.floor(windowIndex / GRID_SIZE)});
	let window = readRoom(windowCell);
	let aperture = daylightOpening(window);
	let face = aperture.center + vec3f(${windowIndex % GRID_SIZE + 0.5}, 0.0, ${Math.floor(windowIndex / GRID_SIZE) + 0.5});
	let windowView = face - 0.22 * aperture.outward;
	let windowHit = traceScene(windowView, aperture.outward, 0.4, 96u, false, true);
	let hitLocal = aperture.center + (windowHit.distance - 0.22) * aperture.outward;
	let toWindow = lightDirection(window);
	let shaftMiddle = face + 0.5 * OPENING_DEPTH * aperture.outward;
	let sunlitWater = shaftMiddle - ((shaftMiddle.y - WATER_HEIGHT) / toWindow.y) * toWindow;
	samples[4] = vec4f(select(-1.0, windowHit.distance, windowHit.surface == SOLID && hitsDaylightOpening(window, hitLocal)),
		unitDaylight(window, sunlitWater, UP, windowCell),
		unitDaylight(window, sunlitWater + vec3f(0.0, 0.27, 0.0), UP, windowCell),
		sampleProbePath(windowView, aperture.outward, 0u).g);

	// 同じ柱を挟んで、採光口側を遮る場合と受光面側を遮る場合の両方を作る。
	let hallRoom = level.rooms[${columnIndex}];
	let waterInRow = vec3f(colonnade.x, WATER_HEIGHT, row.z);
	let nearColumn = vec3f(colonnade.x - 0.047, 0.25, row.z);
	let beyondColumn = vec3f(colonnade.x - COLUMN_SPACING, 0.25, row.z);
	let throughColumn = beyondColumn - waterInRow;
	let waterAtRim = vec3f(colonnade.x + hallRoom.poolHalfExtent.x - 0.012, WATER_HEIGHT, colonnade.z);
	let acrossRim = waterAtRim + vec3f(0.047, 0.017, 0.0);
	samples[5] = vec4f(f32(reflectedPathClear(hallRoom, colonnade.xz, nearColumn, waterInRow, UP, 0.41)),
		f32(reflectedPathClear(hallRoom, colonnade.xz, beyondColumn, waterInRow, UP, 0.41)),
		f32(reflectedPathClear(hallRoom, colonnade.xz, nearColumn, waterInRow, normalize(throughColumn), length(throughColumn))),
		f32(reflectedPathClear(hallRoom, colonnade.xz, acrossRim, waterAtRim, UP, 0.41)));
}
` });
	const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'verifyGeometry' } });
	const values = createShaderBuffer(uniforms.level);
	values.set({ rooms });
	const levelBuffer = device.createBuffer({ size: values.arrayBuffer.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
	const size = 6 * 16;
	const results = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
	const readback = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
	try {
		device.queue.writeBuffer(levelBuffer, 0, values.arrayBuffer);
		const bindGroup = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
			{ binding: 1, resource: { buffer: levelBuffer } },
			{ binding: 4, resource: { buffer: results } },
		] });
		const encoder = device.createCommandEncoder();
		const pass = encoder.beginComputePass();
		pass.setPipeline(pipeline);
		pass.setBindGroup(0, bindGroup);
		pass.dispatchWorkgroups(1);
		pass.end();
		encoder.copyBufferToBuffer(results, 0, readback, 0, size);
		device.queue.submit([encoder.finish()]);
		await readback.mapAsync(GPUMapMode.READ);
		const [
			hallHit, hallDistance, waterHit, waterCell, waterLevel, bottomHit, bottomLevel, crossingDistance,
			firstColumn, nextColumn, hallWaterLevel, underwaterDistance, deckHeight, railHeight, tunnelHeight, farEnd,
			windowDepth, sunlitPool, shadedPool, bakedWindow, clearCaustic, blockedReceiver, blockedSource, blockedRim,
		] = new Float32Array(readback.getMappedRange());
		readback.unmap();
		assert(hallHit === 1 && Math.abs(hallDistance - hallLength) < 0.004, 'the tall room is open across the cell boundary');
		assert(waterHit === 2 && waterCell === receiverCell && Math.abs(waterLevel + 0.014) < 0.001, 'the ray sees water on the other side of the corridor');
		assert(bottomHit === 1 && Math.abs(bottomLevel + 0.118) < 0.004, 'the flooded corridor has a submerged floor');
		assert(Math.abs(crossingDistance - 0.20) < 0.001, 'the flooded corridor has no submerged wall at the cell boundary');
		const columnDistance = 0.125 - columnRoom.pillarRadius;
		assert(Math.abs(firstColumn - columnDistance) < 0.002 && Math.abs(nextColumn - columnDistance) < 0.002,
			'the flooded hall has rows of columns across cell boundaries');
		assert(Math.abs(hallWaterLevel + 0.014) < 0.001 && Math.abs(underwaterDistance - 0.32) < 0.001, 'the hall is flooded across the cell boundary');
		assert(Math.abs(deckHeight) < 0.001 && railHeight > 0.08 && tunnelHeight < -0.48 && tunnelHeight > -0.5,
			'the bridge has a deck and rails above the tunnel floor');
		assert(tunnelLength > 2 && Math.abs(farEnd - tunnelLength) < 0.004, 'the tunnel extends below the bridge across multiple cells');
		assert(Math.abs(windowDepth - 0.29) < 0.004 && sunlitPool > 1.0 && shadedPool === 0 && bakedWindow > 3.0,
			'the side window sends direct light into the pool and feeds the indirect light bake');
		assert(clearCaustic === 1 && blockedReceiver === 0 && blockedSource === 0 && blockedRim === 0,
			'an obstructed light path casts a caustic shadow on either side of the reflection');
	} finally {
		levelBuffer.destroy();
		results.destroy();
		readback.destroy();
	}
}

export async function run() {
	const adapter = await navigator.gpu.requestAdapter();
	if (adapter == null) throw new Error('WebGPU adapter unavailable');
	const device = await adapter.requestDevice();
	const wgpu = { device, defaultVertexShaderModule: device.createShaderModule({ code: vertexCode }), enable32bitDataTextures: false };
	const disposers: (() => void)[] = [];
	const errors: string[] = [];
	device.addEventListener('uncapturederror', event => errors.push(event.error.message));

	let lightingBakes = 0;
	let discardNextFrame = false;
	const createCommandEncoder = device.createCommandEncoder.bind(device);
	device.createCommandEncoder = descriptor => {
		const encoder = createCommandEncoder(descriptor);
		const beginComputePass = encoder.beginComputePass.bind(encoder);
		encoder.beginComputePass = options => {
			lightingBakes++;
			return beginComputePass(options);
		};
		const beginRenderPass = encoder.beginRenderPass.bind(encoder);
		encoder.beginRenderPass = options => {
			if (discardNextFrame) {
				discardNextFrame = false;
				throw new Error('Discard test frame');
			}
			return beginRenderPass(options);
		};
		return encoder;
	};

	async function createRenderer(width: number, height: number, seed = 0, cameraSpeed = definition.staticSettingDefs.cameraSpeed.defaultValue, tileSize?: number) {
		const resolution = { width, height };
		let params: Partial<Parameters> = {};
		const instance = await createEffectInstance({
			effectSource: { type: 'nativeEffect', id: 'poolrooms' },
			definitions: {
				getNativeEffect: () => definition,
				getCustomShaderEffect: () => { throw new Error('Unexpected Custom Shader Effect'); },
				getNodesEffect: () => { throw new Error('Unexpected Nodes Effect'); },
			},
			resolution,
			usedOutputPorts: new Set(['output']),
			staticSettings: { seed, cameraSpeed },
			inputs: createTestInputs(definition.paramDefs, () => params),
			tiling: tileSize == null ? { mode: 'disabled' } : { mode: 'manual', tileSize },
		}, wgpu, () => ({
			...implementation,
			createOutputTexture(port, resolution, wgpu) { return probe.createTexture(port, { wgpu, resolution }); },
		}));
		const output = instance.outputs.get('output')!.texture;
		const bytesPerRow = Math.ceil(width * 8 / 256) * 256;
		const buffer = device.createBuffer({ size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
		disposers.push(() => { instance.dispose(); buffer.destroy(); });
		const recordReadback = (encoder: GPUCommandEncoder) => encoder.copyTextureToBuffer({ texture: output }, { buffer, bytesPerRow }, resolution);
		return async (time: number, overrides: Partial<Parameters> = {}) => {
			params = overrides;
			const frame = { time, timeDelta: 0 };
			await instance.prepare(frame);
			if (tileSize == null) {
				const encoder = device.createCommandEncoder();
				instance.render(frame, encoder);
				recordReadback(encoder);
				device.queue.submit([encoder.finish()]);
			} else {
				await instance.renderTiled(frame, undefined, undefined, recordReadback);
			}
			await buffer.mapAsync(GPUMapMode.READ);
			const padded = new Float16Array(buffer.getMappedRange());
			const pixels = new Float32Array(width * height * 4);
			for (let row = 0; row < height; row++) {
				const start = row * bytesPerRow / 2;
				pixels.set(padded.subarray(start, start + width * 4), row * width * 4);
			}
			buffer.unmap();
			assert(pixels.every((value, index) => Number.isFinite(value) && (index % 4 !== 3 || value === 1)), 'finite opaque image');
			return pixels;
		};
	}

	function changed(first: Float32Array, second: Float32Array, threshold: number) {
		return first.reduce((count, value, index) => count + Number(Math.abs(value - second[index]) > threshold), 0);
	}

	try {
		const render = await createRenderer(112, 72);
		const initial = await render(0);
		assert(lightingBakes === 1, 'the initial frame bakes skylight once');
		const later = await render(9.75);
		const earlier = await render(-2.25);
		assert(changed(initial, later, 0.04) > 1500 && changed(initial, earlier, 0.04) > 1500, 'the camera moves through the level');
		assert(changed(initial, await render(0), 0) === 0, 'seek back to exactly the same frame');
		const litShadow = await render(4, { tileGloss: 0, causticsStrength: 0 });
		const unlitShadow = await render(4, { tileGloss: 0, causticsStrength: 0, lightIntensity: 0 });
		// Seed 0の4秒で、光の筋と直射光の外にあるタイルへ間接光が届く。
		const shadowedTileGreen = (45 * 112 + 88) * 4 + 1;
		assert(litShadow[shadowedTileGreen] - unlitShadow[shadowedTileGreen] > 0.07, 'baked skylight reaches a shadowed tile');
		assert(lightingBakes === 1, 'seeking and changing light intensity reuse the baked lighting');
		const otherSeed = await createRenderer(112, 72, 19);
		assert(changed(initial, await otherSeed(0), 0.04) > 850, 'seed changes the level and view');
		assert(lightingBakes === 2, 'a different seed bakes a new level');
		const withoutCaustics = await render(0, { causticsStrength: 0 });
		const thirdOfFrame = 24 * 112 * 4;
		assert(changed(initial.subarray(2 * thirdOfFrame), withoutCaustics.subarray(2 * thirdOfFrame), 0.04) > 35, 'transmitted caustics illuminate the pool');
		assert(changed(later, await render(9.75, { tileGloss: 0 }), 0.015) > 350, 'the glaze visibly reflects room geometry');
		// 同じ場面で、9.75秒のプールに明るい室内の形が映る画素を検査する。
		const reflectedRoomOnWater = await render(9.75, { tileGloss: 0, causticsStrength: 0 });
		const waterReflectionGreen = (46 * 112 + 52) * 4 + 1;
		assert(reflectedRoomOnWater[waterReflectionGreen] > 0.22, 'the pool reflects the lit room');
		assert(changed(initial, await render(0, { lightIntensity: 0 }), 0.04) > 500, 'skylight visibly illuminates the room');
		const hdr = await render(0, { lightIntensity: 3 });
		assert(hdr.some((value, index) => index % 4 !== 3 && value > 1), 'highlight radiance above one is preserved');

		// Seed 0の8.5秒では、この画素の壁タイルが天窓で照らされた床を映す。
		// 水の集光を止め、周囲の淡い光沢だけでは生まれない明るさを確認する。
		const floorReflection = await render(8.5, { causticsStrength: 0 });
		const matteWall = await render(8.5, { causticsStrength: 0, tileGloss: 0 });
		const reflectedFloorGreen = (45 * 112 + 73) * 4 + 1;
		assert(floorReflection[reflectedFloorGreen] - matteWall[reflectedFloorGreen] > 0.10, 'the glazed wall reflects the sunlit floor');

		const renderTiled = await createRenderer(112, 72, 0, undefined, 31);
		assert(changed(initial, await renderTiled(0), 0) === 0, 'tiled output matches the full pass');
		const interrupted = await createRenderer(112, 72);
		discardNextFrame = true;
		try {
			await interrupted(0);
			throw new Error('Expected the first frame to be discarded');
		} catch (error) {
			assert(error instanceof Error && error.message === 'Discard test frame', 'discard the first bake before submission');
		}
		assert(changed(initial, await interrupted(0), 0) === 0, 'an unsubmitted bake is rebuilt before drawing');
		const frozenCamera = await createRenderer(72, 112, 0, 0);
		assert(changed(await frozenCamera(0), await frozenCamera(2.5), 0.02) > 30, 'the water moves with a fixed camera in portrait');

		// 縦長で見える天井と上部の壁を切り出し、釉薬の映り込みを止めて水面から届く模様だけを調べる。
		const upperTiles = (pixels: Float32Array) => pixels.subarray(0, 37 * 72 * 4);
		const reflectedCaustics = upperTiles(await frozenCamera(0, { tileGloss: 0 }));
		const movingCaustics = upperTiles(await frozenCamera(0.45, { tileGloss: 0 }));
		const noReflection = { tileGloss: 0, causticsStrength: 0 };
		const matteTiles = upperTiles(await frozenCamera(0, noReflection));
		assert(changed(reflectedCaustics, matteTiles, 0.012) > 15, 'reflected caustics illuminate the upper walls and ceiling');
		assert(changed(reflectedCaustics, movingCaustics, 0.012) > 15, 'reflected caustics move with the wave phase');
		assert(changed(matteTiles, upperTiles(await frozenCamera(0.45, noReflection)), 0) === 0, 'upper tiles are static with the caustics disabled');

		const darkCorridor = await render(15);
		const sumGreen = (image: Float32Array) => image.reduce((sum, value, index) => index % 4 === 1 ? sum + value : sum, 0);
		assert(sumGreen(darkCorridor) < 0.70 * sumGreen(initial), 'the corridor is darker away from skylights');
		const diffuseOnly = { lightIntensity: 0, tileGloss: 0 };
		const unlit = await render(15, diffuseOnly);
		const lowFlashlight = await render(15, { ...diffuseOnly, flashlightIntensity: 0.8 });
		const highFlashlight = await render(15, { ...diffuseOnly, flashlightIntensity: 1.6 });
		const centerGreen = (36 * 112 + 56) * 4 + 1;
		const edgeGreen = (36 * 112 + 4) * 4 + 1;
		const firstGain = lowFlashlight[centerGreen] - unlit[centerGreen];
		const secondGain = highFlashlight[centerGreen] - lowFlashlight[centerGreen];
		assert(firstGain > 0.015, 'the flashlight illuminates the center independently of skylights: ' + firstGain);
		assert(Math.abs(firstGain - secondGain) < 0.001, 'flashlight intensity scales the beam: ' + secondGain);
		assert(highFlashlight[edgeGreen] === unlit[edgeGreen], 'a surface outside the cone stays dark');

		// Seed 0で正面に乾いたタイルが見える時刻を使い、反射の中心と周辺の光量変化を比較する。
		const tileTime = 53.75;
		const flashlightOnly = { lightIntensity: 0, flashlightIntensity: 1.6 };
		const smallSource = await render(tileTime, flashlightOnly);
		const largeSource = await render(tileTime, { ...flashlightOnly, flashlightSourceSize: 1 });
		let brighterCorePixels = 0;
		let darkerEdgePixels = 0;
		for (let index = 1; index < smallSource.length; index += 4) {
			const difference = smallSource[index] - largeSource[index];
			if (difference > 0.04) brighterCorePixels++;
			if (difference < -0.008) darkerEdgePixels++;
		}
		assert(brighterCorePixels > 30 && darkerEdgePixels > 30, 'a small flashlight source concentrates its reflection');
		const matteSmallSource = await render(tileTime, { ...flashlightOnly, tileGloss: 0, flashlightSourceSize: 0 });
		const matteLargeSource = await render(tileTime, { ...flashlightOnly, tileGloss: 0, flashlightSourceSize: 1 });
		assert(changed(matteSmallSource, matteLargeSource, 0) === 0, 'flashlight source size preserves diffuse illumination');
		await verifyGeometryAcrossCells(device);
		assert(errors.length === 0, errors.join('\n'));
	} finally {
		for (const dispose of disposers) dispose();
		device.destroy();
	}
}
