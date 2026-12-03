import { inputUvScale, type ShaderInput } from '@gs/shared/gpu/shader-input.ts';
import { createShaderBuffer } from '@gs/shared/gpu/shader-buffer.ts';
import { INTERMEDIATE_TEXTURE_FORMAT } from '@gs/shared/types.ts';
import { beginOutputPass, bindParameterValues } from '../../multipass.ts';
import { createNativeEffectInputBindings } from '../../shader-input.ts';
import common, { structs, uniforms } from './common.shader.ts?shader';
import captureCode from './capture.wgsl?raw';
import broadcastCode from './broadcast.wgsl?raw';
import receiverCode from './receiver.wgsl?raw';
import outputCode from './output.wgsl?raw';
import { activeLines, activeSamples, createBroadcastFilters, fieldTiming, interferingStationClock, rasterLines, rasterSamples, sampleRate, samplesPerLine, transmitSamples, transmitterOrigin } from './signal.ts';
import { maxPulseRate, movingReflectionPath, pulseSlotsPerLine, writeImpulseEvents } from './propagation.ts';
import type { NativeEffectImplementation } from '@gs/subsystems_effect_renderer/effect-instance.ts';
import type definition from './_def_.ts';

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const relativeAmplitude = (db: number, max: number) => db <= -80 ? 0 : 10 ** (Math.min(db, max) / 20);

type ComputeStage = {
	pipeline: GPUComputePipeline; group: GPUBindGroup; groups: number; inputGroup?: () => GPUBindGroup;
};

function record(encoder: GPUCommandEncoder, stage: ComputeStage) {
	const pass = encoder.beginComputePass();
	pass.setPipeline(stage.pipeline);
	pass.setBindGroup(0, stage.group);
	if (stage.inputGroup != null) pass.setBindGroup(1, stage.inputGroup());
	pass.dispatchWorkgroups(stage.groups);
	pass.end();
}

