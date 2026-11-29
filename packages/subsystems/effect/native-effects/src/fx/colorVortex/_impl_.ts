import colorSpace from '@gs/shared/gpu/color-space.wgsl?raw';
import { createShaderBuffer } from '@gs/shared/gpu/shader-buffer.ts';
import { getSpatialHalfExtent } from '@gs/shared/spatial-coordinate.ts';
import { randomAt } from '@gs/shared/utility/random-at.ts';
import type { EffectFrameContext, EffectPointerStrokeSegment, NativeEffectImplementation } from '@gs/subsystems_effect_renderer/effect-instance.ts';
import { beginOutputPass } from '../../multipass.ts';
import { createNativeEffectInputBindings } from '../../shader-input.ts';
import advectionCode, { structs as advectionStructs, uniforms as advectionUniforms } from './advection.wgsl?shader';
import initializeCode from './initialize.wgsl?raw';
import lightingCode, { uniforms as lightingUniforms } from './lighting.shader.ts?shader';
import type definition from './_def_.ts';

type SimulationQuality = typeof definition.staticSettingDefs.simulationQuality.dataType.options[number];
type SimulationRate = typeof definition.staticSettingDefs.simulationRate.dataType.options[number];

const simulationLongSideCells: Record<SimulationQuality, number> = {
	'Very Low': 128,
	Low: 256,
	Standard: 512,
	High: 1024,
	'Very High': 2048,
	Ultra: 4096,
};
const REFERENCE_CELL_SIZE = 1 / 512;
const REFERENCE_STEPS_PER_SECOND = 60;
const MAX_CATCH_UP_SECONDS = 0.2;
const MAX_PENDING_POINTER_SEGMENTS = 128;
const simulationStepsPerSecond: Record<SimulationRate, number> = { '30 Hz': 30, '60 Hz': REFERENCE_STEPS_PER_SECOND, '120 Hz': 120 };
const ROTATION_SEED = 0x2f6e2b1d;
const noPointerSegments = { pointerBounds: [0, 0, 0, 0], pointerSegmentOffset: 0, pointerSegmentCount: 0 };

