import { defineNativeEffect } from '@gs/subsystems_effect_shared/effect-definition.ts';
import {
	DEFAULT_COLOR_SECTORS, DEFAULT_SPOT_HIGHLIGHTS, DEFAULT_STRIP_HIGHLIGHTS,
	MAXIMUM_COLOR_SECTORS, MAXIMUM_SPOT_HIGHLIGHTS, MAXIMUM_STRIP_HIGHLIGHTS,
	MINIMUM_SPOT_SPREAD, MAXIMUM_SPOT_SPREAD, MINIMUM_STRIP_WIDTH, MINIMUM_STRIP_LENGTH, STRIP_PROFILES,
	type StudioColorSector, type StudioSpotHighlight, type StudioStripHighlight,
} from './studio-light-settings.ts';

const TAU = 2 * Math.PI;

const lightDataFields = {
	azimuth: { kind: 'scalar' }, elevation: { kind: 'scalar' }, color: { kind: 'color' }, intensity: { kind: 'scalar' },
} as const;
const angleControl = { controlType: 'angle', step: 1 / 360 } as const;
const lightUiFields = {
	azimuth: { label: 'Azimuth', control: angleControl },
	elevation: { label: 'Elevation (turns)', control: { controlType: 'range', min: -0.25, max: 0.25, step: 1 / 360 } },
	color: { label: 'Color', control: {} },
	intensity: { label: 'Intensity', control: { controlType: 'number', min: 0, step: 0.05 } },
} as const;
const newColorSector: StudioColorSector = { azimuth: 0, elevation: 0, color: [1, 1, 1, 1], intensity: 1 };
const newSpotHighlight: StudioSpotHighlight = { ...newColorSector, spread: 1 / 18, crestEmphasis: 0.55 };
const newStripHighlight: StudioStripHighlight = { ...newColorSector, profile: 'softbox', roll: 0, width: 0.08, length: 0.86 };
const lightFieldDefaults = {
	azimuth: { defaultValue: newColorSector.azimuth },
	elevation: { defaultValue: newColorSector.elevation },
	color: { defaultValue: newColorSector.color },
	intensity: { defaultValue: newColorSector.intensity },
};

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
		colorSectors: {
			dataType: { kind: 'array', elementType: { kind: 'struct', fields: lightDataFields } },
			ui: { label: 'Color Sectors', control: { element: { defaultExpanded: false, fields: lightUiFields } } },
			maxElements: MAXIMUM_COLOR_SECTORS,
			defaultValue: DEFAULT_COLOR_SECTORS,
			element: { defaultValue: newColorSector, fields: lightFieldDefaults },
		},
		spotHighlights: {
			dataType: { kind: 'array', elementType: { kind: 'struct', fields: {
				...lightDataFields, spread: { kind: 'scalar' }, crestEmphasis: { kind: 'scalar' },
			} } },
			ui: { label: 'Spot Highlights', control: { element: { defaultExpanded: false, fields: {
				...lightUiFields,
				spread: { label: 'Spread (turns)', control: { controlType: 'range', min: MINIMUM_SPOT_SPREAD, max: MAXIMUM_SPOT_SPREAD, step: 1 / 360 } },
				crestEmphasis: { label: 'Crest Emphasis', isAdvanced: true, control: { controlType: 'range', min: 0, max: 1, step: 0.01 } },
			} } } },
			maxElements: MAXIMUM_SPOT_HIGHLIGHTS,
			defaultValue: DEFAULT_SPOT_HIGHLIGHTS,
			element: { defaultValue: newSpotHighlight, fields: {
				...lightFieldDefaults,
				spread: { defaultValue: newSpotHighlight.spread },
				crestEmphasis: { defaultValue: newSpotHighlight.crestEmphasis },
			} },
		},
		stripHighlights: {
			dataType: { kind: 'array', elementType: { kind: 'struct', fields: {
				...lightDataFields, profile: { kind: 'enum', options: STRIP_PROFILES },
				roll: { kind: 'scalar' }, width: { kind: 'scalar' }, length: { kind: 'scalar' },
			} } },
			ui: { label: 'Strip Highlights', control: { element: { defaultExpanded: false, fields: {
				...lightUiFields,
				profile: { label: 'Profile', control: { labels: { softbox: 'Softbox', glint: 'Glint', fineGlint: 'Fine Glint' } } },
				roll: { label: 'Roll', control: angleControl },
				width: { label: 'Width', control: { controlType: 'range', min: MINIMUM_STRIP_WIDTH, max: 1, step: 0.001 } },
				length: { label: 'Length', control: { controlType: 'range', min: MINIMUM_STRIP_LENGTH, max: 1, step: 0.01 } },
			} } } },
			maxElements: MAXIMUM_STRIP_HIGHLIGHTS,
			defaultValue: DEFAULT_STRIP_HIGHLIGHTS,
			element: { defaultValue: newStripHighlight, fields: {
				...lightFieldDefaults,
				profile: { defaultValue: newStripHighlight.profile },
				roll: { defaultValue: newStripHighlight.roll },
				width: { defaultValue: newStripHighlight.width },
				length: { defaultValue: newStripHighlight.length },
			} },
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
			{ type: 'section', id: 'shading', label: 'Shading', children: [
				'studioRotation', 'roughness', 'iridescence',
				{ type: 'section', id: 'studioLights', label: 'Studio Lights', defaultExpanded: false, children: ['colorSectors', 'spotHighlights', 'stripHighlights'] },
			] },
			{ type: 'section', id: 'output', label: 'Output', children: ['exposure', 'toneMapping', 'quality'] },
		],
	},
	primaryInputParameter: null,
	resolutionInputParameters: [],
	outputDefs: { output: { dataType: { kind: 'color' }, label: 'Color' } },
	primaryOutput: 'output',
});
