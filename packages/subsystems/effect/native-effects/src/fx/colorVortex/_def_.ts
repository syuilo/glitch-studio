import { defineNativeEffect } from '@gs/subsystems_effect_shared/effect-definition.ts';

export default defineNativeEffect({
	displayName: 'Color Vortex',
	summary: {
		'ja-JP': '画像の色から渦を生み、光沢のある塗料のように巻き込みます。',
		'en-US': 'Turns the input image into glossy, swirling paint, with its colors driving the flow.',
	},
	kind: 'modify',
	dependsOnRenderHistory: true,
	tags: ['liquid', 'simulation', 'temporal', 'interactive'],
	thumbnail: { mode: 'none' },
	staticSettingDefs: {
		simulationQuality: {
			dataType: { kind: 'enum', options: ['Very Low', 'Low', 'Standard', 'High', 'Very High', 'Ultra'] },
			ui: { label: 'Simulation Quality' },
			defaultValue: 'Standard',
		},
		simulationRate: {
			dataType: { kind: 'enum', options: ['30 Hz', '60 Hz', '120 Hz'] },
			ui: { label: 'Simulation Rate' },
			defaultValue: '60 Hz',
		},
		boundaryMode: {
			dataType: { kind: 'enum', options: ['Repeat', 'Closed'] },
			ui: { label: 'Boundary Mode' },
			defaultValue: 'Repeat',
		},
	},
	paramDefs: {
		input: {
			dataType: { kind: 'color' },
			ui: { label: 'Input', control: {} },
			canNode: true,
			defaultValue: [0, 0, 0, 0],
		},
		injectionRate: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Injection Rate', control: { controlType: 'range', min: 0, max: 10, step: 0.01 } },
			defaultValue: 0,
		},
		injectionMask: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Injection Mask', control: { controlType: 'range', min: 0, max: 1, step: 0.01 } },
			canNode: true,
			defaultValue: 0,
		},
		speed: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Speed', control: { controlType: 'range', min: 0, max: 4, step: 0.01 } },
			defaultValue: 1,
		},
		stirring: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Stirring', control: { controlType: 'range', min: 0, max: 4, step: 0.01 } },
			defaultValue: 1,
		},
		pointerStrength: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Pointer Strength', control: { controlType: 'range', min: 0, max: 4, step: 0.01 } },
			defaultValue: 0,
		},
		pointerInjectionStrength: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Pointer Injection Strength', control: { controlType: 'range', min: 0, max: 1, step: 0.01 } },
			defaultValue: 0,
		},
		pointerRadius: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Pointer Radius', control: { controlType: 'range', min: 0.001, max: 0.5, step: 0.001 } },
			defaultValue: 0.05,
		},
		gloss: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Gloss', control: { controlType: 'range', min: 0, max: 4, step: 0.01 } },
			defaultValue: 1,
		},
	},
	primaryInputParameter: 'input',
	resolutionInputParameters: ['input'],
	outputDefs: { output: { dataType: { kind: 'color' } } },
	primaryOutput: 'output',
});
