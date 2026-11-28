import vertexCode from '@gs/shared/gpu/vertex.wgsl?raw';
import { createEffectInstance } from '@gs/subsystems_effect_renderer/create-effect-instance.ts';
import type { EffectFrameContext, EffectGpuContext } from '@gs/subsystems_effect_renderer/effect-instance.ts';
import definition from '../../src/fx/interactiveRipplesSimulation/_def_.ts';
import implementation from '../../src/fx/interactiveRipplesSimulation/_impl_.ts';
import { nativeEffectProbe } from './native-effect-probe.ts';

const tick = 1 / 120;
type SimulationQuality = typeof definition.staticSettingDefs.simulationQuality.dataType.options[number];

function check(condition: boolean, message: string) {
	if (!condition) throw new Error(message);
}

async function createInteractiveRipplesSimulation(gpu: EffectGpuContext, width: number, height: number, simulationQuality: SimulationQuality | null = null) {
	const probe = nativeEffectProbe(definition, implementation);
	const resolution = { width, height };
	const enableClickDrop = { kind: 'value' as const, value: Boolean(definition.paramDefs.enableClickDrop.defaultValue) };
	const clickDropIntensity = { kind: 'value' as const, value: Number(definition.paramDefs.clickDropIntensity.defaultValue) };
	const enablePointerTrail = { kind: 'value' as const, value: Boolean(definition.paramDefs.enablePointerTrail.defaultValue) };
	const pointerTrailIntensity = { kind: 'value' as const, value: Number(definition.paramDefs.pointerTrailIntensity.defaultValue) };
	const enableRandomDrops = { kind: 'value' as const, value: Boolean(definition.paramDefs.enableRandomDrops.defaultValue) };
	const randomDropIntensity = { kind: 'value' as const, value: Number(definition.paramDefs.randomDropIntensity.defaultValue) };
	const randomDropIntensityVariation = { kind: 'value' as const, value: Number(definition.paramDefs.randomDropIntensityVariation.defaultValue) };
	const randomDropRate = { kind: 'value' as const, value: Number(definition.paramDefs.randomDropRate.defaultValue) };
	const effect = await createEffectInstance({
		effectSource: { type: 'nativeEffect', id: 'interactiveRipplesSimulation' },
		definitions: { getNativeEffect: () => definition, getNodesEffect: () => null, getCustomShaderEffect: () => null },
		usedOutputPorts: new Set(['output']), resolution,
		inputs: { enableClickDrop, clickDropIntensity, enablePointerTrail, pointerTrailIntensity, enableRandomDrops, randomDropIntensity, randomDropIntensityVariation, randomDropRate },
		staticSettings: simulationQuality == null ? {} : { simulationQuality },
	}, gpu, () => ({ ...implementation, createOutputTexture: port => probe.createTexture(port, { wgpu: gpu, resolution }) }));
	return {
		reset: effect.resetRenderHistory,
		dispose: effect.dispose,
		setInputResponses(clickDrop: boolean, pointerTrail: boolean) {
			enableClickDrop.value = clickDrop;
			enablePointerTrail.value = pointerTrail;
		},
		setInputIntensities(clickDrop: number, pointerTrail: number) {
			clickDropIntensity.value = clickDrop;
			pointerTrailIntensity.value = pointerTrail;
		},
		setRandomDrops(enabled: boolean, intensity: number, rate: number, variation = 0) {
			enableRandomDrops.value = enabled;
			randomDropIntensity.value = intensity;
			randomDropIntensityVariation.value = variation;
			randomDropRate.value = rate;
		},
		async render(time: number, timeDelta: number, pointerStrokeSegments: EffectFrameContext['pointerStrokeSegments'] = [], pointerClicks: EffectFrameContext['pointerClicks'] = []) {
			const { device, enable32bitDataTextures } = gpu;
			const encoder = device.createCommandEncoder();
			effect.render({ time, timeDelta, pointerStrokeSegments, pointerClicks }, encoder);
			const bytesPerComponent = enable32bitDataTextures ? 4 : 2;
			const stride = Math.ceil(width * 2 * bytesPerComponent / 256) * 256;
			const buffer = device.createBuffer({ size: stride * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
			try {
				encoder.copyTextureToBuffer({ texture: effect.outputs.get('output')!.texture }, { buffer, bytesPerRow: stride }, [width, height]);
				device.queue.submit([encoder.finish()]);
				await buffer.mapAsync(GPUMapMode.READ);
				const mapped = buffer.getMappedRange().slice(0);
				return enable32bitDataTextures ? new Float32Array(mapped) : new Float16Array(mapped);
			} finally { buffer.destroy(); }
		},
	};
}

async function checkClickDrops(gpu: EffectGpuContext) {
	const ripple = await createInteractiveRipplesSimulation(gpu, 128, 128);
	const singleSnapshot = await createInteractiveRipplesSimulation(gpu, 128, 128);
	const position = [0.5 / 128, 0.5 / 128] as const;
	const click = { position, time: tick / 2 };
	const sample = (pixels: Float16Array | Float32Array, x: number, y: number, channel: number) => pixels[(y * 128 + x) * 2 + channel];
	try {
		await ripple.render(3 * tick, 3 * tick * 1000);
		await singleSnapshot.render(3 * tick, 3 * tick * 1000);
		const first = await ripple.render(4 * tick, tick * 1000, [], [click]);
		await singleSnapshot.render(4 * tick, tick * 1000, [], [click]);
		const right = sample(first, 67, 63, 0);
		const up = sample(first, 64, 60, 1);
		check(right > 0.001 && Math.abs(up - right) < 0.0001 && sample(first, 61, 63, 0) < -0.001, 'a late click starts a circular ripple without movement');
		check(sample(first, 77, 63, 0) === 0, 'the initial ripple is local to the click');

		const later = await ripple.render(28 * tick, 24 * tick * 1000, [], [{ ...click }]);
		const expected = await singleSnapshot.render(28 * tick, 24 * tick * 1000);
		check(later.every((value, index) => value === expected[index]), 'the same click history does not inject the click again');
		check(Math.abs(sample(later, 77, 63, 0)) > 0.0001, 'the ripple spreads past the brush radius');

		ripple.setInputResponses(false, false);
		const afterTurningOff = await ripple.render(29 * tick, tick * 1000, [], [click]);
		const stillPropagating = await singleSnapshot.render(29 * tick, tick * 1000);
		check(afterTurningOff.every((value, index) => value === stillPropagating[index]), 'switching both inputs off keeps already emitted waves');
	} finally { ripple.dispose(); singleSnapshot.dispose(); }
}

async function checkIndependentInputResponses(gpu: EffectGpuContext) {
	const ripple = await createInteractiveRipplesSimulation(gpu, 128, 72);
	const click = { position: [0, 0.125], time: tick } as const;
	const stroke = { start: [-0.42, -0.125], end: [0.42, -0.125], startTime: 0, endTime: tick } as const;
	try {
		for (const [clicks, movement] of [[true, true], [true, false], [false, true], [false, false]] as const) {
			ripple.reset();
			await ripple.render(0, 0);
			ripple.setInputResponses(clicks, movement);
			const field = await ripple.render(tick, tick * 1000, [stroke], [click]);
			const clickDisplacement = Math.abs(field[(17 * 128 + 64) * 2 + 1]);
			const movementDisplacement = Math.abs(field[(48 * 128 + 64) * 2 + 1]);
			check(clicks ? clickDisplacement > 0.001 : clickDisplacement === 0, `click response=${clicks}: ${clickDisplacement}`);
			check(movement ? movementDisplacement > 0.001 : movementDisplacement === 0, `movement response=${movement}: ${movementDisplacement}`);
		}
		ripple.setInputResponses(true, true);
		check((await ripple.render(2 * tick, tick * 1000, [], [click])).every(value => value === 0), 'clicks while off are not replayed');
		const newClick = { ...click, time: 3 * tick };
		check((await ripple.render(3 * tick, tick * 1000, [], [newClick, click])).some(value => Math.abs(value) > 0.001), 'new clicks work after re-enabling');
		ripple.reset();
		await ripple.render(3 * tick, 0, [], [newClick, click]);
		check((await ripple.render(4 * tick, tick * 1000, [], [newClick, click])).every(value => value === 0), 'a reset does not replay old click history');
	} finally { ripple.dispose(); }
}

async function checkIndependentInputIntensities(gpu: EffectGpuContext) {
	const reference = await createInteractiveRipplesSimulation(gpu, 128, 72);
	const adjusted = await createInteractiveRipplesSimulation(gpu, 128, 72);
	const click = { position: [0, 0.125], time: tick } as const;
	const stroke = { start: [-0.42, -0.125], end: [0.42, -0.125], startTime: 0, endTime: tick } as const;
	const clickSample = (17 * 128 + 64) * 2 + 1;
	const movementSample = (48 * 128 + 64) * 2 + 1;
	try {
		const atDefault = await reference.render(tick, tick * 1000, [stroke], [click]);
		adjusted.setInputIntensities(2, 0.5);
		const atAdjusted = await adjusted.render(tick, tick * 1000, [stroke], [click]);
		check(Math.abs(atDefault[clickSample]) > 0.001 && Math.abs(atAdjusted[clickSample] - 2 * atDefault[clickSample]) < 0.0001, 'click intensity scales click displacement');
		check(Math.abs(atDefault[movementSample]) > 0.001 && Math.abs(atAdjusted[movementSample] - 0.5 * atDefault[movementSample]) < 0.0001, 'movement intensity scales stroke displacement');

		// 同じ波を発生させた2つの配置の片方だけを変更し、履歴の波と新しい入力を区別する。
		reference.reset();
		await reference.render(0, 0);
		reference.setInputIntensities(2, 0.5);
		await reference.render(tick, tick * 1000, [stroke], [click]);
		adjusted.setInputIntensities(0, 0);
		const nextClick = { ...click, time: 2 * tick };
		const nextStroke = { ...stroke, startTime: tick, endTime: 2 * tick };
		const atZero = await adjusted.render(2 * tick, tick * 1000, [nextStroke], [nextClick, click]);
		const previousWaves = await reference.render(2 * tick, tick * 1000);
		check(atZero.every((value, index) => value === previousWaves[index]), 'zero intensities stop new waves while previous waves propagate');
		adjusted.setInputIntensities(1, 1);
		const restored = await adjusted.render(3 * tick, tick * 1000, [], [nextClick, click]);
		const propagated = await reference.render(3 * tick, tick * 1000);
		check(restored.every((value, index) => value === propagated[index]), 'restoring intensities does not replay input received at zero');
	} finally { reference.dispose(); adjusted.dispose(); }
}

function checkRandomDropIntensityMultiplier(reference: Float16Array | Float32Array, varied: Float16Array | Float32Array, variation: number) {
	const peakIndex = reference.reduce((peak, value, index) => Math.abs(value) > Math.abs(reference[peak]) ? index : peak, 0);
	const multiplier = varied[peakIndex] / reference[peakIndex];
	check(multiplier >= 1 - variation - 0.001 && multiplier <= 1 + variation + 0.001, 'automatic ripple strength stays within the requested variation');
	check(varied.every((value, index) => Math.abs(value - reference[index] * multiplier) < 0.0001), 'intensity variation scales the ripple at the same position');
	return multiplier;
}

async function checkRandomDrops(gpu: EffectGpuContext) {
	const ripple = await createInteractiveRipplesSimulation(gpu, 128, 72);
	const splitFrames = await createInteractiveRipplesSimulation(gpu, 128, 72);
	const interval = 24 * tick;
	const rate = 5;
	try {
		for (let frame = 1; frame <= 5; frame++) {
			const disabled = await ripple.render(frame * interval, interval * 1000);
			check(disabled.every(value => value === 0), 'random ripples are off by default');
		}
		ripple.reset();
		await ripple.render(0, 0);
		ripple.setRandomDrops(true, 1, rate);
		const first = await ripple.render(interval, interval * 1000);
		check(first.some(value => Math.abs(value) > 0.001), 'random ripples emit without pointer input at the requested interval');

		splitFrames.setRandomDrops(true, 1, rate);
		const beforeFirst = await splitFrames.render(interval - tick, (interval - tick) * 1000);
		check(beforeFirst.every(value => value === 0), 'random ripples wait for a complete interval');
		const paused = await splitFrames.render(interval - tick, 0);
		check(paused.every(value => value === 0), 'pausing does not advance emission');
		const afterSplit = await splitFrames.render(interval, tick * 1000);
		check(afterSplit.every((value, index) => value === first[index]), 'same seeded ripple at the same time across frame boundaries');

		splitFrames.reset();
		await splitFrames.render(0, 0);
		splitFrames.setRandomDrops(true, 0, rate);
		const muted = await splitFrames.render(interval, interval * 1000);
		check(muted.every(value => value === 0), 'zero random intensity keeps the first ripple silent');
		splitFrames.setRandomDrops(true, 1, rate);
		const second = await splitFrames.render(2 * interval, interval * 1000);
		check(second.some(value => Math.abs(value) > 0.001) && second.some((value, index) => value !== first[index]), 'successive ripples use different seeded positions');

		ripple.reset();
		await ripple.render(0, 0);
		ripple.setRandomDrops(true, 2, 0);
		const zeroRate = await ripple.render(interval, interval * 1000);
		check(zeroRate.every(value => value === 0), 'zero rate stops emission');
		ripple.setRandomDrops(true, 2, rate);
		const restarted = await ripple.render(2 * interval, interval * 1000);
		check(restarted.every((value, index) => Math.abs(value - 2 * first[index]) < 0.0001), 'reset repeats the first position and applies the current random intensity');

		const variation = 0.3;
		ripple.reset();
		ripple.setRandomDrops(true, 1, rate, variation);
		await ripple.render(0, 0);
		const variedFirst = await ripple.render(interval, interval * 1000);
		const firstMultiplier = checkRandomDropIntensityMultiplier(first, variedFirst, variation);

		ripple.reset();
		await ripple.render(0, 0);
		await ripple.render(interval - tick, (interval - tick) * 1000);
		const replayedFirst = await ripple.render(interval, tick * 1000);
		check(replayedFirst.every((value, index) => value === variedFirst[index]), 'varied ripple strength repeats after a reset across different frame boundaries');

		splitFrames.reset();
		splitFrames.setRandomDrops(true, 0, rate, variation);
		await splitFrames.render(0, 0);
		await splitFrames.render(interval, interval * 1000);
		splitFrames.setRandomDrops(true, 1, rate, variation);
		const variedSecond = await splitFrames.render(2 * interval, interval * 1000);
		const secondMultiplier = checkRandomDropIntensityMultiplier(second, variedSecond, variation);
		check(Math.abs(firstMultiplier - secondMultiplier) > 0.001, 'successive automatic ripples use different strength multipliers');
	} finally { ripple.dispose(); splitFrames.dispose(); }
}

async function checkRandomDropRateLimit(gpu: EffectGpuContext) {
	const ripple = await createInteractiveRipplesSimulation(gpu, 128, 72, 'Low');
	const stepSeconds = 1 / 60;
	try {
		for (const rate of [30, 60]) {
			ripple.reset();
			ripple.setRandomDrops(true, 1, rate);
			await ripple.render(0, 0);
			const beforeFirst = await ripple.render(stepSeconds, stepSeconds * 1000);
			check(beforeFirst.every(value => value === 0), `Random Drop Rate ${rate} waits one more step at Low quality`);
			const first = await ripple.render(2 * stepSeconds, stepSeconds * 1000);
			check(first.some(value => Math.abs(value) > 0.001), `Random Drop Rate ${rate} emits after 1/30 second at Low quality`);
		}
	} finally { ripple.dispose(); }
}

async function checkSimulationQualities(gpu: EffectGpuContext) {
	const { device } = gpu;
	const createTexture = device.createTexture.bind(device);
	const textures: GPUTexture[] = [];
	device.createTexture = descriptor => {
		const texture = createTexture(descriptor);
		textures.push(texture);
		return texture;
	};
	try {
		for (const [quality, longSideCells, stepsPerSecond] of [['Low', 64, 60], [null, 128, 120], ['High', 256, 240]] as const) {
			const label = quality ?? 'default';
			textures.length = 0;
			const ripple = await createInteractiveRipplesSimulation(gpu, 192, 108, quality);
			try {
				check(textures.some(texture => texture.width === longSideCells && texture.height === longSideCells * 9 / 16), `${label}: aspect-ratio grid`);
				const stepSeconds = 1 / stepsPerSecond;
				const stroke = [{ start: [-0.42, 0], end: [0.42, 0], startTime: 0, endTime: stepSeconds / 4 }] as const;
				const beforeStep = await ripple.render(stepSeconds * 0.75, stepSeconds * 750, stroke);
				check(beforeStep.every(value => value === 0), `${label}: waits for a whole step`);
				const firstStep = await ripple.render(stepSeconds, stepSeconds * 250);
				check(firstStep.some(value => Math.abs(value) > 0.001), `${label}: starts at ${stepsPerSecond} steps per second`);
				const afterLongFrame = await ripple.render(1 + stepSeconds, 1000);
				check(afterLongFrame.every(Number.isFinite) && afterLongFrame.some((value, index) => value !== firstStep[index]), `${label}: can catch up after a long frame`);
			} finally { ripple.dispose(); }
		}
	} finally { device.createTexture = createTexture; }
}

export async function run() {
	const adapter = await navigator.gpu.requestAdapter();
	if (adapter == null) throw new Error('WebGPU adapter unavailable');
	const supports32 = adapter.features.has('float32-filterable');
	const device = await adapter.requestDevice({ requiredFeatures: supports32 ? ['float32-filterable'] : [] });
	device.pushErrorScope('validation');
	const gpu = { device, defaultVertexShaderModule: device.createShaderModule({ code: vertexCode }), enable32bitDataTextures: false };
	const ripple = await createInteractiveRipplesSimulation(gpu, 128, 72);
	const fastStroke = [{ start: [-0.42, 0], end: [0.42, 0], startTime: 0, endTime: tick }] as const;
	try {
		check((await ripple.render(0, 0)).every(value => value === 0), 'flat before moving');
		const first = await ripple.render(tick, tick * 1000, fastStroke);
		for (const x of [24, 48, 64, 80, 104]) {
			const up = first[(32 * 128 + x) * 2 + 1];
			const down = first[(39 * 128 + x) * 2 + 1];
			check(up > 0.001 && down < -0.001, `continuous signed displacement at ${x}: ${up}, ${down}`);
		}
		const advancing = await ripple.render(2 * tick, tick * 1000);
		check(advancing.some((value, index) => value !== first[index]), 'waves advance with a still pointer');
		const paused = await ripple.render(2 * tick, 0, fastStroke);
		check(paused.every((value, index) => value === advancing[index]), 'pausing holds the displacement');
		ripple.reset();
		check((await ripple.render(0, 0)).every(value => value === 0), 'restart clears the field');
		const entering = await ripple.render(tick, tick * 1000, [{ ...fastStroke[0], start: [-0.6, 0] }]);
		check(entering.every(value => value === 0), 'entering from outside does not create a wave');

		const singleFrameRipple = await createInteractiveRipplesSimulation(gpu, 128, 72);
		const splitFrameRipple = await createInteractiveRipplesSimulation(gpu, 128, 72);
		try {
			const turn = { start: fastStroke[0].end, end: [0.42, 0.2] as const, startTime: tick, endTime: 3 * tick };
			const at30Fps = await singleFrameRipple.render(4 * tick, 4 * tick * 1000, [...fastStroke, turn]);
			await splitFrameRipple.render(2 * tick, 2 * tick * 1000, fastStroke);
			const at60Fps = await splitFrameRipple.render(4 * tick, 2 * tick * 1000, [turn]);
			check(at30Fps.every((value, index) => value === at60Fps[index]), 'same input history at 30 FPS and 60 FPS');
		} finally { singleFrameRipple.dispose(); splitFrameRipple.dispose(); }

		if (supports32) {
			const portrait = await createInteractiveRipplesSimulation({ ...gpu, enable32bitDataTextures: true }, 72, 128);
			try {
				const pixels = await portrait.render(tick, tick * 1000, [{ ...fastStroke[0], start: [0, -0.42], end: [0, 0.42] }]);
				check(pixels[(64 * 96 + 32) * 2] < -0.001, 'portrait horizontal displacement with 32-bit data');
			} finally { portrait.dispose(); }
		}
		await checkClickDrops(gpu);
		await checkIndependentInputResponses(gpu);
		await checkIndependentInputIntensities(gpu);
		await checkRandomDrops(gpu);
		await checkRandomDropRateLimit(gpu);
		await checkSimulationQualities(gpu);
		const validationError = await device.popErrorScope();
		if (validationError != null) throw new Error(validationError.message);
	} finally { ripple.dispose(); device.destroy(); }
}
