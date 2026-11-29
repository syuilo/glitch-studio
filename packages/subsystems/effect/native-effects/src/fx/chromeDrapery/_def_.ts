import type { LinearSrgbColor } from '@gs/shared/color-space.ts';
import { defineNativeEffect } from '@gs/subsystems_effect_shared/effect-definition.ts';

const TAU = 2 * Math.PI;

function defineLightColor(label: string, defaultValue: LinearSrgbColor) {
	return { dataType: { kind: 'color' as const }, ui: { label, control: {} }, defaultValue };
}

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
		cobaltSectorColor: defineLightColor('Cobalt Sector', [0.02, 0.48, 3.45, 1]),
		cyanSectorColor: defineLightColor('Cyan Sector', [0.00, 2.55, 4.10, 1]),
		tealSectorColor: defineLightColor('Teal Sector', [0.00, 2.15, 3.10, 1]),
		goldSectorColor: defineLightColor('Gold Sector', [5.06, 1.705, 0.044, 1]),
		amberSectorColor: defineLightColor('Amber Sector', [4.40, 2.255, 0.066, 1]),
		redSectorColor: defineLightColor('Red Sector', [4.20, 0.06, 0.14, 1]),
		crimsonSectorColor: defineLightColor('Crimson Sector', [4.80, 0.10, 0.16, 1]),
		violetSectorColor: defineLightColor('Violet Sector', [0.60, 0.08, 2.95, 1]),
		goldSpotColor: defineLightColor('Gold Spot', [7.50, 4.80, 0.65, 1]),
		cyanSpotColor: defineLightColor('Cyan Spot', [0.25, 3.40, 4.80, 1]),
		redSpotColor: defineLightColor('Red Spot', [4.80, 0.18, 0.22, 1]),
		silverStripColor: defineLightColor('Silver Strip', [1.10, 1.65, 2.75, 1]),
		warmGlintColor: defineLightColor('Warm Glint', [1.00, 0.72, 0.22, 1]),
		paleGlintColor: defineLightColor('Pale Glint', [0.95, 0.82, 0.45, 1]),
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
			{ type: 'section', id: 'shading', label: 'Shading', children: [
				'studioRotation', 'roughness', 'iridescence',
				{ type: 'section', id: 'studioColors', label: 'Studio Colors', defaultExpanded: false, children: [
					{ type: 'section', id: 'colorSectors', label: 'Color Sectors', children: [
						'cobaltSectorColor', 'cyanSectorColor', 'tealSectorColor', 'goldSectorColor',
						'amberSectorColor', 'redSectorColor', 'crimsonSectorColor', 'violetSectorColor',
					] },
					{ type: 'section', id: 'spotHighlights', label: 'Spot Highlights', children: ['goldSpotColor', 'cyanSpotColor', 'redSpotColor'] },
					{ type: 'section', id: 'stripHighlights', label: 'Strip Highlights', children: ['silverStripColor', 'warmGlintColor', 'paleGlintColor'] },
				] },
			] },
			{ type: 'section', id: 'output', label: 'Output', children: ['exposure', 'toneMapping', 'quality'] },
		],
	},
	primaryInputParameter: null,
	resolutionInputParameters: [],
	outputDefs: { output: { dataType: { kind: 'color' }, label: 'Color' } },
	primaryOutput: 'output',
});
