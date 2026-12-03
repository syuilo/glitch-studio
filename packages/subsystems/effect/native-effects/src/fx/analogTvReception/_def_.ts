import { defineNativeEffect } from '@gs/subsystems_effect_shared/effect-definition.ts';

export default defineNativeEffect({
	displayName: 'Analog TV Reception',
	summary: {
		'ja-JP': '地上アナログテレビの砂嵐、別局の混信、移動体の反射によるゴースト、電気機器のパルス雑音を再現します。',
		'en-US': 'Simulates NTSC-J reception with snow, co-channel interference, moving ghosts, and electrical impulse noise.',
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
		interferingInput: {
			dataType: { kind: 'color' }, ui: { label: 'Interfering Input', control: {} }, canNode: true, defaultValue: [0, 0, 0, 1],
		},
		interferingLevel: {
			dataType: { kind: 'scalar' }, ui: { label: 'Station Level (dBc)', control: { controlType: 'range', min: -80, max: 12, step: 0.5 } }, defaultValue: -80,
		},
		carrierOffset: {
			dataType: { kind: 'scalar' }, ui: { label: 'Carrier Offset (Hz)', control: { controlType: 'number', min: -50000, max: 50000, step: 1 } }, defaultValue: 1000,
		},
		scanClockOffset: {
			dataType: { kind: 'scalar' }, ui: { label: 'Scan Clock Offset (ppm)', control: { controlType: 'range', min: -500, max: 500, step: 1 } }, defaultValue: 50,
		},
		movingReflectionLevel: {
			dataType: { kind: 'scalar' }, ui: { label: 'Peak Reflection (dBc)', control: { controlType: 'range', min: -80, max: 0, step: 0.5 } }, defaultValue: -80,
		},
		passTime: {
			dataType: { kind: 'scalar' }, ui: { label: 'Closest Approach Time (s)', control: { controlType: 'number', step: 0.1 } }, defaultValue: 2,
		},
		reflectorSpeed: {
			dataType: { kind: 'scalar' }, ui: { label: 'Speed (m/s)', control: { controlType: 'range', min: 0, max: 400, step: 1 } }, defaultValue: 100,
		},
		closestDistance: {
			dataType: { kind: 'scalar' }, ui: { label: 'Closest Distance (m)', control: { controlType: 'range', min: 5, max: 3000, step: 1, logarithmic: true } }, defaultValue: 150,
		},
		visionCarrier: {
			dataType: { kind: 'scalar' }, ui: { label: 'Vision Carrier (MHz)', control: { controlType: 'range', min: 90, max: 800, step: 0.5 } }, defaultValue: 600,
		},
		impulseRate: {
			dataType: { kind: 'scalar' }, ui: { label: 'Pulse Rate (/s)', control: { controlType: 'range', min: 0, max: 20000, step: 1 } }, defaultValue: 0,
		},
		impulseLevel: {
			dataType: { kind: 'scalar' }, ui: { label: 'Pulse Peak (dBc)', control: { controlType: 'range', min: -40, max: 40, step: 0.5 } }, defaultValue: 12,
		},
		impulseRegularity: {
			dataType: { kind: 'scalar' }, ui: { label: 'Regularity', control: { controlType: 'range', min: 0, max: 1, step: 0.01 } }, defaultValue: 0.5,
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
	ui: {
		parameterLayout: [
			'input', 'time', 'seed', 'backgroundColor',
			{ type: 'section', id: 'receiver', label: 'Receiver', children: ['carrierToNoise', 'separation', 'horizontalBandwidth'] },
			{ type: 'section', id: 'reflection', label: 'Static Reflection', children: ['reflectionLevel', 'reflectionDelay', 'reflectionPhase'] },
			{ type: 'section', id: 'coChannel', label: 'Co-channel Station', defaultExpanded: false, children: ['interferingInput', 'interferingLevel', 'carrierOffset', 'scanClockOffset'] },
			{ type: 'section', id: 'movingReflection', label: 'Moving Reflector', defaultExpanded: false, children: ['movingReflectionLevel', 'passTime', 'reflectorSpeed', 'closestDistance', 'visionCarrier'] },
			{ type: 'section', id: 'impulses', label: 'Impulse Noise', defaultExpanded: false, children: ['impulseRate', 'impulseLevel', 'impulseRegularity'] },
		],
	},
	primaryInputParameter: 'input',
	resolutionInputParameters: ['input'],
	outputDefs: { output: { dataType: { kind: 'color' } } },
	primaryOutput: 'output',
});
