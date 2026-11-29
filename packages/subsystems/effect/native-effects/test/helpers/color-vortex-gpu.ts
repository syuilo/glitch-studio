import { textureShaderInput } from '@gs/shared/gpu/shader-input.ts';
import vertexCode from '@gs/shared/gpu/vertex.wgsl?raw';
import type { StaticSettingValues } from '@gs/shared/static-setting.ts';
import { createEffectInstance } from '@gs/subsystems_effect_renderer/create-effect-instance.ts';
import type { EffectFrameContext, EffectGpuContext } from '@gs/subsystems_effect_renderer/effect-instance.ts';
import definition from '../../src/fx/colorVortex/_def_.ts';
import implementation from '../../src/fx/colorVortex/_impl_.ts';
import { createTestInputs, nativeEffectProbe } from './native-effect-probe.ts';

type ColorVortexSettings = Partial<StaticSettingValues<typeof definition.staticSettingDefs>>;

const resolution = { width: 32, height: 16 };
const stepSeconds = 1 / 60;
const stepMilliseconds = 1000 * stepSeconds;
const probe = nativeEffectProbe(definition, implementation);

function check(condition: boolean, message: string) {
	if (!condition) throw new Error(message);
}

function maxDifference(left: Float16Array, right: Float16Array, onlyAlpha = false) {
	let difference = 0;
	for (let index = onlyAlpha ? 3 : 0; index < left.length; index += onlyAlpha ? 4 : 1) {
		difference = Math.max(difference, Math.abs(left[index] - right[index]));
	}
	return difference;
}

