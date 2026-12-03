import colorSpace from '@gs/shared/gpu/color-space.wgsl?raw';
import common from './common.wgsl?raw';
import { activeLines, activeSamples, rasterLines, filterRadius, samplesPerLine } from './signal.ts';

export default `
const LINE = ${samplesPerLine}i;
const LINES = ${rasterLines}i;
const ACTIVE_LINES = ${activeLines}i;
const ACTIVE_SAMPLES = ${activeSamples}i;
const RADIUS = ${filterRadius}i;
${colorSpace}
${common}`;
