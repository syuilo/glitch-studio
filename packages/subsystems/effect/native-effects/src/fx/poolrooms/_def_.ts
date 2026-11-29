import { defineNativeEffect } from '@gs/subsystems_effect_shared/effect-definition.ts';

export default defineNativeEffect({
	displayName: 'Poolrooms',
	summary: {
		'ja-JP': '静かな水面と差し込む光のある、白いタイル張りの部屋や通路を巡る映像を生成します。',
		'en-US': 'Wanders through tiled rooms and corridors with rippling pools and shafts of light.',
	},
	kind: 'generate',
	dependsOnRenderHistory: false,
	tags: ['3d', 'liquid', 'light'],
	canHaveLongRunningRenderPass: true,
	thumbnail: { mode: 'defaultParameters' },
	staticSettingDefs: {
		seed: { dataType: { kind: 'scalar' }, ui: { label: 'Seed' }, defaultValue: 0 },
		cameraSpeed: { dataType: { kind: 'scalar' }, ui: { label: 'Camera Speed' }, defaultValue: 0.18 },
	},
	paramDefs: {
		fieldOfView: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Field of View (Long Side)', control: { controlType: 'angle' } },
			defaultValue: 0.235,
		},
		lightIntensity: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Light Intensity', control: { controlType: 'range', min: 0, max: 3, step: 0.01 } },
			defaultValue: 1,
		},
		flashlightIntensity: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Flashlight Intensity', control: { controlType: 'range', min: 0, max: 4, step: 0.01 } },
			defaultValue: 0,
		},
		flashlightSourceSize: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Flashlight Source Size', control: { controlType: 'range', min: 0, max: 1, step: 0.01 } },
			defaultValue: 0,
		},
		tileGloss: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Tile Gloss', control: { controlType: 'range', min: 0, max: 1, step: 0.01 } },
			defaultValue: 0.75,
		},
		causticsStrength: {
			dataType: { kind: 'scalar' },
			ui: { label: 'Caustics Strength', control: { controlType: 'range', min: 0, max: 3, step: 0.01 } },
			defaultValue: 1,
		},
	},
	primaryInputParameter: null,
	resolutionInputParameters: [],
	outputDefs: { output: { dataType: { kind: 'color' } } },
	primaryOutput: 'output',
});