async function createColorVortex(gpu: EffectGpuContext, params: Record<string, unknown>, staticSettings: ColorVortexSettings) {
	const { device } = gpu;
	const useTiling = staticSettings.simulationQuality === 'Ultra';
	const effect = await createEffectInstance({
		effectSource: { type: 'nativeEffect', id: 'colorVortex' },
		definitions: { getNativeEffect: () => definition, getNodesEffect: () => null, getCustomShaderEffect: () => null },
		usedOutputPorts: new Set(['output']),
		resolution,
		inputs: createTestInputs(definition.paramDefs, () => params),
		staticSettings,
		tiling: useTiling ? { mode: 'manual', tileSize: 256 } : undefined,
	}, gpu, () => ({
		...implementation,
		createOutputTexture: (port, outputResolution, outputGpu) => probe.createTexture(port, { wgpu: outputGpu, resolution: outputResolution }),
	}));
	const bytesPerRow = resolution.width * 8;
	const readback = device.createBuffer({ size: bytesPerRow * resolution.height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
	return {
		reset: effect.resetRenderHistory,
		dispose() { effect.dispose(); readback.destroy(); },
		async render(time: number, timeDelta: number, pointerStrokeSegments?: EffectFrameContext['pointerStrokeSegments']) {
			const frame = { time, timeDelta, pointerStrokeSegments };
			const copyOutput = (encoder: GPUCommandEncoder) => {
				encoder.copyTextureToBuffer({ texture: effect.outputs.get('output')!.texture }, { buffer: readback, bytesPerRow }, resolution);
			};
			if (useTiling) {
				let maximumTileCount = 0;
				await effect.renderTiled(frame, undefined, progress => {
					maximumTileCount = Math.max(maximumTileCount, progress?.totalTiles ?? 0);
				}, copyOutput);
				check(maximumTileCount > 1, 'ultra quality uses multiple tiles');
			} else {
				const encoder = device.createCommandEncoder();
				effect.render(frame, encoder);
				copyOutput(encoder);
				device.queue.submit([encoder.finish()]);
			}
			await readback.mapAsync(GPUMapMode.READ);
			try { return new Float16Array(readback.getMappedRange().slice(0)); }
			finally { readback.unmap(); }
		},
	};
}

export async function run() {
	const adapter = await navigator.gpu.requestAdapter();
	if (adapter == null) throw new Error('WebGPU adapter unavailable');
	const device = await adapter.requestDevice();
	const gpu = { device, defaultVertexShaderModule: device.createShaderModule({ code: vertexCode }), enable32bitDataTextures: false };
	const dispose: (() => void)[] = [];
	const gridSizes: string[] = [];
	const createTexture = device.createTexture.bind(device);
	device.createTexture = descriptor => {
		const texture = createTexture(descriptor);
		if (descriptor.usage === (GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING)) {
			gridSizes.push(texture.width + '×' + texture.height);
		}
		return texture;
	};
	device.pushErrorScope('validation');

	async function place(params: Record<string, unknown>, settings: ColorVortexSettings, expectedSize: string) {
		const offset = gridSizes.length;
		const vortex = await createColorVortex(gpu, params, settings);
		dispose.push(vortex.dispose);
		check(gridSizes.slice(offset).join(',') === expectedSize + ',' + expectedSize, 'internal grid for ' + (settings.simulationQuality ?? 'default quality'));
		return vortex;
	}

	async function measureFirstStepChange(params: Record<string, unknown>, settings: ColorVortexSettings, stepDuration: number, onlyAlpha: boolean) {
		const vortex = await place(params, settings, '128×64');
		const halfStepSeconds = stepDuration / 2;
		const halfStepMilliseconds = 1000 * halfStepSeconds;
		const initial = await vortex.render(0, 0);
		const halfway = await vortex.render(halfStepSeconds, halfStepMilliseconds);
		check(maxDifference(halfway, initial) === 0, 'waits for a full step at ' + settings.simulationRate);
		const advanced = await vortex.render(stepDuration, halfStepMilliseconds);
		return maxDifference(advanced, initial, onlyAlpha);
	}

	function makeTextureInput(data: Float16Array<ArrayBuffer>, size = resolution) {
		const texture = device.createTexture({ size, format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
		dispose.push(() => texture.destroy());
		device.queue.writeTexture({ texture }, data, { bytesPerRow: size.width * 8 }, size);
		return textureShaderInput(texture, { fitMode: 'stretch', wrapMode: 'clamp', filterMode: 'linear' });
	}

	function makeInput(neutralRedGreen: boolean) {
		const data = new Float16Array(resolution.width * resolution.height * 4);
		for (let y = 0; y < resolution.height; y++) {
			for (let x = 0; x < resolution.width; x++) {
				const u = x / resolution.width;
				const v = y / resolution.height;
				const alpha = u < 0.22 && v < 0.3 ? 0 : 0.45 + 0.4 * Math.sin(6 * u + 4 * v) ** 2;
				const red = neutralRedGreen ? 0.21404114 : 0.14 + 0.78 * Math.sin(7 * u + 3 * v) ** 2;
				const green = neutralRedGreen ? 0.21404114 : 0.06 + 0.8 * Math.cos(8 * v - 4 * u) ** 2;
				data.set([red * alpha, green * alpha, (0.08 + 0.5 * u) * alpha, alpha], (y * resolution.width + x) * 4);
			}
		}
		return makeTextureInput(data);
	}

	function makeSolidFrame(premultipliedColor: readonly [number, number, number, number]) {
		return makeTextureInput(new Float16Array(premultipliedColor), { width: 1, height: 1 });
	}

	function makePointerInput() {
		const data = new Float16Array(resolution.width * resolution.height * 4);
		for (let y = 0; y < resolution.height; y++) {
			for (let x = 0; x < resolution.width; x++) {
				const alpha = 0.25 + 0.5 * x / (resolution.width - 1);
				data.set([0.21404114 * alpha, 0.21404114 * alpha, 0.65 * alpha, alpha], (y * resolution.width + x) * 4);
			}
		}
		return makeTextureInput(data);
	}

	try {
		const injectionSeconds = 0.1;
		const injectionMilliseconds = 1000 * injectionSeconds;
		const halfInjectionRate = Math.LN2 / injectionSeconds;
		const uniformParams: Record<string, unknown> = {};
		const uniform = await place(uniformParams, {}, '512×256');
		await uniform.render(0, 0);
		check((await uniform.render(stepSeconds, stepMilliseconds)).every(channel => channel === 0), 'unconnected input stays transparent');
		uniform.reset();
		uniformParams.input = [8, -1, 0.2, 0.25];
		uniformParams.gloss = 0;
		const hdr = await uniform.render(stepSeconds, stepMilliseconds);
		check(hdr[0] > 1 && hdr[1] < 0 && hdr[3] === 0.25, 'HDR and signed color with premultiplied alpha');
		uniformParams.input = [0, 0, 0, 0];
		uniformParams.stirring = 0;
		uniformParams.injectionRate = halfInjectionRate;
		const fadedHdr = await uniform.render(stepSeconds + injectionSeconds, injectionMilliseconds);
		check(maxDifference(fadedHdr, hdr.map(channel => channel * 0.5)) < 0.008, 'transparent uniform injection preserves premultiplied signed RGB');
		await place({}, { simulationQuality: 'Low' }, '256×128');
		await place({}, { simulationQuality: 'High' }, '1024×512');
		await place({}, { simulationQuality: 'Very High' }, '2048×1024');

		const coloredInput = makeInput(false);
		const neutralInput = makeInput(true);
		const ultra = await place({ input: coloredInput, stirring: 0 }, { simulationQuality: 'Ultra', simulationRate: '30 Hz' }, '4096×2048');
		const ultraInitial = await ultra.render(0, 0);
		const ultraAdvanced = await ultra.render(2 * stepSeconds, 2 * stepMilliseconds);
		check(maxDifference(ultraAdvanced, ultraInitial, true) > 0.005, 'ultra quality advects alpha in a tiled step');

		const batchedParams = { input: coloredInput, speed: 1, stirring: 0, gloss: 0 };
		const batched = await place(batchedParams, { simulationQuality: 'Very Low' }, '128×64');
		const split = await place({ input: coloredInput, stirring: 0, gloss: 0 }, { simulationQuality: 'Very Low' }, '128×64');
		const initial = await batched.render(0, 0);
		check(maxDifference(initial, await split.render(0, 0)) === 0, 'same initial snapshot');
		batchedParams.input = neutralInput;
		const advanced = await batched.render(3 * stepSeconds, 3 * stepMilliseconds);
		let splitPixels = initial;
		for (let frame = 1; frame <= 6; frame++) splitPixels = await split.render(frame * stepSeconds / 2, stepMilliseconds / 2);
		check(maxDifference(advanced, splitPixels) === 0, 'fixed-step subdivision and input snapshot');
		check(maxDifference(advanced, initial, true) > 0.005, 'image colors advect alpha without central stirring');

		batchedParams.speed = 0;
		check(maxDifference(advanced, await batched.render(4 * stepSeconds, stepMilliseconds)) === 0, 'zero speed retains the state');
		batchedParams.gloss = 1;
		const glossy = await batched.render(4 * stepSeconds, 0);
		check(maxDifference(glossy, advanced) > 0.001 && maxDifference(glossy, advanced, true) === 0, 'gloss changes only RGB while paused');
		batched.reset();
		batchedParams.speed = 1;
		batchedParams.gloss = 0;
		const reset = await batched.render(5 * stepSeconds, stepMilliseconds);
		check(maxDifference(reset, initial) > 0.01 && maxDifference(reset, initial, true) === 0, 'history reset samples the current input');
		const neutralAdvanced = await batched.render(8 * stepSeconds, 3 * stepMilliseconds);
		check(maxDifference(neutralAdvanced, reset, true) < 0.004, 'neutral red and green generate no visible flow');
		check(maxDifference(neutralAdvanced, advanced, true) > 0.005, 'red and green drive the change in flow');
		batchedParams.input = coloredInput;
		check(maxDifference(initial, await batched.render(0, -8 * stepMilliseconds)) === 0, 'backward time restarts the simulation');
		check(maxDifference(advanced, await batched.render(3 * stepSeconds, 3 * stepMilliseconds)) === 0, 'restart reproduces the same rotation sequence');

		const rateChanges = [];
		const rates = [{ label: '30 Hz', frequency: 30 }, { label: '60 Hz', frequency: 60 }, { label: '120 Hz', frequency: 120 }] as const;
		for (const { label, frequency } of rates) {
			const settings: ColorVortexSettings = { simulationQuality: 'Very Low', simulationRate: label };
			// 最初のステップは回転角と入力が共通。alphaだけを比較し、移流量へのレートの効果を測る。
			const advection = await measureFirstStepChange({ input: coloredInput, stirring: 0, gloss: 0 }, settings, 1 / frequency, true);
			// 一様な色は最初の移流で変わらないので、中央の駆動量を色の差から独立に比較できる。
			const stirring = await measureFirstStepChange({ input: [0.21404114, 0.21404114, 0.21404114, 1], stirring: 4, gloss: 0 }, settings, 1 / frequency, false);
			rateChanges.push({ advection, stirring });
		}
		const [slow, reference, fast] = rateChanges;
		for (const change of ['advection', 'stirring'] as const) {
			check(reference[change] > 0.005 && slow[change] > reference[change] * 1.5 && fast[change] > 0.001 && fast[change] < reference[change] * 0.75,
				'longer steps have more ' + change + ': ' + [slow[change], reference[change], fast[change]].join(', '));
		}

		const fastSettings = { simulationQuality: 'Very Low', simulationRate: '120 Hz' } as const;
		const fastParams = { input: coloredInput, speed: 4, stirring: 0, gloss: 0 };
		const fastBatched = await place(fastParams, fastSettings, '128×64');
		const fastSplit = await place(fastParams, fastSettings, '128×64');
		await fastBatched.render(0, 0);
		await fastSplit.render(0, 0);
		// 4倍速・24fpsでは1回の描画に20ステップ必要になるため、レートに応じた上限とバッファ容量を確認する。
		const fastFrame = await fastBatched.render(1 / 24, 1000 / 24);
		await fastSplit.render(1 / 48, 1000 / 48);
		check(maxDifference(fastFrame, await fastSplit.render(1 / 24, 1000 / 48)) === 0, '120 Hz catches up at four times speed and 24 fps');

		const initialVideoFrame = makeSolidFrame([0, 0, 0.75, 0.75]);
		const transparentVideoFrame = makeSolidFrame([0, 0, 0, 0]);
		const redVideoFrame = makeSolidFrame([0.75, 0, 0, 0.75]);
		for (const { label } of rates) {
			const params = { input: initialVideoFrame, speed: 0, stirring: 0, gloss: 0, injectionRate: halfInjectionRate };
			const injection = await place(params, { simulationQuality: 'Very Low', simulationRate: label }, '128×64');
			const started = await injection.render(0, 0);
			params.input = transparentVideoFrame;
			const stopped = await injection.render(injectionSeconds, injectionMilliseconds);
			check(maxDifference(stopped, started) === 0, 'zero speed freezes injection at ' + label);

			params.speed = 1;
			const faded = await injection.render(2 * injectionSeconds, injectionMilliseconds);
			// 同じ半減時間を30・60・120 Hzで進め、描画内の全ステップで色とalphaが薄れることを確認する。
			check(Math.abs(faded[3] - 0.375) < 0.003 && maxDifference(faded, started.map(channel => channel * 0.5)) < 0.003,
				'transparent video halves the premultiplied history in simulation time at ' + label);

			params.input = redVideoFrame;
			params.speed = 2;
			const injected = await injection.render(2.5 * injectionSeconds, injectionMilliseconds / 2);
			// 倍速なら内容時刻の半分で同じ量を注入し、新しい借用テクスチャから色を取り込む。
			check(Math.abs(injected[3] - 0.5625) < 0.003 && injected[0] > 0.1 && injected[2] < faded[2] * 0.5,
				'advancing captures new video color and alpha at ' + label);
		}

		const pointerParams = { input: makePointerInput(), speed: 2, stirring: 0, gloss: 0, pointerStrength: 1 };
		const pointerSettings = { simulationQuality: 'Very Low' } as const;
		const pointerSplit = await place(pointerParams, pointerSettings, '128×64');
		const pointerBatched = await place({ ...pointerParams }, pointerSettings, '128×64');
		const pointerStepSeconds = stepSeconds / 2;
		const pointerStepMilliseconds = stepMilliseconds / 2;
		const rightStroke = { start: [-0.25, 0], end: [0.25, 0], startTime: 0, endTime: pointerStepSeconds / 2 } as const;
		const leftStroke = {
			start: [0.25, -0.125], end: [-0.25, -0.125],
			startTime: pointerStepSeconds, endTime: 1.5 * pointerStepSeconds,
		} as const;
		const alphaAt = (pixels: Float16Array, x: number, y: number) => pixels[(y * resolution.width + x) * 4 + 3];
		const pointerInitial = await pointerSplit.render(0, 0);
		await pointerBatched.render(0, 0);

		const pointerHalfway = await pointerSplit.render(pointerStepSeconds / 2, pointerStepMilliseconds / 2, [rightStroke]);
		check(maxDifference(pointerHalfway, pointerInitial) === 0, 'pointer movement waits for a fixed step');
		const pointerRight = await pointerSplit.render(pointerStepSeconds, pointerStepMilliseconds / 2);
		// R・Gが中立の画像で、右へ引いた帯の複数地点と半径の外のalphaを比較する。
		for (const x of [10, 16, 21]) {
			check(alphaAt(pointerInitial, x, 7) - alphaAt(pointerRight, x, 7) > 0.018, 'pulls paint right along the stroke at x=' + x);
		}
		check(Math.abs(alphaAt(pointerRight, 16, 13) - alphaAt(pointerInitial, 16, 13)) < 0.002, 'leaves alpha beyond the brush radius');
		const pointerLeft = await pointerSplit.render(2 * pointerStepSeconds, pointerStepMilliseconds, [leftStroke]);
		check(alphaAt(pointerLeft, 16, 11) - alphaAt(pointerRight, 16, 11) > 0.018, 'pulls paint left along the next stroke');
		const groupedPointer = await pointerBatched.render(2 * pointerStepSeconds, 2 * pointerStepMilliseconds, [rightStroke, leftStroke]);
		check(maxDifference(groupedPointer, pointerLeft) === 0, 'timestamped strokes are consumed once in the same fixed steps at double speed');

		const pausedStroke = { ...rightStroke, startTime: 2 * pointerStepSeconds, endTime: 2.5 * pointerStepSeconds };
		pointerParams.speed = 0;
		const stoppedPointer = await pointerSplit.render(3 * pointerStepSeconds, pointerStepMilliseconds, [pausedStroke]);
		check(maxDifference(stoppedPointer, pointerLeft) === 0, 'zero speed retains the pointer history');
		pointerParams.speed = 2;
		const resumedPointer = await pointerSplit.render(4 * pointerStepSeconds, pointerStepMilliseconds, [pausedStroke]);
		const withoutPausedStroke = await pointerBatched.render(3 * pointerStepSeconds, pointerStepMilliseconds);
		check(maxDifference(resumedPointer, withoutPausedStroke) === 0, 'does not replay pointer movement from the pause');

		pointerParams.pointerStrength = 0;
		const disabledStroke = { ...rightStroke, startTime: 4 * pointerStepSeconds, endTime: 5 * pointerStepSeconds };
		const disabledPointer = await pointerSplit.render(5 * pointerStepSeconds, pointerStepMilliseconds, [disabledStroke]);
		check(maxDifference(disabledPointer, await pointerBatched.render(4 * pointerStepSeconds, pointerStepMilliseconds)) === 0,
			'zero pointer strength disables transport by the pointer');

		const injectionStroke = { ...rightStroke, startTime: stepSeconds, endTime: 1.5 * stepSeconds };
		async function injectAlongStroke(pointerRadius: number, injectionRate: number) {
			const params = { input: transparentVideoFrame, stirring: 0, gloss: 0, injectionRate: 0, pointerStrength: 0, pointerInjectionStrength: 0.75, pointerRadius };
			const effect = await place(params, pointerSettings, '128×64');
			await effect.render(0, 0);
			params.input = redVideoFrame;
			check((await effect.render(stepSeconds, stepMilliseconds)).every(channel => channel === 0), 'pointer injection waits for movement');
			params.injectionRate = injectionRate;
			return effect.render(2 * stepSeconds, stepMilliseconds, [injectionStroke]);
		}

		const localInjection = await injectAlongStroke(0.05, 0);
		// 中央だけでなく線分の両側でも現在の半透明の赤を採り、引き寄せと全体注入が0でも注入できることを確かめる。
		for (const x of [10, 16, 21]) {
			check(alphaAt(localInjection, x, 7) > 0.45 && localInjection[(7 * resolution.width + x) * 4] > 0.25,
				'injects current color and alpha along the stroke at x=' + x);
		}
		const peripheralAlpha = alphaAt(localInjection, 16, 6);
		check(peripheralAlpha > 0.005 && peripheralAlpha < 0.15, 'pointer injection fades near the edge of the radius');
		check(alphaAt(localInjection, 16, 5) === 0, 'pointer injection leaves the history outside the radius');
		const narrowerInjection = await injectAlongStroke(0.025, 0);
		check(alphaAt(narrowerInjection, 16, 7) > 0.1 && alphaAt(narrowerInjection, 16, 6) === 0,
			'pointer injection uses the configured pointer radius');

		const globalRate = 6;
		const combinedInjection = await injectAlongStroke(0.05, globalRate);
		const globalBlend = -Math.expm1(-globalRate / 60);
		const localAlpha = alphaAt(localInjection, 16, 7);
		check(Math.abs(alphaAt(combinedInjection, 16, 5) - 0.75 * globalBlend) < 0.003, 'global injection still reaches beyond the pointer radius');
		check(Math.abs(alphaAt(combinedInjection, 16, 7) - (localAlpha + (0.75 - localAlpha) * globalBlend)) < 0.003,
			'pointer and global injection blend independently toward the same input');

		const maskValues = new Float16Array([-0.5, 0, 0.5, 1, 1.5]);
		const maskSize = { width: maskValues.length, height: 1 };
		const maskTexture = device.createTexture({ size: maskSize, format: 'r16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
		dispose.push(() => maskTexture.destroy());
		device.queue.writeTexture({ texture: maskTexture }, maskValues, { bytesPerRow: maskValues.byteLength }, maskSize);
		const injectionMask = textureShaderInput(maskTexture, { fitMode: 'stretch', wrapMode: 'clamp', filterMode: 'nearest' });
		const maskedParams = { input: transparentVideoFrame, injectionMask, stirring: 0, gloss: 0, injectionRate: 0, pointerInjectionStrength: 0 };
		const masked = await place(maskedParams, pointerSettings, '128×64');
		await masked.render(0, 0);
		maskedParams.input = redVideoFrame;
		const maskedRed = await masked.render(stepSeconds, stepMilliseconds);
		// 入力の透明度を使って、各領域での混合率と範囲外のマスク値の扱いを調べる。
		for (const [x, expectedAlpha] of [[2, 0], [8, 0], [16, 0.375], [23, 0.75], [29, 0.75]]) {
			check(Math.abs(alphaAt(maskedRed, x, 7) - expectedAlpha) < 0.002, 'mixes the input using the clamped mask at x=' + x);
		}
		const fullMaskPixel = (7 * resolution.width + 23) * 4;
		check(maskedRed[fullMaskPixel] > 0.25, 'injects the current red input at full mask');
		maskedParams.input = initialVideoFrame;
		const maskedBlue = await masked.render(2 * stepSeconds, stepMilliseconds);
		check(maskedBlue[fullMaskPixel] === 0 && maskedBlue[fullMaskPixel + 2] > 0.25, 'fully replaces the old color at full mask');
		maskedParams.input = transparentVideoFrame;
		check(alphaAt(await masked.render(3 * stepSeconds, stepMilliseconds), 23, 7) === 0, 'fully replaces the old alpha at full mask');

		masked.reset();
		await masked.render(0, 0);
		maskedParams.input = redVideoFrame;
		maskedParams.injectionRate = globalRate;
		maskedParams.pointerInjectionStrength = 0.75;
		const allInjection = await masked.render(stepSeconds, stepMilliseconds, [rightStroke]);
		check(Math.abs(alphaAt(allInjection, 8, 5) - 0.75 * globalBlend) < 0.003, 'zero mask leaves global injection active');
		const alphaBeforeMask = alphaAt(combinedInjection, 16, 7);
		check(Math.abs(alphaAt(allInjection, 16, 7) - (alphaBeforeMask + (0.75 - alphaBeforeMask) * 0.5)) < 0.003,
			'mask blends over the remaining history after global and pointer injection');

		const uniformMaskParams = { input: [0, 0, 0, 0], injectionMask: 0, speed: 0, stirring: 0, gloss: 0 };
		const uniformMask = await place(uniformMaskParams, pointerSettings, '128×64');
		await uniformMask.render(0, 0);
		uniformMaskParams.input = [0, 1, 0, 0.5];
		uniformMaskParams.injectionMask = 1;
		check((await uniformMask.render(stepSeconds, stepMilliseconds)).every(channel => channel === 0), 'mask injection pauses at zero speed');
		uniformMaskParams.speed = 1;
		const appliedUniformMask = await uniformMask.render(2 * stepSeconds, stepMilliseconds);
		check(appliedUniformMask[1] > 0.2 && appliedUniformMask[3] === 0.5, 'a constant mask value applies to the whole input');

		const boundaryParams = { input: pointerParams.input, stirring: 0, gloss: 0, pointerStrength: 1 };
		const repeatFlow = await place(boundaryParams, pointerSettings, '128×64');
		const closedFlow = await place(boundaryParams, { ...pointerSettings, boundaryMode: 'Closed' }, '128×64');

		async function moveAtBoundary(flow: Awaited<ReturnType<typeof place>>, start: readonly [number, number], end: readonly [number, number]) {
			flow.reset();
			const initial = await flow.render(0, 0);
			const moved = await flow.render(stepSeconds, stepMilliseconds, [{ start, end, startTime: 0, endTime: stepSeconds / 2 }]);
			return { initial, moved };
		}

		// 左端から右へ引くと、周期境界では右端の濃いalphaが左へ回り込む。閉じた壁では左側の色を保つ。
		const repeatWrap = await moveAtBoundary(repeatFlow, [-0.49, 0], [-0.30, 0]);
		const closedWrap = await moveAtBoundary(closedFlow, [-0.49, 0], [-0.30, 0]);
		check(alphaAt(repeatWrap.moved, 0, 7) > 0.65, 'default boundary wraps color from the opposite side');
		check(alphaAt(closedWrap.moved, 0, 7) < 0.30, 'closed boundary blocks wraparound');

		// 左端に向かう引き寄せでは参照先が領域内にある場合も、壁に垂直な変位を抑える必要がある。
		const repeatNormal = await moveAtBoundary(repeatFlow, [-0.30, 0], [-0.49, 0]);
		const closedNormal = await moveAtBoundary(closedFlow, [-0.30, 0], [-0.49, 0]);
		check(alphaAt(repeatNormal.moved, 0, 7) - alphaAt(repeatNormal.initial, 0, 7) > 0.018,
			'default boundary permits normal motion at the edge');
		check(Math.abs(alphaAt(closedNormal.moved, 0, 7) - alphaAt(closedNormal.initial, 0, 7)) < 0.012,
			'closed boundary also limits normal motion whose source is inside the canvas');

		const alongWall = await moveAtBoundary(closedFlow, [-0.25, 0.24], [0.25, 0.24]);
		check(alphaAt(alongWall.initial, 16, 0) - alphaAt(alongWall.moved, 16, 0) > 0.018, 'closed boundary preserves flow along the wall');

		const error = await device.popErrorScope();
		if (error != null) throw new Error(error.message);
	} finally {
		for (const release of dispose.reverse()) release();
		device.destroy();
	}
}