const implementation: NativeEffectImplementation<typeof definition.paramDefs> = {
	init({ device, resolution, defaultVertexShaderModule, inputs, outputTextures }) {
		const params = bindParameterValues(inputs);
		const outputView = outputTextures.get('output')!.createView();
		const values = createShaderBuffer(uniforms.settings);
		const filters = createBroadcastFilters();
		const sampleGroups = Math.ceil(rasterSamples / 64);
		const transmitGroups = Math.ceil(transmitSamples / 64);
		const pathKnots = new Float32Array((rasterLines + 1) * 4);
		const impulseEvents = new Float32Array(rasterLines * pulseSlotsPerLine * 4);
		const disposables: (() => void)[] = [];

		function allocate(label: string, size: number, usage: GPUBufferUsageFlags = GPUBufferUsage.STORAGE) {
			const buffer = device.createBuffer({ label, size, usage });
			disposables.push(() => buffer.destroy());
			return buffer;
		}

		function dispose() {
			for (const release of disposables) release();
		}

		try {
			const uploadStorage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
			const uploadUniform = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST;
			const settings = allocate('NTSC-J receiver settings', values.arrayBuffer.byteLength, uploadUniform);
			const components = allocate('NTSC-J picture components', transmitSamples * 16);
			const chromaTaps = allocate('NTSC-J chroma filter', filters.chroma.byteLength, uploadStorage);
			const composite = allocate('NTSC-J composite modulation', transmitSamples * 4);
			const rfTaps = allocate('NTSC-J VSB and IF filters', filters.rf.byteLength, uploadStorage);
			const primaryRf = allocate('NTSC-J transmitted RF', transmitSamples * 8);
			const auxiliaryRf = allocate('NTSC-J auxiliary transmission', transmitSamples * 8);
			const antenna = allocate('NTSC-J antenna RF', rasterSamples * 8);
			const detected = allocate('NTSC-J detected video', rasterSamples * 4);
			const measurements = allocate('NTSC-J sync and burst measurements', rasterLines * structs.LineMeasurement.byteLength);
			const references = allocate('NTSC-J recovered references', rasterLines * structs.LineRecovery.byteLength);
			const decoded = allocate('NTSC-J decoded picture', rasterSamples * 16);
			const pathBuffer = allocate('NTSC-J moving reflection path', pathKnots.byteLength, uploadStorage);
			const pulseBuffer = allocate('NTSC-J impulse events', impulseEvents.byteLength, uploadStorage);
			device.queue.writeBuffer(chromaTaps, 0, filters.chroma);
			device.queue.writeBuffer(rfTaps, 0, filters.rf);

			const bind = (layout: GPUBindGroupLayout, buffers: Record<number, GPUBuffer>) => device.createBindGroup({
				layout, entries: Object.entries(buffers).map(([binding, buffer]) => ({ binding: Number(binding), resource: { buffer } })),
			});
			const broadcast = device.createShaderModule({ code: common + '\n' + broadcastCode });
			const receiver = device.createShaderModule({ code: common + '\n' + receiverCode });
			const pipeline = (module: GPUShaderModule, entryPoint: string) => device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint } });
			const stage = (pipeline: GPUComputePipeline, buffers: Record<number, GPUBuffer>, groups = sampleGroups): ComputeStage =>
				({ pipeline, group: bind(pipeline.getBindGroupLayout(0), buffers), groups });
			const encodeVideo = pipeline(broadcast, 'encodeVideo');
			const modulateVsb = pipeline(broadcast, 'modulateVsb');
			const captureLayout = device.createBindGroupLayout({ entries: [
				{ binding: 11, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
				{ binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
			] });

			function captureInput(input: ShaderInput) {
				const bindings = createNativeEffectInputBindings({ device, resolution, inputs: { input }, schema: { input: 'color' }, group: 1, sampling: 'level0' });
				disposables.push(bindings.dispose);
				const capture = device.createComputePipeline({
					layout: device.createPipelineLayout({ bindGroupLayouts: [captureLayout, bindings.layout] }),
					compute: { module: device.createShaderModule({ code: bindings.code + '\n' + common + '\n' + captureCode }), entryPoint: 'capture' },
				});
				let samplingGrid = [1, 1];
				if (input.kind === 'texture') {
					const scale = inputUvScale(input.resolution, resolution, input.sampling.fitMode);
					samplingGrid = [
						clamp(Math.ceil(input.resolution.width * scale[0] / activeSamples), 1, 8),
						clamp(Math.ceil(input.resolution.height * scale[1] / activeLines), 1, 8),
					];
				}
				return { capture, inputGroup: bindings.getBindGroup, samplingGrid };
			}

			function transmitter(source: ReturnType<typeof captureInput>, destination: GPUBuffer) {
				// 同じcommandEncoderに複数局を記録する。queue.writeBufferはsubmit前に効くため、
				// 波形用の一時バッファはパス間で共用し、各送信窓のuniformだけは個別に保持する。
				const transmission = createShaderBuffer(uniforms.station);
				const uniform = allocate('NTSC-J transmission window', transmission.arrayBuffer.byteLength, uploadUniform);
				const capture = { ...stage(source.capture, { 11: uniform, 1: components }, transmitGroups), inputGroup: source.inputGroup };
				const encode = stage(encodeVideo, { 11: uniform, 1: components, 2: chromaTaps, 3: composite }, transmitGroups);
				const modulate = stage(modulateVsb, { 3: composite, 4: rfTaps, 5: destination }, transmitGroups);
				return (encoder: GPUCommandEncoder, origin: number) => {
					transmission.set({ origin, samplingGrid: source.samplingGrid, background: params.backgroundColor });
					device.queue.writeBuffer(uniform, 0, transmission.arrayBuffer);
					record(encoder, capture);
					record(encoder, encode);
					record(encoder, modulate);
				};
			}

			const primaryInput = captureInput(inputs.input);
			const sendPrimary = transmitter(primaryInput, primaryRf);
			const sendDelayed = transmitter(primaryInput, auxiliaryRf);
			const sendInterference = transmitter(captureInput(inputs.interferingInput), auxiliaryRf);
			const propagate = stage(pipeline(broadcast, 'propagate'), { 0: settings, 5: primaryRf, 6: antenna, 13: pulseBuffer });
			const addReflection = pipeline(broadcast, 'addMovingReflection');
			const nearReflection = stage(addReflection, { 5: primaryRf, 6: antenna, 12: pathBuffer });
			const distantReflection = stage(addReflection, { 5: auxiliaryRf, 6: antenna, 12: pathBuffer });
			const addStation = stage(pipeline(broadcast, 'addStation'), { 0: settings, 5: auxiliaryRf, 6: antenna });
			const receiveStages = [
				stage(pipeline(broadcast, 'receive'), { 4: rfTaps, 6: antenna, 7: detected }, rasterLines),
				stage(pipeline(receiver, 'measureLine'), { 7: detected, 8: measurements }, Math.ceil(rasterLines / 64)),
				stage(pipeline(receiver, 'recoverLineClocks'), { 0: settings, 8: measurements, 9: references }, 1),
				stage(pipeline(receiver, 'decodeColor'), { 0: settings, 2: chromaTaps, 7: detected, 9: references, 10: decoded }),
			];
			const output = device.createRenderPipeline({
				layout: 'auto', vertex: { module: defaultVertexShaderModule },
				fragment: { module: device.createShaderModule({ code: common + '\n' + outputCode }), entryPoint: 'fs', targets: [{ format: INTERMEDIATE_TEXTURE_FORMAT }] },
			});
			const outputGroup = bind(output.getBindGroupLayout(0), { 0: settings, 9: references, 10: decoded });
			return {
				cacheKey: 0,
				render({ commandEncoder }) {
					const timing = fieldTiming(params.time);
					const stationClock = interferingStationClock(timing.startSample, clamp(params.carrierOffset, -50000, 50000), clamp(params.scanClockOffset, -500, 500));
					const stationAmplitude = relativeAmplitude(params.interferingLevel, 12);
					const reflectionAmplitude = relativeAmplitude(params.reflectionLevel, 0);
					const movingAmplitude = relativeAmplitude(params.movingReflectionLevel, 0);
					const pulseRate = clamp(params.impulseRate, 0, maxPulseRate);
					const angle = (params.reflectionPhase % 1) * 2 * Math.PI;
					values.set({
						fieldSeed: timing.fieldSeed, parity: timing.parity, seed: params.seed >>> 0,
						reflection: [reflectionAmplitude * Math.cos(angle), reflectionAmplitude * Math.sin(angle)],
						delay: clamp(params.reflectionDelay, 0, 80) * sampleRate / 1e6,
						noiseAmplitude: filters.noiseScale * 10 ** (-clamp(params.carrierToNoise, -20, 80) / 20),
						horizontalGain: -Math.expm1(-2 * Math.PI * clamp(params.horizontalBandwidth, 20, 2000) * samplesPerLine / sampleRate),
						comb: Number(params.separation === 'comb'),
						stationAmplitude, stationFraction: stationClock.fraction, stationRateError: stationClock.rateError,
						carrierPhase: stationClock.phase, carrierTurnsPerSample: stationClock.turnsPerSample,
						pulseAmplitude: pulseRate > 0 ? 10 ** (clamp(params.impulseLevel, -40, 40) / 20) : 0,
					});
					device.queue.writeBuffer(settings, 0, values.arrayBuffer);
					if (pulseRate > 0) {
						writeImpulseEvents(impulseEvents, timing.startSample, pulseRate, clamp(params.impulseRegularity, 0, 1), params.seed);
						device.queue.writeBuffer(pulseBuffer, 0, impulseEvents);
					}
					sendPrimary(commandEncoder, transmitterOrigin(timing.startSample));
					record(commandEncoder, propagate);
					if (movingAmplitude > 0) {
						const delay = movingReflectionPath(pathKnots, timing.startSample, params.passTime, clamp(params.reflectorSpeed, 0, 400),
							clamp(params.closestDistance, 5, 3000), clamp(params.visionCarrier, 90, 800), movingAmplitude);
						device.queue.writeBuffer(pathBuffer, 0, pathKnots);
						if (delay > 0) sendDelayed(commandEncoder, transmitterOrigin(timing.startSample - delay));
						record(commandEncoder, delay > 0 ? distantReflection : nearReflection);
					}
					if (stationAmplitude > 0) {
						sendInterference(commandEncoder, stationClock.origin);
						record(commandEncoder, addStation);
					}
					for (const stage of receiveStages) record(commandEncoder, stage);
					const pass = beginOutputPass(commandEncoder, outputView);
					pass.setPipeline(output);
					pass.setBindGroup(0, outputGroup);
					pass.draw(3);
					pass.end();
				},
				dispose,
			};
		} catch (error) {
			dispose();
			throw error;
		}
	},
};
export default implementation;
