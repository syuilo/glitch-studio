import { createShaderBuffer } from '@gs/shared/gpu/shader-buffer.ts';
import { getSizeReferenceLength } from '@gs/shared/size-reference.ts';
import type { NativeEffectImplementation } from '@gs/subsystems_effect_renderer/effect-instance.ts';
import { createFullscreenEffect } from '../../fullscreen-effect.ts';
import { bindParameterValues } from '../../multipass.ts';
import definition from './_def_.ts';
import code, { uniforms as shaderUniforms } from './shader.shader.ts?shader';
import { getStudioLightUniforms } from './studio-light-uniforms.ts';

const TAU = 2 * Math.PI;
const FLOW_SPEED = 0.45;
const CAMERA_DISTANCE = 3.6;
const antialiasingSampleCounts = { off: 1, standard: 2, high: 4 };

function rotationFactors(turns: number): [number, number] {
	const radians = (turns % 1) * TAU;
	return [Math.cos(radians), Math.sin(radians)];
}

function limitToRange(value: number, parameter: { ui: { control: { min: number; max: number } } }) {
	const { min, max } = parameter.ui.control;
	return Math.min(max, Math.max(min, value));
}

const implementation: NativeEffectImplementation<typeof definition.paramDefs> = {
	init(context) {
		const { device, resolution, inputs } = context;
		const studioLights = bindParameterValues({
			colorSectors: inputs.colorSectors, spotHighlights: inputs.spotHighlights, stripHighlights: inputs.stripHighlights,
		});
		const uniformValues = createShaderBuffer(shaderUniforms.uniforms);
		const uniformBuffer = device.createBuffer({ size: uniformValues.arrayBuffer.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		const uniformLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }] });
		const uniformGroup = device.createBindGroup({ layout: uniformLayout, entries: [{ binding: 0, resource: { buffer: uniformBuffer } }] });
		uniformValues.set({ resolution: [resolution.width, resolution.height] });

		return createFullscreenEffect(context, {
			code,
			schema: {},
			inputs,
			internalLayouts: [uniformLayout],
			bindResources(pass) {
				const { paramDefs } = definition;
				const foldSpacing = limitToRange(inputs.foldSpacing.value, paramDefs.foldSpacing);
				const foldAmplitude = 0.70 * limitToRange(inputs.foldDepth.value, paramDefs.foldDepth);
				const yaw = limitToRange(inputs.cameraTilt.value, paramDefs.cameraTilt) * TAU;
				const pitch = -yaw * 0.55;
				const zoom = limitToRange(inputs.zoom.value, paramDefs.zoom);
				const framingLength = getSizeReferenceLength(inputs.sizeReference.value, resolution) * zoom;
				uniformValues.set({
					// 位相速度はすべて0.01の整数倍。共通周期で折り返して、長時間でもf32の位相精度を保つ。
					flowTime: (inputs.time.value * FLOW_SPEED) % (100 * TAU),
					foldRotation: rotationFactors(inputs.foldAngle.value),
					foldFrequency: 1.52 / foldSpacing,
					foldAmplitude,
					// ひだの間隔を狭めると場の空間変化が速くなるため、レイの前進量を抑える。
					marchStepScale: Math.min(1, foldSpacing),
					cameraOrigin: [
						Math.sin(yaw) * CAMERA_DISTANCE,
						Math.sin(pitch) * CAMERA_DISTANCE,
						Math.cos(yaw) * Math.cos(pitch) * CAMERA_DISTANCE,
					],
					inverseFramingLength: 1 / framingLength,
					// スタジオの回転を、照明を引く座標への逆回転として適用する。
					studioRotation: rotationFactors(-inputs.studioRotation.value),
					...getStudioLightUniforms(studioLights),
					roughness: limitToRange(inputs.roughness.value, paramDefs.roughness),
					iridescence: limitToRange(inputs.iridescence.value, paramDefs.iridescence),
					exposureMultiplier: 2 ** limitToRange(inputs.exposure.value, paramDefs.exposure),
					toneMapStudio: Number(inputs.toneMapping.value === 'studio'),
					sampleCount: antialiasingSampleCounts[inputs.quality.value],
				});
				device.queue.writeBuffer(uniformBuffer, 0, uniformValues.arrayBuffer);
				pass.setBindGroup(0, uniformGroup);
			},
			disposeResources() {
				uniformBuffer.destroy();
			},
		});
	},
};

export default implementation;
