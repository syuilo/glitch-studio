import { defineNativeEffect } from '@gs/subsystems_effect_shared/effect-definition.ts';

export const MAX_RANDOM_DROP_RATE = 30;

export default defineNativeEffect({
	displayName: 'Interactive Ripples Simulation',
	summary: {
		'ja-JP': 'ポインターの移動・クリックやランダムな位置から水面の波を起こし、歪みに使える変位のベクトル場として出力します。',
		'en-US': 'Generates a displacement field from water-like ripples triggered by pointer input or emitted at random positions.',
	},
	kind: 'generate',
	dependsOnRenderHistory: true,
	tags: ['simulation', 'interactive', 'distortion'],
	thumbnail: { mode: 'none' },
	staticSettingDefs: {
		simulationQuality: {
			dataType: { kind: 'enum', options: ['Low', 'Standard', 'High'] },
			ui: { label: 'Simulation Quality' },
			defaultValue: 'Standard',
		},
	},
	paramDefs: {
		enableClickDrop: {
			dataType: { kind: 'bool' },
			ui: { label: 'Enable Click Drop', control: {} },
			defaultValue: true,
		},
		clickDropIntensity: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Click Drop Intensity', control: { controlType: 'range', min: 0, max: 2, step: 0.01 } },
			defaultValue: 2,
		},
		enablePointerTrail: {
			dataType: { kind: 'bool' },
			ui: { label: 'Enable Pointer Trail', control: {} },
			defaultValue: true,
		},
		pointerTrailIntensity: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Pointer Trail Intensity', control: { controlType: 'range', min: 0, max: 2, step: 0.01 } },
			defaultValue: 1,
		},
		enableRandomDrops: {
			dataType: { kind: 'bool' },
			ui: { label: 'Enable Random Drops', control: {} },
			defaultValue: false,
		},
		randomDropIntensity: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Random Drop Intensity', control: { controlType: 'range', min: 0, max: 2, step: 0.01 } },
			defaultValue: 0.5,
		},
		randomDropIntensityVariation: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Random Drop Intensity Variation', control: { controlType: 'range', min: 0, max: 1, step: 0.01 } },
			defaultValue: 0.5,
		},
		randomDropRate: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Random Drop Rate', control: { controlType: 'range', min: 0, max: MAX_RANDOM_DROP_RATE, step: 0.1 } },
			defaultValue: 15,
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
			{ type: 'section', id: 'clickDrop', label: 'Click Drop', children: ['enableClickDrop', 'clickDropIntensity'] },
			{ type: 'section', id: 'pointerTrail', label: 'Pointer Trail', children: ['enablePointerTrail', 'pointerTrailIntensity'] },
			{ type: 'section', id: 'randomDrops', label: 'Random Drops', children: ['enableRandomDrops', 'randomDropIntensity', 'randomDropIntensityVariation', 'randomDropRate'] },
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
