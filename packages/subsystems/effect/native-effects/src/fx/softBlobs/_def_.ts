import { srgbToLinearSrgb } from '@gs/shared/color-space.ts';
import { defineNativeEffect } from '@gs/subsystems_effect_shared/effect-definition.ts';

const cyan = srgbToLinearSrgb([153 / 255, 211 / 255, 221 / 255, 1]);
const violet = srgbToLinearSrgb([195 / 255, 165 / 255, 242 / 255, 1]);
const coral = srgbToLinearSrgb([1, 156 / 255, 136 / 255, 1]);

export default defineNativeEffect({
	displayName: 'Soft Blobs',
	summary: {
		'ja-JP': '透明な背景に、色と輪郭がゆっくり移ろうにじみを生成します。',
		'en-US': 'Generates drifting patches of color with soft, shifting edges on a transparent background.',
	},
	kind: 'generate',
	tags: ['color', 'gradient', 'temporal'],
	thumbnail: { mode: 'defaultParameters' },
	dependsOnRenderHistory: false,
	paramDefs: {
		blobs: {
			dataType: {
				kind: 'array',
				elementType: {
					kind: 'struct',
					fields: {
						position: { kind: 'vector' },
						radius: { kind: 'scalar' },
						softness: { kind: 'scalar' },
						colorA: { kind: 'color' },
						colorB: { kind: 'color' },
						phase: { kind: 'scalar' },
					},
				},
			},
			ui: {
				label: 'Blobs',
				control: {
					element: {
						defaultExpanded: false,
						fields: {
							position: { label: 'Position', control: { controlType: 'xy', min: -0.5, max: 0.5, step: 0.005 } },
							radius: { label: 'Radius (Reference Ratio)', control: { controlType: 'range', min: 0, max: 0.5, step: 0.001 } },
							softness: { label: 'Softness', control: { controlType: 'range', min: 0, max: 2, step: 0.01 } },
							colorA: { label: 'Color A', control: {} },
							colorB: { label: 'Color B', control: {} },
							phase: { label: 'Phase', isAdvanced: true, control: { controlType: 'angle' } },
						},
					},
				},
			},
			defaultValue: [
				{ position: [-0.22, 0.21], radius: 0.194, softness: 1, colorA: violet, colorB: coral, phase: 0 },
				{ position: [0.21, -0.02], radius: 0.212, softness: 1, colorA: cyan, colorB: violet, phase: 1 / 3 },
				{ position: [-0.20, -0.21], radius: 0.15, softness: 1, colorA: coral, colorB: coral, phase: 2 / 3 },
			],
			element: {
				defaultValue: { position: [0, 0], radius: 0.15, softness: 1, colorA: cyan, colorB: violet, phase: 0 },
				fields: {
					position: { defaultValue: [0, 0] },
					radius: { defaultValue: 0.15 },
					softness: { defaultValue: 1 },
					colorA: { defaultValue: cyan },
					colorB: { defaultValue: violet },
					phase: { defaultValue: 0 },
				},
			},
		},
		sizeReference: { dataType: { kind: 'sizeReference' }, ui: { label: 'Size Reference', isAdvanced: true, control: {} }, defaultValue: 'longSide' },
		time: { dataType: { kind: 'scalar' }, ui: { label: 'Time', control: { controlType: 'number', step: 0.01 } }, defaultValue: 0 },
	},
	primaryInputParameter: null,
	resolutionInputParameters: [],
	outputDefs: { output: { dataType: { kind: 'color' } } },
	primaryOutput: 'output',
});
