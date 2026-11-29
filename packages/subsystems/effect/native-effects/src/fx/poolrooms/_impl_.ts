import { smoothstep } from '@gs/shared/easing.ts';
import { createShaderBuffer } from '@gs/shared/gpu/shader-buffer.ts';
import { getSpatialHalfExtent } from '@gs/shared/spatial-coordinate.ts';
import type { NativeEffectImplementation } from '@gs/subsystems_effect_renderer/effect-instance.ts';
import { beginOutputPass } from '../../multipass.ts';
import definition from './_def_.ts';
import {
	BRIDGE_ALONG_X, BRIDGE_ALONG_Z, DOOR_NEGATIVE_X, DOOR_POSITIVE_X, DOOR_POSITIVE_Z,
	generatePoolroomsLevel, GRID_SIZE, PROBES_PER_ROOM, samplePoolroomsCameraPath,
} from './level.ts';
import code, { structs, uniforms } from './poolrooms.shader.ts?shader';

const CAMERA_HEIGHT = 0.155;
const LOOK_AHEAD = 0.27;
const CAMERA_PITCH = -0.18;
const WAVE_PERIOD = 32;

function cameraView(level: ReturnType<typeof generatePoolroomsLevel>, distance: number) {
	const [x, z] = samplePoolroomsCameraPath(level.cameraPath, distance);
	const [targetX, targetZ] = samplePoolroomsCameraPath(level.cameraPath, distance + LOOK_AHEAD);
	const horizontalLength = Math.hypot(targetX - x, targetZ - z);
	let forwardX = (targetX - x) / horizontalLength;
	let forwardZ = (targetZ - z) / horizontalLength;
	let pitch = CAMERA_PITCH;
	const cellX = Math.floor(x);
	const cellZ = Math.floor(z);
	const room = level.rooms[cellX + cellZ * GRID_SIZE];
	const localX = x - cellX - 0.5;
	const localZ = z - cellZ - 0.5;
	// 区画の端で視線を通路の向きに戻し、部屋へ出入りするところに回転の跳ねが出ないようにする。
	const lookWeight = smoothstep(Math.min(1, Math.max(0, (0.48 - Math.max(Math.abs(localX), Math.abs(localZ))) / 0.40)));
	if (lookWeight > 0 && (room.kind === BRIDGE_ALONG_X || room.kind === BRIDGE_ALONG_Z)) {
		const bridgeAlongX = room.kind === BRIDGE_ALONG_X;
		const towardOpening = Math.sign(room.openingCenter[bridgeAlongX ? 1 : 0] - room.bridgeCenter);
		const lateral = bridgeAlongX ? forwardZ : forwardX;
		const glance = 1.46 * lookWeight * (1 - Math.abs(lateral)) * towardOpening;
		forwardX += bridgeAlongX ? 0 : glance;
		forwardZ += bridgeAlongX ? glance : 0;
		pitch -= 0.13 * lookWeight;
	} else if (lookWeight > 0 && room.openingWall !== 0) {
		const wallOnX = (room.openingWall & (DOOR_POSITIVE_X | DOOR_NEGATIVE_X)) !== 0;
		const wallSign = (room.openingWall & (DOOR_POSITIVE_X | DOOR_POSITIVE_Z)) !== 0 ? 1 : -1;
		const offsetX = (wallOnX ? wallSign * room.halfExtent[0] : room.openingCenter[0]) - localX;
		const offsetZ = (wallOnX ? room.openingCenter[0] : wallSign * room.halfExtent[1]) - localZ;
		const toWindowLength = Math.hypot(offsetX, offsetZ);
		const towardWindowX = offsetX / Math.max(toWindowLength, 0.001);
		const towardWindowZ = offsetZ / Math.max(toWindowLength, 0.001);
		// 出口へ曲がって窓が背後に回ったら正面へ戻す。浅い仰角で窓枠と水面を同じ画角に収める。
		const alignment = forwardX * towardWindowX + forwardZ * towardWindowZ;
		const weight = 0.86 * lookWeight * smoothstep(Math.min(1, Math.max(0, (alignment + 0.72) / 0.47)));
		forwardX += (towardWindowX - forwardX) * weight;
		forwardZ += (towardWindowZ - forwardZ) * weight;
		const windowPitch = Math.min(0.23, (room.openingCenter[1] - CAMERA_HEIGHT - 0.135) / Math.max(toWindowLength, 0.18));
		pitch += (windowPitch - pitch) * weight;
	}
	const forwardLength = Math.hypot(forwardX, forwardZ);
	return { x, z, forwardX: forwardX / forwardLength, forwardZ: forwardZ / forwardLength, pitch };
}

const implementation: NativeEffectImplementation<typeof definition.paramDefs, never, typeof definition.staticSettingDefs> = {
	async init({ device, resolution, defaultVertexShaderModule, inputs, resources, outputTextures, signal }) {
		const output = outputTextures.get('output')!;
		const level = generatePoolroomsLevel(resources.seed);
		const { rooms, cameraPath } = level;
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
				// ベイク、懐中電灯、水面の集光は描画負荷が変わるので、設定を切り替えたらタイル分割の計測を更新する。
				const flashlight = inputs.flashlightIntensity.value > 0;
				const caustics = inputs.lightIntensity.value > 0 && inputs.causticsStrength.value > 0;
				return { key: Number(lightingBakePending) * 4 + Number(flashlight) * 2 + Number(caustics), workPerPixel: 1 };
			},
			invalidateRenderCache() {
				// ベイクを記録した描画が中断された場合、次の描画で作り直す。
				lightingBakePending = true;
			},
			render({ commandEncoder, time }) {
				const distance = speed > 0 ? (time % (cameraPath.length / speed)) * speed : 0;
				const { x, z, forwardX, forwardZ, pitch } = cameraView(level, distance);
				const pitchNormalization = 1 / Math.hypot(1, pitch);
				const pitchY = pitch * pitchNormalization;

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
