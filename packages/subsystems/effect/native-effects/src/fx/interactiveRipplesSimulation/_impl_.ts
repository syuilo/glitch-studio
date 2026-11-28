import { createShaderBuffer } from '@gs/shared/gpu/shader-buffer.ts';
import { getSpatialHalfExtent } from '@gs/shared/spatial-coordinate.ts';
import { randomAt } from '@gs/shared/utility/random-at.ts';
import type { EffectPointerClick, EffectPointerStrokeSegment, NativeEffectImplementation } from '@gs/subsystems_effect_renderer/effect-instance.ts';
import displacementCode, { uniforms as displacementUniforms } from './displacement.wgsl?shader';
import waveCode, { structs, uniforms as waveUniforms } from './wave.wgsl?shader';
import { MAX_RANDOM_DROP_RATE } from './_def_.ts';
import type definition from './_def_.ts';

type SimulationQuality = typeof definition.staticSettingDefs.simulationQuality.dataType.options[number];

const simulationQualityPresets: Record<SimulationQuality, { longSideCells: number; stepsPerSecond: number }> = {
	Low: { longSideCells: 64, stepsPerSecond: 60 },
	Standard: { longSideCells: 128, stepsPerSecond: 120 },
	High: { longSideCells: 256, stepsPerSecond: 240 },
};
const MAX_CATCH_UP_SECONDS = 0.2;
const MAX_STROKE_SEGMENTS = 128;
const MAX_PENDING_CLICKS = 16;
const WAVE_SPEED = 0.33;
const MAX_POINTER_SPEED = 2;
const POINTER_VELOCITY_IMPULSE_SCALE = 1.5;
const POINT_VELOCITY_IMPULSE = 3;
const SETTLED_DAMPING = -Math.log(1e-6);

// 位置と強さに別のseedを割り当て、強さのばらつきを変えても同じ発生順で位置を再現できるようにする。
const randomDropSeeds = { positionX: 0x243f6a88, positionY: 0x85a308d3, intensity: 0x13198a2e };

