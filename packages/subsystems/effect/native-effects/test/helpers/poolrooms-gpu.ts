import vertexCode from '@gs/shared/gpu/vertex.wgsl?raw';
import { createEffectInstance } from '@gs/subsystems_effect_renderer/create-effect-instance.ts';
import type { NativeParameterValues } from '../../src/multipass.ts';
import definition from '../../src/fx/poolrooms/_def_.ts';
import implementation from '../../src/fx/poolrooms/_impl_.ts';
import { createTestInputs, nativeEffectProbe } from './native-effect-probe.ts';

type Parameters = NativeParameterValues<typeof definition.paramDefs>;
const probe = nativeEffectProbe(definition, implementation);

function assert(condition: boolean, message: string) {
	if (!condition) throw new Error(message);
}

export async function run() {
	const adapter = await navigator.gpu.requestAdapter();
	if (adapter == null) throw new Error('WebGPU adapter unavailable');
	const device = await adapter.requestDevice();
	const wgpu = { device, defaultVertexShaderModule: device.createShaderModule({ code: vertexCode }), enable32bitDataTextures: false };
	const disposers: (() => void)[] = [];
	const errors: string[] = [];
	device.addEventListener('uncapturederror', event => errors.push(event.error.message));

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
		const later = await render(9.75);
		const earlier = await render(-2.25);
		assert(changed(initial, later, 0.04) > 1500 && changed(initial, earlier, 0.04) > 1500, 'the camera moves through the level');
		assert(changed(initial, await render(0), 0) === 0, 'seek back to exactly the same frame');
		const otherSeed = await createRenderer(112, 72, 19);
		assert(changed(initial, await otherSeed(0), 0.04) > 850, 'seed changes the level and view');
		const withoutCaustics = await render(0, { causticsStrength: 0 });
		const thirdOfFrame = 24 * 112 * 4;
		assert(changed(initial.subarray(2 * thirdOfFrame), withoutCaustics.subarray(2 * thirdOfFrame), 0.04) > 35, 'transmitted caustics illuminate the pool');
		// 上3分の1は視点より上を向くレイなので、水面や水中の描画の変化で合格することがない。
		assert(changed(initial.subarray(0, thirdOfFrame), withoutCaustics.subarray(0, thirdOfFrame), 0.025) > 40, 'reflected caustics illuminate surfaces above water');
		assert(changed(initial, await render(0, { tileGloss: 0 }), 0.015) > 150, 'the glaze adds visible reflections');
		assert(changed(initial, await render(0, { lightIntensity: 0 }), 0.04) > 500, 'skylight visibly illuminates the room');
		assert(initial.some((value, index) => index % 4 !== 3 && value > 1), 'highlight radiance above one is preserved');

		// Seed 0の8.5秒では、この画素の壁タイルが天窓で照らされた床を映す。
		// 水の集光を止め、周囲の淡い光沢だけでは生まれない明るさを確認する。
		const floorReflection = await render(8.5, { causticsStrength: 0 });
		const matteWall = await render(8.5, { causticsStrength: 0, tileGloss: 0 });
		const reflectedFloorGreen = (45 * 112 + 73) * 4 + 1;
		assert(floorReflection[reflectedFloorGreen] - matteWall[reflectedFloorGreen] > 0.10, 'the glazed wall reflects the sunlit floor');

		const renderTiled = await createRenderer(112, 72, 0, undefined, 31);
		assert(changed(initial, await renderTiled(0), 0) === 0, 'tiled output matches the full pass');
		const frozenCamera = await createRenderer(72, 112, 0, 0);
		assert(changed(await frozenCamera(0), await frozenCamera(2.5), 0.02) > 30, 'the water moves with a fixed camera in portrait');

		const darkCorridor = await render(15);
		const sumGreen = (image: Float32Array) => image.reduce((sum, value, index) => index % 4 === 1 ? sum + value : sum, 0);
		assert(sumGreen(darkCorridor) < 0.70 * sumGreen(initial), 'the corridor is darker away from skylights');
		const unlit = await render(15, { lightIntensity: 0 });
		const lowFlashlight = await render(15, { lightIntensity: 0, flashlightIntensity: 0.8 });
		const highFlashlight = await render(15, { lightIntensity: 0, flashlightIntensity: 1.6 });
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
		assert(errors.length === 0, errors.join('\n'));
	} finally {
		for (const dispose of disposers) dispose();
		device.destroy();
	}
}
