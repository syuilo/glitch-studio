import { defineNativeEffect } from '@gs/subsystems_effect_shared/effect-definition.ts';

export default defineNativeEffect({
	displayName: 'Cursor Ripples',
	summary: {
		'ja-JP': 'ポインターの移動やクリックで生じる水面の波を、歪みに使える変位のベクトル場として出力します。',
		'en-US': 'Generates a displacement field from water-like ripples triggered by pointer movement and clicks.',
	},
	kind: 'generate',
	dependsOnRenderHistory: true,
	tags: ['temporal', 'interactive', 'distortion'],
	thumbnail: { mode: 'none' },
	staticSettingDefs: {
		simulationQuality: {
			dataType: { kind: 'enum', options: ['Low', 'Standard', 'High'] },
			ui: { label: 'Simulation Quality' },
			defaultValue: 'Standard',
		},
	},
	paramDefs: {
		reactToClicks: {
			dataType: { kind: 'bool' },
			ui: { label: 'React to Clicks', control: {} },
			defaultValue: true,
		},
		clickIntensity: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Click Intensity', control: { controlType: 'range', min: 0, max: 2, step: 0.01 } },
			defaultValue: 1,
		},
		reactToPointerMovement: {
			dataType: { kind: 'bool' },
			ui: { label: 'React to Pointer Movement', control: {} },
			defaultValue: true,
		},
		pointerMovementIntensity: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Pointer Movement Intensity', control: { controlType: 'range', min: 0, max: 2, step: 0.01 } },
			defaultValue: 1,
		},
		intensity: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Intensity', control: { controlType: 'range', min: 0, max: 20, step: 0.1 } },
			defaultValue: 10,
		},
		decay: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Decay', control: { controlType: 'range', min: 0, max: 20, step: 0.1 } },
			defaultValue: 10,
		},
		radius: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Radius', control: { controlType: 'range', min: 0.015, max: 0.15, step: 0.001 } },
			defaultValue: 0.075,
		},
	},
	ui: {
		parameterLayout: [
			{ type: 'section', id: 'click', label: 'Click', children: ['reactToClicks', 'clickIntensity'] },
			{ type: 'section', id: 'pointerMovement', label: 'Pointer Movement', children: ['reactToPointerMovement', 'pointerMovementIntensity'] },
			{ type: 'section', id: 'wave', label: 'Wave', children: ['intensity', 'decay', 'radius'] },
		],
	},
	primaryInputParameter: null,
	resolutionInputParameters: [],
	outputDefs: {
		output: { label: 'Displacement', dataType: { kind: 'vector' } },
	},
	primaryOutput: 'output',
});
