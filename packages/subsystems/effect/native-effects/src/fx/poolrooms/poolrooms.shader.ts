import code from './poolrooms.wgsl?raw';
import daylight from './daylight.wgsl?raw';
import reflectedCaustics from './reflected-caustics.wgsl?raw';
import indirectLight from './indirect-light.wgsl?raw';
import {
	BRIDGE_ALONG_X, BRIDGE_ALONG_Z, COLUMN_HALL, COLUMN_SPACING,
	DOOR_NEGATIVE_X, DOOR_NEGATIVE_Z, DOOR_POSITIVE_X, DOOR_POSITIVE_Z, GRID_SIZE, PROBES_PER_ROOM,
} from './level.ts';

export default [
	'const GRID_SIZE = ' + GRID_SIZE + 'i;',
	'const ROOM_COUNT = ' + GRID_SIZE ** 2 + ';',
	'const PROBES_PER_ROOM = ' + PROBES_PER_ROOM + 'u;',
	'const DOOR_POSITIVE_X = ' + DOOR_POSITIVE_X + 'u;',
	'const DOOR_NEGATIVE_X = ' + DOOR_NEGATIVE_X + 'u;',
	'const DOOR_POSITIVE_Z = ' + DOOR_POSITIVE_Z + 'u;',
	'const DOOR_NEGATIVE_Z = ' + DOOR_NEGATIVE_Z + 'u;',
	'const COLUMN_HALL = ' + COLUMN_HALL + 'u;',
	'const COLUMN_SPACING = ' + COLUMN_SPACING + ';',
	'const BRIDGE_ALONG_X = ' + BRIDGE_ALONG_X + 'u;',
	'const BRIDGE_ALONG_Z = ' + BRIDGE_ALONG_Z + 'u;',
	code,
	daylight,
	reflectedCaustics,
	indirectLight,
].join('\n');
