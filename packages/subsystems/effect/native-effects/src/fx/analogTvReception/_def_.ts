import { defineNativeEffect } from '@gs/subsystems_effect_shared/effect-definition.ts';

export default defineNativeEffect({
	displayName: 'Analog TV Reception',
	summary: {
		'ja-JP': '地上アナログテレビの電波を送受信し、弱電界の砂嵐、反射によるゴースト、受像機の同期や色の乱れを再現します。',
		'en-US': 'Simulates NTSC-J broadcast reception, including weak-signal snow, multipath ghosts, and loss of horizontal or color lock.',
	},
	kind: 'modify',
	dependsOnRenderHistory: false,
	tags: ['glitch', 'simulation', 'distortion', 'color'],
	thumbnail: { mode: 'customParameters', params: { carrierToNoise: 22, reflectionLevel: -9, reflectionDelay: 3.5, reflectionPhase: 0.12 } },
	paramDefs: {
		input: {
			dataType: { kind: 'color' }, ui: { label: 'Input', control: {} }, canNode: true, defaultValue: [0, 0, 0, 0],
		},
		carrierToNoise: {
			dataType: { kind: 'scalar' }, ui: { label: 'Carrier / Noise (dB)', control: { controlType: 'range', min: -20, max: 80, step: 0.5 } }, defaultValue: 32,
		},
		reflectionLevel: {
			dataType: { kind: 'scalar' }, ui: { label: 'Reflection Level (dBc)', control: { controlType: 'range', min: -80, max: 0, step: 0.5 } }, defaultValue: -15,
		},
		reflectionDelay: {
			dataType: { kind: 'scalar' }, ui: { label: 'Reflection Delay (µs)', control: { controlType: 'range', min: 0, max: 80, step: 0.05 } }, defaultValue: 2,
		},
		reflectionPhase: {
			dataType: { kind: 'scalar' }, ui: { label: 'Reflection Phase', control: { controlType: 'angle' } }, defaultValue: 0,
		},
		separation: {
			dataType: { kind: 'enum', options: ['notch', 'comb'] },
			ui: { label: 'Y/C Separation', control: { labels: { notch: 'Chroma Trap', comb: '1H Comb' } } }, defaultValue: 'comb',
		},
		horizontalBandwidth: {
			dataType: { kind: 'scalar' }, ui: { label: 'Horizontal Lock Bandwidth (Hz)', control: { controlType: 'range', min: 20, max: 2000, step: 1, logarithmic: true } }, defaultValue: 260,
		},
		time: {
			dataType: { kind: 'scalar' }, ui: { label: 'Time (s)', control: { controlType: 'number', step: 0.01 } }, defaultValue: 0,
		},
		seed: {
			dataType: { kind: 'scalar' }, ui: { label: 'Seed', control: { controlType: 'seed' } }, defaultValue: 0,
		},
		backgroundColor: {
			dataType: { kind: 'color' }, ui: { label: 'Background Color', control: {} }, defaultValue: [0, 0, 0, 1],
		},
	},
	primaryInputParameter: 'input',
	resolutionInputParameters: ['input'],
	outputDefs: { output: { dataType: { kind: 'color' } } },
	primaryOutput: 'output',
});