const implementation: NativeEffectImplementation<typeof definition.paramDefs, never, typeof definition.staticSettingDefs> = {
	async init({ device, resolution, inputs, outputTextures, defaultVertexShaderModule, resources }) {
		const output = outputTextures.get('output')!;
		const { longSideCells, stepsPerSecond } = simulationQualityPresets[resources.simulationQuality];
		const stepSeconds = 1 / stepsPerSecond;
		const maxStepsPerFrame = Math.round(MAX_CATCH_UP_SECONDS * stepsPerSecond);
		const basePointForce = POINT_VELOCITY_IMPULSE * stepSeconds;
		// 勾配はStandardのセル間隔を基準に換算し、同じ水面の傾きが同じ変位になるようにする。
		const gradientScale = 1 / (2 * simulationQualityPresets.Standard.longSideCells);
		const halfExtent = getSpatialHalfExtent(resolution);
		const spatialExtent = halfExtent.map(half => 2 * half);
		const gridSize = spatialExtent.map(extent => Math.max(1, Math.round(extent * longSideCells)));
		const cellsPerUnit = gridSize.map((cells, axis) => cells === 1 ? 0 : cells / spatialExtent[axis]);
		const waveWeights = cellsPerUnit.map(density => (WAVE_SPEED * stepSeconds * density) ** 2);
		const [width, height] = gridSize;
		const stepValues = createShaderBuffer(waveUniforms.step);
		const stepSize = stepValues.arrayBuffer.byteLength;
		const alignment = device.limits.minUniformBufferOffsetAlignment;
		const stepStride = Math.ceil(stepSize / alignment) * alignment;
		const waveLayout = device.createBindGroupLayout({ entries: [
			{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: stepSize } },
			{ binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
			{ binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
			{ binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
		] });
		const displacementModule = device.createShaderModule({ code: displacementCode });
		const vertex = { module: defaultVertexShaderModule };
		const targets = [{ format: output.format }];
		const [propagate, gradient, displacement] = await Promise.all([
			device.createComputePipelineAsync({ layout: device.createPipelineLayout({ bindGroupLayouts: [waveLayout] }), compute: {
				module: device.createShaderModule({ code: waveCode }), entryPoint: 'propagate',
			} }),
			device.createRenderPipelineAsync({ layout: 'auto', vertex, fragment: {
				module: displacementModule, entryPoint: 'gradient', targets, constants: {
					GRID_WIDTH: width, GRID_HEIGHT: height, GRADIENT_X: cellsPerUnit[0] * gradientScale, GRADIENT_Y: cellsPerUnit[1] * gradientScale,
				},
			} }),
			device.createRenderPipelineAsync({ layout: 'auto', vertex, fragment: { module: displacementModule, entryPoint: 'displacement', targets } }),
		]);

		const forcingValues = createShaderBuffer(structs.WaveForcing);
		const forcingBytes = new Uint8Array(forcingValues.arrayBuffer);
		const outputValues = createShaderBuffer(displacementUniforms.outputParams);
		const encodedSteps = new Uint8Array(stepStride * maxStepsPerFrame);
		// Random Drop Rateの上限はどの品質のステップ数よりも低いため、1ステップにつき追加の点波源は最大1件。
		const maxForcingsPerFrame = MAX_STROKE_SEGMENTS + MAX_PENDING_CLICKS + maxStepsPerFrame;
		const encodedForcings = new Uint8Array(forcingBytes.byteLength * maxForcingsPerFrame);
		const stepBuffer = device.createBuffer({ size: encodedSteps.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		const forcingBuffer = device.createBuffer({ size: encodedForcings.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
		const outputBuffer = device.createBuffer({ size: outputValues.arrayBuffer.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		const heights = [0, 1].map(() => device.createBuffer({ size: width * height * Float32Array.BYTES_PER_ELEMENT, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }));
		const slopes = device.createTexture({ size: { width, height }, format: output.format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
		const slopesView = slopes.createView();
		const waveGroups = heights.map((buffer, index) => device.createBindGroup({ layout: waveLayout, entries: [
			{ binding: 0, resource: { buffer: stepBuffer, size: stepSize } },
			{ binding: 1, resource: { buffer } },
			{ binding: 2, resource: { buffer: heights[1 - index] } },
			{ binding: 3, resource: { buffer: forcingBuffer } },
		] }));
		const gradientGroups = heights.map(buffer => device.createBindGroup({ layout: gradient.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer } }] }));
		const outputGroup = device.createBindGroup({ layout: displacement.getBindGroupLayout(0), entries: [
			{ binding: 1, resource: slopesView },
			{ binding: 2, resource: device.createSampler({ minFilter: 'linear', magFilter: 'linear' }) },
			{ binding: 3, resource: { buffer: outputBuffer } },
		] });
		const gradientPass = { colorAttachments: [{ view: slopesView, loadOp: 'clear', storeOp: 'store' }] } satisfies GPURenderPassDescriptor;
		const outputPass = { colorAttachments: [{ view: output.createView(), loadOp: 'clear', storeOp: 'store' }] } satisfies GPURenderPassDescriptor;
		const isInside = ([x, y]: readonly [number, number]) => Math.abs(x) <= halfExtent[0] && Math.abs(y) <= halfExtent[1];
		let pendingSegments: EffectPointerStrokeSegment[] = [];
		const pendingClicks: EffectPointerClick[] = [];
		let clickHistoryStartTime: number | null = null;
		let lastObservedClick: { time: number; countAtTime: number } | null = null;
		let randomDropProgress = 0;
		let nextRandomDropIndex = 0;
		let elapsedRemainder = 0;
		let currentHeight = 0;
		let hasWaves = false;
		let idleDamping = 0;
		let lastIntensity = 0;
		let resetPending = false;

		function observeClickSnapshot(clicks: readonly EffectPointerClick[], earliestClickTime: number, acceptNewClicks: boolean) {
			const mostRecentClick = clicks[0];
			if (mostRecentClick == null || mostRecentClick.time < earliestClickTime) return;
			if (acceptNewClicks) {
				const cutoffTime = lastObservedClick?.time ?? earliestClickTime;
				let alreadyObservedCount = lastObservedClick?.countAtTime ?? 0;
				// 履歴は毎フレーム届くため、一度受け取った押下は再投入しない。同じ時刻の押下も古いものから数える。
				for (let index = clicks.length - 1; index >= 0; index--) {
					const click = clicks[index];
					if (click.time < cutoffTime) continue;
					if (click.time === cutoffTime && alreadyObservedCount > 0) { alreadyObservedCount--; continue; }
					if (isInside(click.position)) pendingClicks.push(click);
				}
				if (pendingClicks.length > MAX_PENDING_CLICKS) pendingClicks.splice(0, pendingClicks.length - MAX_PENDING_CLICKS);
			}
			// 波を発生させなかった押下も記録し、反応を再開したときに波源として遡らない。
			lastObservedClick = { time: mostRecentClick.time, countAtTime: clicks.filter(click => click.time === mostRecentClick.time).length };
		}

		function clearWaves(encoder: GPUCommandEncoder) {
			for (const buffer of heights) encoder.clearBuffer(buffer);
			encoder.beginRenderPass(outputPass).end();
			currentHeight = 0;
			hasWaves = false;
			idleDamping = 0;
			lastIntensity = 0;
			resetPending = false;
		}

		return {
			render({ commandEncoder, time, timeDelta, pointerClicks, pointerStrokeSegments }) {
				if (resetPending) clearWaves(commandEncoder);
				const elapsed = Number.isFinite(timeDelta) ? Math.max(0, timeDelta) / 1000 : 0;
				const accumulated = Math.min(elapsedRemainder + elapsed, maxStepsPerFrame * stepSeconds);
				const stepCount = Math.floor((accumulated + 1e-9) / stepSeconds);
				elapsedRemainder = Math.max(0, accumulated - stepCount * stepSeconds);
				// 描画中に押下が遅れて届いても、現在の描画履歴の開始以降なら次のステップで使う。
				clickHistoryStartTime ??= time - elapsed - 1e-9;
				// 入力ごとの倍率は波源に適用し、既に合成した水面には全体のIntensityだけを適用する。
				const clickDropForce = basePointForce * Math.max(0, inputs.clickDropIntensity.value);
				const pointerTrailIntensity = Math.max(0, inputs.pointerTrailIntensity.value);
				const clickDropEnabled = inputs.enableClickDrop.value && clickDropForce > 0;
				const pointerTrailEnabled = inputs.enablePointerTrail.value && pointerTrailIntensity > 0;
				if (!clickDropEnabled) pendingClicks.length = 0;
				if (pointerClicks != null) observeClickSnapshot(pointerClicks, clickHistoryStartTime, clickDropEnabled && elapsed > 0);
				if (!pointerTrailEnabled) pendingSegments.length = 0;
				else if (elapsed > 0 && pointerStrokeSegments != null) {
					pendingSegments = [...pendingSegments, ...pointerStrokeSegments.filter(segment => isInside(segment.start) && isInside(segment.end))].slice(-MAX_STROKE_SEGMENTS);
				}
				const randomDropsEnabled = inputs.enableRandomDrops.value;
				const randomDropRate = inputs.randomDropRate.value;
				const randomDropsPerStep = randomDropsEnabled && randomDropRate > 0 ? Math.min(MAX_RANDOM_DROP_RATE, randomDropRate) * stepSeconds : 0;
				const randomDropForce = basePointForce * Math.max(0, inputs.randomDropIntensity.value);
				const randomDropIntensityVariation = Math.min(1, Math.max(0, inputs.randomDropIntensityVariation.value));
				if (!randomDropsEnabled) randomDropProgress = 0;
				const radius = Math.max(0, inputs.radius.value);
				const damping = Math.max(0, inputs.decay.value) * 0.24 * stepSeconds;
				const velocityRetention = Math.exp(-damping);
				let consumedSegments = 0;
				let consumedClicks = 0;
				let writtenForcings = 0;
				let writtenSteps = 0;
				for (let index = 0; index < stepCount; index++) {
					const stepTime = time - elapsedRemainder - (stepCount - 1 - index) * stepSeconds;
					const forcingOffset = writtenForcings;
					// 線分の終点が届いたステップで全区間に力を加える。描画が遅れても線分を点に間引かない。
					while (consumedSegments < pendingSegments.length && pendingSegments[consumedSegments].endTime <= stepTime + 1e-9) {
						const { start, end, startTime, endTime } = pendingSegments[consumedSegments++];
						const distance = Math.hypot(end[0] - start[0], end[1] - start[1]);
						if (radius <= 0 || distance < 1e-7) continue;
						const speed = Math.min(MAX_POINTER_SPEED, distance / Math.max(0.001, endTime - startTime));
						// 線分ごとに一度だけ加える速度の変化を、1ステップ分の高さの差に換える。
						forcingValues.set({ start, end, force: POINTER_VELOCITY_IMPULSE_SCALE * speed * stepSeconds * pointerTrailIntensity });
						encodedForcings.set(forcingBytes, writtenForcings++ * forcingBytes.byteLength);
					}
					const strokeCount = writtenForcings - forcingOffset;
					const pointOffset = writtenForcings;
					while (consumedClicks < pendingClicks.length && pendingClicks[consumedClicks].time <= stepTime + 1e-9) {
						const { position } = pendingClicks[consumedClicks++];
						if (radius <= 0) continue;
						forcingValues.set({ start: position, end: position, force: clickDropForce });
						encodedForcings.set(forcingBytes, writtenForcings++ * forcingBytes.byteLength);
					}
					// 水面が静止している間も固定ステップで次の発生まで進め、描画回数による頻度の違いを避ける。
					randomDropProgress += randomDropsPerStep;
					if (randomDropProgress >= 1 - 1e-9) {
						randomDropProgress = Math.max(0, randomDropProgress - 1);
						// 強さが0のときも発生順は進め、強さの変更で後続の位置が変わらないようにする。
						const randomDropIndex = nextRandomDropIndex++;
						if (randomDropForce > 0 && radius > 0) {
							const position = [
								(2 * randomAt(randomDropIndex, randomDropSeeds.positionX) - 1) * halfExtent[0],
								(2 * randomAt(randomDropIndex, randomDropSeeds.positionY) - 1) * halfExtent[1],
							];
							const intensityMultiplier = randomDropIntensityVariation > 0
								? 1 + (2 * randomAt(randomDropIndex, randomDropSeeds.intensity) - 1) * randomDropIntensityVariation
								: 1;
							forcingValues.set({ start: position, end: position, force: randomDropForce * intensityMultiplier });
							encodedForcings.set(forcingBytes, writtenForcings++ * forcingBytes.byteLength);
						}
					}
					const pointCount = writtenForcings - pointOffset;
					if (strokeCount + pointCount > 0) {
						hasWaves = true;
						idleDamping = 0;
					} else if (hasWaves) idleDamping += damping;
					if (!hasWaves) continue;
					stepValues.set({ gridSize, spatialExtent, waveWeights, velocityRetention, radius, forcingOffset, strokeCount, pointCount });
					encodedSteps.set(new Uint8Array(stepValues.arrayBuffer), writtenSteps++ * stepStride);
				}
				pendingSegments.splice(0, consumedSegments);
				pendingClicks.splice(0, consumedClicks);
				// 十分に減衰したら残りの高さを消す。実時間で判定すると一時停止中にも波が消えてしまう。
				if (idleDamping >= SETTLED_DAMPING) { clearWaves(commandEncoder); return; }
				if (!hasWaves) return;
				if (writtenSteps > 0) {
					if (writtenForcings > 0) device.queue.writeBuffer(forcingBuffer, 0, encodedForcings, 0, writtenForcings * forcingBytes.byteLength);
					device.queue.writeBuffer(stepBuffer, 0, encodedSteps, 0, writtenSteps * stepStride);
					const pass = commandEncoder.beginComputePass();
					pass.setPipeline(propagate);
					for (let step = 0; step < writtenSteps; step++) {
						pass.setBindGroup(0, waveGroups[currentHeight], [step * stepStride]);
						pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
						currentHeight = 1 - currentHeight;
					}
					pass.end();
					const slopePass = commandEncoder.beginRenderPass(gradientPass);
					slopePass.setPipeline(gradient);
					slopePass.setBindGroup(0, gradientGroups[currentHeight]);
					slopePass.draw(3);
					slopePass.end();
				}
				const intensity = Math.max(0, inputs.intensity.value);
				if (writtenSteps === 0 && intensity === lastIntensity) return;
				lastIntensity = intensity;
				outputValues.set({ intensity: 0.1 * intensity });
				device.queue.writeBuffer(outputBuffer, 0, outputValues.arrayBuffer);
				const pass = commandEncoder.beginRenderPass(outputPass);
				pass.setPipeline(displacement);
				pass.setBindGroup(0, outputGroup);
				pass.draw(3);
				pass.end();
			},
			resetRenderHistory() {
				pendingSegments = [];
				pendingClicks.length = 0;
				clickHistoryStartTime = null;
				lastObservedClick = null;
				randomDropProgress = 0;
				nextRandomDropIndex = 0;
				elapsedRemainder = 0;
				resetPending = true;
			},
			dispose() {
				for (const buffer of [...heights, stepBuffer, forcingBuffer, outputBuffer]) buffer.destroy();
				slopes.destroy();
			},
		};
	},
};

export default implementation;