const implementation: NativeEffectImplementation<typeof definition.paramDefs, never, typeof definition.staticSettingDefs> = {
	async init({ device, resolution, inputs, outputTextures, defaultVertexShaderModule, resources }) {
		const output = outputTextures.get('output')!;
		const halfExtent = getSpatialHalfExtent(resolution);
		const constants = {
			SPATIAL_WIDTH: 2 * halfExtent[0],
			SPATIAL_HEIGHT: 2 * halfExtent[1],
			REFERENCE_CELL_SIZE,
		};
		const longSideCells = simulationLongSideCells[resources.simulationQuality];
		const simulationResolution = {
			width: Math.max(1, Math.round(constants.SPATIAL_WIDTH * longSideCells)),
			height: Math.max(1, Math.round(constants.SPATIAL_HEIGHT * longSideCells)),
		};
		const stepsPerSecond = simulationStepsPerSecond[resources.simulationRate];
		const maxStepsPerRender = Math.round(MAX_CATCH_UP_SECONDS * stepsPerSecond);
		const closedBoundary = resources.boundaryMode === 'Closed';

		const advectionValues = createShaderBuffer(advectionUniforms.step);
		const advectionBytes = new Uint8Array(advectionValues.arrayBuffer);
		const uniformAlignment = device.limits.minUniformBufferOffsetAlignment;
		const stepStride = Math.ceil(advectionBytes.byteLength / uniformAlignment) * uniformAlignment;
		const encodedSteps = new Uint8Array(maxStepsPerRender * stepStride);
		const pointerSegmentValues = createShaderBuffer(advectionStructs.PointerSegment);
		const pointerSegmentBytes = new Uint8Array(pointerSegmentValues.arrayBuffer);
		const encodedPointerSegments = new Uint8Array(MAX_PENDING_POINTER_SEGMENTS * pointerSegmentBytes.byteLength);
		const lightingValues = createShaderBuffer(lightingUniforms.lighting);
		const advectionLayout = device.createBindGroupLayout({ entries: [
			{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
			{ binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
			{ binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: advectionBytes.byteLength } },
			{ binding: 3, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
		] });
		const inputBindings = createNativeEffectInputBindings({
			device, resolution: simulationResolution, schema: { input: 'color', injectionMask: 'scalar' }, inputs, group: 0,
		});
		const ownedResources: (GPUTexture | GPUBuffer)[] = [];

		function dispose(): void {
			inputBindings.dispose();
			for (const resource of ownedResources) resource.destroy();
		}

		try {
			const vertex = { module: defaultVertexShaderModule };
			const targets = [{ format: output.format }];
			const simulationModule = device.createShaderModule({ code: [inputBindings.code, colorSpace, initializeCode, advectionCode].join('\n') });
			const [initializePipeline, advectionPipeline, lightingPipeline] = await Promise.all([
				device.createRenderPipelineAsync({
					layout: device.createPipelineLayout({ bindGroupLayouts: [inputBindings.layout] }),
					vertex,
					fragment: { module: simulationModule, entryPoint: 'initialize', targets },
				}),
				device.createRenderPipelineAsync({
					layout: device.createPipelineLayout({ bindGroupLayouts: [inputBindings.layout, advectionLayout] }),
					vertex,
					fragment: {
						module: simulationModule,
						entryPoint: 'advect',
						targets,
						constants: {
							...constants,
							STEP_DURATION_SCALE: REFERENCE_STEPS_PER_SECOND / stepsPerSecond,
							CLOSED_BOUNDARY: Number(closedBoundary),
						},
					},
				}),
				device.createRenderPipelineAsync({
					layout: 'auto',
					vertex,
					fragment: { module: device.createShaderModule({ code: lightingCode }), entryPoint: 'shade', targets, constants },
				}),
			]);

			const stepBuffer = device.createBuffer({ size: encodedSteps.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
			ownedResources.push(stepBuffer);
			const pointerSegmentBuffer = device.createBuffer({ size: encodedPointerSegments.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
			ownedResources.push(pointerSegmentBuffer);
			const lightingBuffer = device.createBuffer({ size: lightingValues.arrayBuffer.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
			ownedResources.push(lightingBuffer);

			const addressMode = closedBoundary ? 'clamp-to-edge' : 'repeat';
			const sampler = device.createSampler({ addressModeU: addressMode, addressModeV: addressMode, minFilter: 'linear', magFilter: 'linear' });
			const stateViews = Array.from({ length: 2 }, () => {
				const texture = device.createTexture({
					size: simulationResolution,
					format: output.format,
					usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
				});
				ownedResources.push(texture);
				return texture.createView();
			});
			const advectionGroups = stateViews.map(view => device.createBindGroup({ layout: advectionLayout, entries: [
				{ binding: 0, resource: view },
				{ binding: 1, resource: sampler },
				{ binding: 2, resource: { buffer: stepBuffer, size: advectionBytes.byteLength } },
				{ binding: 3, resource: { buffer: pointerSegmentBuffer } },
			] }));
			const lightingGroups = stateViews.map(view => device.createBindGroup({ layout: lightingPipeline.getBindGroupLayout(0), entries: [
				{ binding: 0, resource: view },
				{ binding: 1, resource: sampler },
				{ binding: 2, resource: { buffer: lightingBuffer } },
			] }));
			const outputView = output.createView();
			let currentState = 0;
			let previousTime: number | null = null;
			let stepIndex = 0;
			let fractionalSteps = 0;
			let preparedFrame: EffectFrameContext | null = null;
			let pointerStartTime = -Infinity;
			const pendingPointerSegments: EffectPointerStrokeSegment[] = [];
			const isInside = ([x, y]: readonly [number, number]) => Math.abs(x) <= halfExtent[0] && Math.abs(y) <= halfExtent[1];

			function planFrame({ time, timeDelta }: Pick<EffectFrameContext, 'time' | 'timeDelta'>) {
				if (previousTime == null || time < previousTime || timeDelta < 0) {
					return { initialize: true, stepCount: 0, remainingSteps: 0, elapsedSteps: 0, stepsPerContentSecond: 0 };
				}
				const stepsPerContentSecond = inputs.speed.value * stepsPerSecond;
				const elapsedSteps = stepsPerContentSecond > 0 && time > previousTime && timeDelta > 0 ? timeDelta * stepsPerContentSecond / 1000 : 0;
				// シークや描画遅延で一度に進めるシミュレーション時間を、どのレートでも同じ長さまでに抑える。
				const accumulatedSteps = Math.min(maxStepsPerRender, fractionalSteps + elapsedSteps);
				const stepCount = Math.floor(accumulatedSteps + 1e-8);
				return { initialize: false, stepCount, remainingSteps: Math.max(0, accumulatedSteps - stepCount), elapsedSteps, stepsPerContentSecond };
			}

			function encodePointerSegments(offset: number, stepTime: number, radius: number) {
				let index = offset;
				let minimumX = Infinity;
				let minimumY = Infinity;
				let maximumX = -Infinity;
				let maximumY = -Infinity;
				// 終点の時刻を含むステップに線分全体を一度だけ渡す。端数のため次のステップへ届かなかった線分は保持する。
				while (index < pendingPointerSegments.length && pendingPointerSegments[index].endTime <= stepTime + 1e-9) {
					const { start, end } = pendingPointerSegments[index];
					pointerSegmentValues.set({ start, end });
					encodedPointerSegments.set(pointerSegmentBytes, index++ * pointerSegmentBytes.byteLength);
					minimumX = Math.min(minimumX, start[0], end[0]);
					minimumY = Math.min(minimumY, start[1], end[1]);
					maximumX = Math.max(maximumX, start[0], end[0]);
					maximumY = Math.max(maximumY, start[1], end[1]);
				}
				if (index === offset) return noPointerSegments;
				// 軌跡が触れた範囲以外では線分ごとの距離計算を省く。
				return {
					pointerBounds: [minimumX - radius, minimumY - radius, maximumX + radius, maximumY + radius],
					pointerSegmentOffset: offset,
					pointerSegmentCount: index - offset,
				};
			}

			function hasActiveInjectionMask(): boolean {
				const mask = inputs.injectionMask;
				return mask.kind === 'texture' || mask.value[0] > 0;
			}

			return {
				prepare(frame) { preparedFrame = frame; },
				getRenderWorkloadHint() {
					if (preparedFrame == null) return null;
					const { initialize, stepCount } = planFrame(preparedFrame);
					// 線分の本数や影響範囲が描画ごとに変わるため、軌跡を使う場合は新しく計測する。
					if (stepCount > 0 && inputs.pointerRadius.value > 0
						&& (inputs.pointerStrength.value > 0 || inputs.pointerInjectionStrength.value > 0)
						&& (pendingPointerSegments.length > 0 || (preparedFrame.pointerStrokeSegments?.length ?? 0) > 0)) return null;
					// 初期化やステップ数で同じ番号のパスに使うpipelineが変わる。
					// 注入とマスクでサンプリングや移流の負荷が変わるため、計測の条件に含める。
					const globalInjection = stepCount > 0 && inputs.injectionRate.value > 0;
					const maskInjection = stepCount > 0 && hasActiveInjectionMask();
					return { key: initialize ? 'initialize' : 'steps:' + stepCount + ':injection:' + globalInjection + ':mask:' + maskInjection, workPerPixel: 1 };
				},
				render(frame) {
					const { commandEncoder, time } = frame;
					const { initialize, stepCount, remainingSteps, elapsedSteps, stepsPerContentSecond } = planFrame(frame);
					fractionalSteps = remainingSteps;
					const pointerRadius = inputs.pointerRadius.value;
					const pointerStrength = Math.max(0, inputs.pointerStrength.value);
					const pointerInjectionStrength = Math.min(1, Math.max(0, inputs.pointerInjectionStrength.value));
					const pointerEnabled = stepsPerContentSecond > 0 && pointerRadius > 0 && (pointerStrength > 0 || pointerInjectionStrength > 0);
					if (initialize || !pointerEnabled) {
						pendingPointerSegments.length = 0;
						pointerStartTime = time;
					} else if (elapsedSteps > 0 && frame.pointerStrokeSegments != null) {
						for (const segment of frame.pointerStrokeSegments) {
							// 停止中や履歴の初期化前からつながる線分を再開時に適用しない。
							if (segment.startTime >= pointerStartTime && isInside(segment.start) && isInside(segment.end)) pendingPointerSegments.push(segment);
						}
						if (pendingPointerSegments.length > MAX_PENDING_POINTER_SEGMENTS) {
							pendingPointerSegments.splice(0, pendingPointerSegments.length - MAX_PENDING_POINTER_SEGMENTS);
						}
					}
					if (initialize) {
						currentState = 0;
						stepIndex = 0;
						const inputGroup = inputBindings.getBindGroup();
						const pass = beginOutputPass(commandEncoder, stateViews[currentState]);
						pass.setPipeline(initializePipeline);
						pass.setBindGroup(0, inputGroup);
						pass.draw(3);
						pass.end();
					} else if (stepCount > 0) {
						const stirring = Math.max(0, inputs.stirring.value);
						// 保持率を時間に対する指数関数にし、ステップ数が違っても同じシミュレーション時間で同量を混ぜる。
						const injectionWeight = -Math.expm1(-Math.max(0, inputs.injectionRate.value) / stepsPerSecond);
						const useInjectionMask = Number(hasActiveInjectionMask());
						// この描画に届いた入力を一度束縛し、複数の固定ステップで共用する。
						const inputGroup = inputBindings.getBindGroup();
						// 描画フレームを分割しても回転角の列が一致するよう、固定ステップの通し番号から角度を決める。
						let consumedPointerSegments = 0;
						for (let index = 0; index < stepCount; index++) {
							const angle = 2 * Math.PI * randomAt(stepIndex++, ROTATION_SEED);
							const stepTime = time - (remainingSteps + stepCount - 1 - index) / stepsPerContentSecond;
							const pointerStep = encodePointerSegments(consumedPointerSegments, stepTime, pointerRadius);
							consumedPointerSegments += pointerStep.pointerSegmentCount;
							advectionValues.set({
								orientation: [Math.cos(angle), Math.sin(angle)], stirring, injectionWeight, useInjectionMask,
								pointerRadius, pointerStrength, pointerInjectionStrength, ...pointerStep,
							});
							encodedSteps.set(advectionBytes, index * stepStride);
						}
						if (consumedPointerSegments > 0) {
							device.queue.writeBuffer(pointerSegmentBuffer, 0, encodedPointerSegments, 0, consumedPointerSegments * pointerSegmentBytes.byteLength);
							pendingPointerSegments.splice(0, consumedPointerSegments);
						}
						device.queue.writeBuffer(stepBuffer, 0, encodedSteps, 0, stepCount * stepStride);
						for (let index = 0; index < stepCount; index++) {
							const nextState = 1 - currentState;
							const pass = beginOutputPass(commandEncoder, stateViews[nextState]);
							pass.setPipeline(advectionPipeline);
							pass.setBindGroup(0, inputGroup);
							pass.setBindGroup(1, advectionGroups[currentState], [index * stepStride]);
							pass.draw(3);
							pass.end();
							currentState = nextState;
						}
					}
					previousTime = time;
					lightingValues.set({ gloss: Math.max(0, inputs.gloss.value) });
					device.queue.writeBuffer(lightingBuffer, 0, lightingValues.arrayBuffer);
					const pass = beginOutputPass(commandEncoder, outputView);
					pass.setPipeline(lightingPipeline);
					pass.setBindGroup(0, lightingGroups[currentState]);
					pass.draw(3);
					pass.end();
				},
				resetRenderHistory() { previousTime = null; },
				dispose,
			};
		} catch (error) {
			dispose();
			throw error;
		}
	},
};

export default implementation;
