import colorSpace from '@gs/shared/gpu/color-space.wgsl?raw';
import shader from './shader.wgsl?raw';
import { MAXIMUM_COLOR_SECTORS, MAXIMUM_SPOT_HIGHLIGHTS, MAXIMUM_STRIP_HIGHLIGHTS } from './studio-light-settings.ts';

export default colorSpace + `
const MAXIMUM_COLOR_SECTORS = ${MAXIMUM_COLOR_SECTORS}u;
const MAXIMUM_SPOT_HIGHLIGHTS = ${MAXIMUM_SPOT_HIGHLIGHTS}u;
const MAXIMUM_STRIP_HIGHLIGHTS = ${MAXIMUM_STRIP_HIGHLIGHTS}u;
` + shader;
