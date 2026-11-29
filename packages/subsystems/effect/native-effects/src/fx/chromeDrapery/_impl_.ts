import type { LinearSrgbColor } from '@gs/shared/color-space.ts';
import { createShaderBuffer } from '@gs/shared/gpu/shader-buffer.ts';
import { getSizeReferenceLength } from '@gs/shared/size-reference.ts';
import type { NativeEffectImplementation } from '@gs/subsystems_effect_renderer/effect-instance.ts';
import { createFullscreenEffect } from '../../fullscreen-effect.ts';
import definition from './_def_.ts';
import code, { uniforms as shaderUniforms } from './shader.shader.ts?shader';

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

function getGlintPaletteScale(color: LinearSrgbColor, referenceColor: LinearSrgbColor): [number, number, number] {
	// 周囲の照明から混ざる成分にも色の変更を反映し、黒にした帯の発光が0になるようにする。
	return [color[0] / referenceColor[0], color[1] / referenceColor[1], color[2] / referenceColor[2]];
}

const implementation: NativeEffectImplementation<typeof definition.paramDefs> = {
	init(context) {
		const { device, resolution, inputs } = context;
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
				const warmGlintColor = inputs.warmGlintColor.value;
				const paleGlintColor = inputs.paleGlintColor.value;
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
					sectorColors: [
						inputs.cobaltSectorColor.value, inputs.cyanSectorColor.value, inputs.tealSectorColor.value, inputs.goldSectorColor.value,
						inputs.amberSectorColor.value, inputs.redSectorColor.value, inputs.crimsonSectorColor.value, inputs.violetSectorColor.value,
					],
					goldSpotColor: inputs.goldSpotColor.value,
					cyanSpotColor: inputs.cyanSpotColor.value,
					redSpotColor: inputs.redSpotColor.value,
					silverStripColor: inputs.silverStripColor.value,
					warmGlintColor,
					paleGlintColor,
					warmGlintPaletteScale: getGlintPaletteScale(warmGlintColor, paramDefs.warmGlintColor.defaultValue),
					paleGlintPaletteScale: getGlintPaletteScale(paleGlintColor, paramDefs.paleGlintColor.defaultValue),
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
