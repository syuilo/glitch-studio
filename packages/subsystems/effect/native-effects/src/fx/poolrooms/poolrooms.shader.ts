import code from './poolrooms.wgsl?raw';
import indirectLight from './indirect-light.wgsl?raw';
import { DOOR_NEGATIVE_X, DOOR_NEGATIVE_Z, DOOR_POSITIVE_X, DOOR_POSITIVE_Z, GRID_SIZE, PROBES_PER_ROOM } from './level.ts';

export default [
	'const GRID_SIZE = ' + GRID_SIZE + 'i;',
	'const ROOM_COUNT = ' + GRID_SIZE ** 2 + ';',
	'const PROBES_PER_ROOM = ' + PROBES_PER_ROOM + 'u;',
	'const DOOR_POSITIVE_X = ' + DOOR_POSITIVE_X + 'u;',
	'const DOOR_NEGATIVE_X = ' + DOOR_NEGATIVE_X + 'u;',
	'const DOOR_POSITIVE_Z = ' + DOOR_POSITIVE_Z + 'u;',
	'const DOOR_NEGATIVE_Z = ' + DOOR_NEGATIVE_Z + 'u;',
	code,
	indirectLight,
].join('\n');
