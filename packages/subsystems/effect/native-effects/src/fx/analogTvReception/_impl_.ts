import { inputUvScale } from '@gs/shared/gpu/shader-input.ts';
import { createShaderBuffer } from '@gs/shared/gpu/shader-buffer.ts';
import { INTERMEDIATE_TEXTURE_FORMAT } from '@gs/shared/types.ts';
import { beginOutputPass, bindParameterValues } from '../../multipass.ts';
import { createNativeEffectInputBindings } from '../../shader-input.ts';
import common, { structs, uniforms } from './common.shader.ts?shader';
import captureCode from './capture.wgsl?raw';
import broadcastCode from './broadcast.wgsl?raw';
import receiverCode from './receiver.wgsl?raw';
import outputCode from './output.wgsl?raw';
import { activeLines, activeSamples, createBroadcastFilters, fieldTiming, rasterLines, sampleRate, samplesPerLine } from './signal.ts';
import type { NativeEffectImplementation } from '@gs/subsystems_effect_renderer/effect-instance.ts';
import type definition from './_def_.ts';

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

const implementation: NativeEffectImplementation<typeof definition.paramDefs> = {
	init({ device, resolution, defaultVertexShaderModule, inputs, outputTextures }) {
		const params = bindParameterValues(inputs);
		const outputView = outputTextures.get('output')!.createView();
		const values = createShaderBuffer(uniforms.settings);
		const filters = createBroadcastFilters();
		const sampleCount = samplesPerLine * rasterLines;
		const sampleGroups = Math.ceil(sampleCount / 64);
		const inputBindings = createNativeEffectInputBindings({ device, resolution, inputs, schema: { input: 'color' }, group: 1, sampling: 'level0' });
		const buffers: GPUBuffer[] = [];

		function allocate(label: string, size: number, usage: GPUBufferUsageFlags = GPUBufferUsage.STORAGE) {
			const buffer = device.createBuffer({ label, size, usage });
			buffers.push(buffer);
			return buffer;
		}

		function dispose() {
			for (const buffer of buffers) buffer.destroy();
			inputBindings.dispose();
		}

		try {
			// 添字は各WGSLのbinding番号。自動レイアウトには各entry pointが読む資源だけを渡す。
			const settings = allocate('NTSC-J receiver settings', values.arrayBuffer.byteLength, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
			allocate('NTSC-J picture components', sampleCount * 16);
			const chromaTaps = allocate('NTSC-J chroma filter', filters.chroma.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
			allocate('NTSC-J composite modulation', sampleCount * 4);
			const rfTaps = allocate('NTSC-J VSB and IF filters', filters.rf.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
			allocate('NTSC-J transmitted RF', sampleCount * 8);
			allocate('NTSC-J antenna RF', sampleCount * 8);
			allocate('NTSC-J detected video', sampleCount * 4);
			allocate('NTSC-J sync and burst measurements', rasterLines * structs.LineMeasurement.byteLength);
			allocate('NTSC-J recovered references', rasterLines * structs.LineRecovery.byteLength);
			allocate('NTSC-J decoded picture', sampleCount * 16);
			device.queue.writeBuffer(chromaTaps, 0, filters.chroma);
			device.queue.writeBuffer(rfTaps, 0, filters.rf);

			const bind = (layout: GPUBindGroupLayout, indices: number[]) => device.createBindGroup({
				layout, entries: indices.map(binding => ({ binding, resource: { buffer: buffers[binding] } })),
			});
			const captureLayout = device.createBindGroupLayout({ entries: [
				{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
				{ binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
			] });
			const capture = device.createComputePipeline({
				layout: device.createPipelineLayout({ bindGroupLayouts: [captureLayout, inputBindings.layout] }),
				compute: { module: device.createShaderModule({ code: inputBindings.code + '\n' + common + '\n' + captureCode }), entryPoint: 'capture' },
			});
			const captureGroup = bind(captureLayout, [0, 1]);
			const broadcast = device.createShaderModule({ code: common + '\n' + broadcastCode });
			const receiver = device.createShaderModule({ code: common + '\n' + receiverCode });

			function stage(module: GPUShaderModule, entryPoint: string, indices: number[], groups = sampleGroups) {
				const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint } });
				return { pipeline, group: bind(pipeline.getBindGroupLayout(0), indices), groups };
			}

			const stages = [
				stage(broadcast, 'encodeVideo', [0, 1, 2, 3]),
				stage(broadcast, 'modulateVsb', [3, 4, 5]),
				stage(broadcast, 'propagate', [0, 5, 6]),
				stage(broadcast, 'receive', [4, 6, 7], rasterLines),
				stage(receiver, 'measureLine', [7, 8], Math.ceil(rasterLines / 64)),
				stage(receiver, 'recoverLineClocks', [0, 8, 9], 1),
				stage(receiver, 'decodeColor', [0, 2, 7, 9, 10]),
			];
			const output = device.createRenderPipeline({
				layout: 'auto', vertex: { module: defaultVertexShaderModule },
				fragment: { module: device.createShaderModule({ code: common + '\n' + outputCode }), entryPoint: 'fs', targets: [{ format: INTERMEDIATE_TEXTURE_FORMAT }] },
			});
			const outputGroup = bind(output.getBindGroupLayout(0), [0, 9, 10]);
			let samplingGrid = [1, 1];
			if (params.input.kind === 'texture') {
				const scale = inputUvScale(params.input.resolution, resolution, params.input.sampling.fitMode);
				samplingGrid = [
					clamp(Math.ceil(params.input.resolution.width * scale[0] / activeSamples), 1, 8),
					clamp(Math.ceil(params.input.resolution.height * scale[1] / activeLines), 1, 8),
				];
			}
			return {
				cacheKey: 0,
				render({ commandEncoder }) {
					const reflectionAmplitude = params.reflectionLevel <= -80 ? 0 : 10 ** (clamp(params.reflectionLevel, -80, 0) / 20);
					const angle = (params.reflectionPhase % 1) * 2 * Math.PI;
					values.set({
						...fieldTiming(params.time), seed: params.seed >>> 0, background: params.backgroundColor, samplingGrid,
						reflection: [reflectionAmplitude * Math.cos(angle), reflectionAmplitude * Math.sin(angle)],
						delay: clamp(params.reflectionDelay, 0, 80) * sampleRate / 1e6,
						noiseAmplitude: filters.noiseScale * 10 ** (-clamp(params.carrierToNoise, -20, 80) / 20),
						horizontalGain: -Math.expm1(-2 * Math.PI * clamp(params.horizontalBandwidth, 20, 2000) * samplesPerLine / sampleRate),
						comb: Number(params.separation === 'comb'),
					});
					device.queue.writeBuffer(settings, 0, values.arrayBuffer);
					const capturePass = commandEncoder.beginComputePass();
					capturePass.setPipeline(capture);
					capturePass.setBindGroup(0, captureGroup);
					capturePass.setBindGroup(1, inputBindings.getBindGroup());
					capturePass.dispatchWorkgroups(sampleGroups);
					capturePass.end();
					for (const stage of stages) {
						const pass = commandEncoder.beginComputePass();
						pass.setPipeline(stage.pipeline);
						pass.setBindGroup(0, stage.group);
						pass.dispatchWorkgroups(stage.groups);
						pass.end();
					}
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
