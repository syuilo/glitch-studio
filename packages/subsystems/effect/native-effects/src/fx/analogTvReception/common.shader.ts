import colorSpace from '@gs/shared/gpu/color-space.wgsl?raw';
import common from './common.wgsl?raw';
import { activeLines, activeSamples, fieldSamples, rasterLines, filterRadius, samplesPerLine, transmitPrefix, transmitSamples } from './signal.ts';
import { pulseSlotsPerLine, pulseTailSamples } from './propagation.ts';

export default `
const LINE = ${samplesPerLine}i;
const LINES = ${rasterLines}i;
const ACTIVE_LINES = ${activeLines}i;
const ACTIVE_SAMPLES = ${activeSamples}i;
const RADIUS = ${filterRadius}i;
const FIELD_SAMPLES = ${fieldSamples}i;
const TX_PREFIX = ${transmitPrefix}i;
const TX_SAMPLES = ${transmitSamples}i;
const PULSE_SLOTS = ${pulseSlotsPerLine}i;
const PULSE_TAIL = ${pulseTailSamples}.0;
${colorSpace}
${common}`;
