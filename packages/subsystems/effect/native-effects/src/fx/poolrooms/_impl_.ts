import { createShaderBuffer } from '@gs/shared/gpu/shader-buffer.ts';
import { getSpatialHalfExtent } from '@gs/shared/spatial-coordinate.ts';
import type { NativeEffectImplementation } from '@gs/subsystems_effect_renderer/effect-instance.ts';
import { beginOutputPass } from '../../multipass.ts';
import definition from './_def_.ts';
import { generatePoolroomsLevel, samplePoolroomsCameraPath } from './level.ts';
import code, { uniforms } from './poolrooms.shader.ts?shader';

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

		const layout = device.createBindGroupLayout({ entries: [
			{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
			{ binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
		] });
		const pipeline = await device.createRenderPipelineAsync({
			layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
			vertex: { module: defaultVertexShaderModule },
			fragment: { module: device.createShaderModule({ code }), entryPoint: 'fs', targets: [{ format: output.format }] },
		});
		signal?.throwIfAborted();
		const outputView = output.createView();
		const frameValues = createShaderBuffer(uniforms.frame);
		const levelValues = createShaderBuffer(uniforms.level);
		levelValues.set({ rooms });
		const levelBuffer = device.createBuffer({ size: levelValues.arrayBuffer.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		const frameBuffer = device.createBuffer({ size: frameValues.arrayBuffer.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		device.queue.writeBuffer(levelBuffer, 0, levelValues.arrayBuffer);
		const bindGroup = device.createBindGroup({ layout, entries: [
			{ binding: 0, resource: { buffer: frameBuffer } },
			{ binding: 1, resource: { buffer: levelBuffer } },
		] });

		return {
			getRenderWorkloadHint() {
				// 1画素あたりのレイ本数と反復数に固定の上限があるため、カメラが動く間も
				// 自動タイル描画で同じ負荷の見積もりを使う。懐中電灯を点灯するときは水面に映る光の遮蔽判定も測り直す。
				return { key: Number(inputs.flashlightIntensity.value > 0), workPerPixel: 1 };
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
				const pass = beginOutputPass(commandEncoder, outputView);
				pass.setPipeline(pipeline);
				pass.setBindGroup(0, bindGroup);
				pass.draw(3);
				pass.end();
			},
			dispose() {
				frameBuffer.destroy();
				levelBuffer.destroy();
			},
		};
	},
};

export default implementation;
