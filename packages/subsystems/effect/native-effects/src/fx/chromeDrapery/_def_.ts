import { defineNativeEffect } from '@gs/subsystems_effect_shared/effect-definition.ts';

const TAU = 2 * Math.PI;

export default defineNativeEffect({
	displayName: 'Chrome Drapery',
	summary: {
		'ja-JP': '虹色のスタジオ照明を映し込む、クロームのような立体的なひだを生成します。',
		'en-US': 'Generates flowing three-dimensional chrome folds that reflect iridescent studio lighting.',
	},
	kind: 'generate',
	dependsOnRenderHistory: false,
	tags: ['3d', 'liquid'],
	thumbnail: { mode: 'defaultParameters' },
	paramDefs: {
		foldSpacing: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Fold Spacing', control: { controlType: 'range', min: 0.65, max: 2, step: 0.01 } },
			defaultValue: 1,
		},
		foldDepth: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Fold Depth', control: { controlType: 'range', min: 0, max: 1.5, step: 0.01 } },
			defaultValue: 1,
		},
		foldAngle: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Fold Angle', control: { controlType: 'angle', step: 1 / 360 } },
			defaultValue: 0.46 / TAU,
		},
		time: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Time', control: { controlType: 'number', step: 0.01 } },
			defaultValue: 0,
		},
		cameraTilt: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Camera Tilt (turns)', control: { controlType: 'range', min: -0.125, max: 0.125, step: 0.001 } },
			defaultValue: -0.39 / TAU,
		},
		zoom: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Zoom', control: { controlType: 'range', min: 0.5, max: 3, step: 0.01 } },
			defaultValue: 1,
		},
		sizeReference: {
			dataType: { kind: 'sizeReference' },
			ui: { label: 'Size Reference', isAdvanced: true, control: {} },
			defaultValue: 'longSide',
		},
		studioRotation: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Studio Rotation', control: { controlType: 'angle', step: 1 / 360 } },
			defaultValue: 1.4 / TAU,
		},
		roughness: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Roughness', control: { controlType: 'range', min: 0, max: 0.92, step: 0.01 } },
			defaultValue: 0.07,
		},
		iridescence: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Iridescence', control: { controlType: 'range', min: 0, max: 1, step: 0.01 } },
			defaultValue: 0.28,
		},
		exposure: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Exposure (EV)', control: { controlType: 'range', min: -8, max: 8, step: 0.1 } },
			defaultValue: Math.log2(0.70),
		},
		toneMapping: {
			dataType: { kind: 'enum', options: ['studio', 'hdr'] },
			ui: { label: 'Tone Mapping', control: { labels: { studio: 'Studio', hdr: 'HDR' } } },
			defaultValue: 'studio',
		},
		quality: {
			dataType: { kind: 'enum', options: ['off', 'standard', 'high'] },
			ui: { label: 'Antialiasing', control: { labels: { off: 'Off', standard: '2 Samples', high: '4 Samples' } } },
			defaultValue: 'standard',
		},
	},
	ui: {
		parameterLayout: [
			{ type: 'section', id: 'folds', label: 'Folds', children: ['foldSpacing', 'foldDepth', 'foldAngle', 'time'] },
			{ type: 'section', id: 'camera', label: 'Camera', children: ['cameraTilt', 'zoom', 'sizeReference'] },
			{ type: 'section', id: 'shading', label: 'Shading', children: ['studioRotation', 'roughness', 'iridescence'] },
			{ type: 'section', id: 'output', label: 'Output', children: ['exposure', 'toneMapping', 'quality'] },
		],
	},
	primaryInputParameter: null,
	resolutionInputParameters: [],
	outputDefs: { output: { dataType: { kind: 'color' }, label: 'Color' } },
	primaryOutput: 'output',
});
