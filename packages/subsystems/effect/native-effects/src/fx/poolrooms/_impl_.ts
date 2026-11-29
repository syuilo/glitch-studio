import { createShaderBuffer } from '@gs/shared/gpu/shader-buffer.ts';
import { getSpatialHalfExtent } from '@gs/shared/spatial-coordinate.ts';
import type { NativeEffectImplementation } from '@gs/subsystems_effect_renderer/effect-instance.ts';
import { beginOutputPass } from '../../multipass.ts';
import definition from './_def_.ts';
import { generatePoolroomsLevel, PROBES_PER_ROOM, samplePoolroomsCameraPath } from './level.ts';
import code, { structs, uniforms } from './poolrooms.shader.ts?shader';

const CAMERA_HEIGHT = 0.155;
const LOOK_AHEAD = 0.27;
const CAMERA_PITCH = -0.18;
const WAVE_PERIOD = 32;

const implementation: NativeEffectImplementation<typeof definition.paramDefs, never, typeof definition.staticSettingDefs> = {
	async init({ device, resolution, defaultVertexShaderModule, inputs, resources, outputTextures, signal }) {
		const output = outputTextures.get('output')!;
		const { rooms, cameraPath } = generatePoolroomsLevel(resources.seed);
		const speed = Math.min(1.5, Math.max(0, resources.cameraSpeed));
		const [horizontalExtent, verticalExtent] = getSpatialHalfExtent(resolution);
		const longSide = Math.max(resolution.width, resolution.height);

		const renderLayout = device.createBindGroupLayout({ entries: [
			{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
			{ binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
			{ binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'read-only-storage' } },
		] });
		const bakeLayout = device.createBindGroupLayout({ entries: [
			{ binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
			{ binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
		] });
		const shader = device.createShaderModule({ code });
		const [renderPipeline, bakePipeline] = await Promise.all([
			device.createRenderPipelineAsync({
				layout: device.createPipelineLayout({ bindGroupLayouts: [renderLayout] }),
				vertex: { module: defaultVertexShaderModule },
				fragment: { module: shader, entryPoint: 'fs', targets: [{ format: output.format }] },
			}),
			device.createComputePipelineAsync({
				layout: device.createPipelineLayout({ bindGroupLayouts: [bakeLayout] }),
				compute: { module: shader, entryPoint: 'bakeIndirectLight' },
			}),
		]);
		signal?.throwIfAborted();
		const outputView = output.createView();
		const frameValues = createShaderBuffer(uniforms.frame);
		const levelValues = createShaderBuffer(uniforms.level);
		levelValues.set({ rooms });
		const levelBuffer = device.createBuffer({ size: levelValues.arrayBuffer.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		const frameBuffer = device.createBuffer({ size: frameValues.arrayBuffer.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		const probeCount = rooms.length * PROBES_PER_ROOM;
		const irradianceBuffer = device.createBuffer({ size: probeCount * structs.IrradianceProbe.byteLength, usage: GPUBufferUsage.STORAGE });
		device.queue.writeBuffer(levelBuffer, 0, levelValues.arrayBuffer);
		const renderBindings = device.createBindGroup({ layout: renderLayout, entries: [
			{ binding: 0, resource: { buffer: frameBuffer } },
			{ binding: 1, resource: { buffer: levelBuffer } },
			{ binding: 2, resource: { buffer: irradianceBuffer } },
		] });
		const bakeBindings = device.createBindGroup({ layout: bakeLayout, entries: [
			{ binding: 1, resource: { buffer: levelBuffer } },
			{ binding: 3, resource: { buffer: irradianceBuffer } },
		] });
		let lightingBakePending = true;

		return {
			getRenderWorkloadHint() {
				// 初回は照度の計算パスが加わる。点灯時は反射先で懐中電灯の遮蔽も調べる。
				return { key: Number(lightingBakePending) * 2 + Number(inputs.flashlightIntensity.value > 0), workPerPixel: 1 };
			},
			invalidateRenderCache() {
				// ベイクを記録した描画が中断された場合、次の描画で作り直す。
				lightingBakePending = true;
			},
			render({ commandEncoder, time }) {
				const distance = speed > 0 ? (time % (cameraPath.length / speed)) * speed : 0;
				const [x, z] = samplePoolroomsCameraPath(cameraPath, distance);
				const [targetX, targetZ] = samplePoolroomsCameraPath(cameraPath, distance + LOOK_AHEAD);
				const horizontalLength = Math.hypot(targetX - x, targetZ - z);
				const forwardX = (targetX - x) / horizontalLength;
				const forwardZ = (targetZ - z) / horizontalLength;
				const pitchNormalization = 1 / Math.hypot(1, CAMERA_PITCH);
				const pitchY = CAMERA_PITCH * pitchNormalization;

				const fieldOfView = Math.min(0.39, Math.max(0.05, inputs.fieldOfView.value));
				const viewDiameter = 2 * Math.tan(Math.PI * fieldOfView);
				const horizontalScale = viewDiameter * horizontalExtent;
				const verticalScale = viewDiameter * verticalExtent;
				frameValues.set({
					camera: [x, CAMERA_HEIGHT, z],
					forward: [forwardX * pitchNormalization, pitchY, forwardZ * pitchNormalization],
					right: [forwardZ * horizontalScale, 0, -forwardX * horizontalScale],
					up: [-pitchY * forwardX * verticalScale, pitchNormalization * verticalScale, -pitchY * forwardZ * verticalScale],
					pixelAngle: viewDiameter / longSide,
					// 位相の周期をそろえてから変換することで、長時間でも f32 化で波の動きが止まらない。
					wavePhase: (time % WAVE_PERIOD) * (2 * Math.PI / WAVE_PERIOD),
					lightIntensity: Math.min(3, Math.max(0, inputs.lightIntensity.value)),
					flashlightIntensity: Math.min(4, Math.max(0, inputs.flashlightIntensity.value)),
					flashlightSourceSize: Math.min(1, Math.max(0, inputs.flashlightSourceSize.value)),
					tileGloss: Math.min(1, Math.max(0, inputs.tileGloss.value)),
					causticsStrength: Math.min(3, Math.max(0, inputs.causticsStrength.value)),
				});
				device.queue.writeBuffer(frameBuffer, 0, frameValues.arrayBuffer);
				if (lightingBakePending) {
					const bakePass = commandEncoder.beginComputePass({ label: 'Poolrooms indirect light' });
					bakePass.setPipeline(bakePipeline);
					bakePass.setBindGroup(0, bakeBindings);
					bakePass.dispatchWorkgroups(probeCount);
					bakePass.end();
					lightingBakePending = false;
				}
				const pass = beginOutputPass(commandEncoder, outputView);
				pass.setPipeline(renderPipeline);
				pass.setBindGroup(0, renderBindings);
				pass.draw(3);
				pass.end();
			},
			dispose() {
				frameBuffer.destroy();
				levelBuffer.destroy();
				irradianceBuffer.destroy();
			},
		};
	},
};

export default implementation;
