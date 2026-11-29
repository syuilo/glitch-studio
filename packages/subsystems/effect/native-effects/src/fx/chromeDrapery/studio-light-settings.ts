import type { LinearSrgbColor } from '@gs/shared/color-space.ts';

export const MAXIMUM_COLOR_SECTORS = 16;
export const MAXIMUM_SPOT_HIGHLIGHTS = 8;
export const MAXIMUM_STRIP_HIGHLIGHTS = 8;
export const MINIMUM_SPOT_SPREAD = 1 / 360;
export const MAXIMUM_SPOT_SPREAD = 89 / 360;
export const MINIMUM_STRIP_WIDTH = 0.001;
export const MINIMUM_STRIP_LENGTH = 0.01;
export const STRIP_PROFILES = ['softbox', 'glint', 'fineGlint'] as const;

const TAU = 2 * Math.PI;

export type StudioDirection = [number, number, number];
type StudioAngles = { azimuth: number; elevation: number };
export type StudioColorSector = StudioAngles & { color: LinearSrgbColor; intensity: number };
export type StudioSpotHighlight = StudioColorSector & { spread: number; crestEmphasis: number };
export type StudioStripHighlight = StudioColorSector & {
	profile: typeof STRIP_PROFILES[number];
	roll: number;
	width: number;
	length: number;
};

function directionAngles([x, y, z]: StudioDirection): StudioAngles {
	return { azimuth: Math.atan2(x, z) / TAU, elevation: Math.atan2(y, Math.hypot(x, z)) / TAU };
}

export function studioSphericalFactors(azimuth: number, elevation: number) {
	const azimuthRadians = (azimuth % 1) * TAU;
	const elevationRadians = Math.max(-0.25, Math.min(0.25, elevation)) * TAU;
	return {
		sinAzimuth: Math.sin(azimuthRadians), cosAzimuth: Math.cos(azimuthRadians),
		sinElevation: Math.sin(elevationRadians), cosElevation: Math.cos(elevationRadians),
	};
}

export function studioTangentAxes(azimuth: number, elevation: number): { right: StudioDirection; up: StudioDirection } {
	const { sinAzimuth, cosAzimuth, sinElevation, cosElevation } = studioSphericalFactors(azimuth, elevation);
	return {
		right: [cosAzimuth, 0, -sinAzimuth],
		up: [-sinAzimuth * sinElevation, cosElevation, -cosAzimuth * sinElevation],
	};
}

function dot(left: StudioDirection, right: StudioDirection) {
	return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
}

function normalize([x, y, z]: StudioDirection): StudioDirection {
	const magnitude = Math.hypot(x, y, z);
	return [x / magnitude, y / magnitude, z / magnitude];
}

function colorSector(direction: StudioDirection, color: LinearSrgbColor): StudioColorSector {
	return { ...directionAngles(direction), color, intensity: 1 };
}

function spotHighlight(direction: StudioDirection, color: LinearSrgbColor, intensity: number, exponent: number, crestEmphasis: number): StudioSpotHighlight {
	// UIのSpreadは粗さを加える前に光量が半分になる角度。
	const spread = Math.acos(0.5 ** (1 / exponent)) / TAU;
	return { ...directionAngles(direction), color, intensity, spread, crestEmphasis };
}

function stripProfile(profile: StudioStripHighlight['profile'], normalDirection: StudioDirection, lengthDirection: StudioDirection,
	color: LinearSrgbColor, intensity: number, width: number, length: number, paletteMix: number) {
	const [nx, ny, nz] = normalize(normalDirection);
	const [lx, ly, lz] = normalize(lengthDirection);
	const angles = directionAngles([ny * lz - nz * ly, nz * lx - nx * lz, nx * ly - ny * lx]);
	const { right, up } = studioTangentAxes(angles.azimuth, angles.elevation);
	const normal: StudioDirection = [nx, ny, nz];
	// 帯の縦横の軸は斜交する。Rollで帯を回しても、プロファイル固有の形を保つ。
	const axisSkew = dot(normal, [lx, ly, lz]);
	const roll = Math.atan2(dot(normal, up), dot(normal, right)) / TAU;
	const defaultLight: StudioStripHighlight = { ...angles, profile, roll, color, intensity, width, length };
	return { defaultLight, axisSkew, paletteMix };
}

export const STRIP_PROFILE_SETTINGS = {
	softbox: stripProfile('softbox', [0.74, -0.50, -0.45], [0.56, 0.80, -0.20], [1.10, 1.65, 2.75, 1], 1, 0.080, 0.86, 0),
	glint: stripProfile('glint', [0.84, 0.42, -0.34], [-0.40, 0.88, 0.25], [1.00, 0.72, 0.22, 1], 9.9, 0.042, 0.85, 0.35),
	fineGlint: stripProfile('fineGlint', [0.10, 0.92, -0.38], [0.95, -0.14, 0.26], [0.95, 0.82, 0.45, 1], 7.6, 0.038, 0.76, 0.50),
};

export const DEFAULT_COLOR_SECTORS = [
	colorSector([-0.18, -0.10, 0.98], [0.02, 0.48, 3.45, 1]),
	colorSector([0.45, -0.32, 0.83], [0.00, 2.55, 4.10, 1]),
	colorSector([-0.12, 0.65, 0.75], [0.00, 2.15, 3.10, 1]),
	colorSector([0.52, 0.46, 0.72], [5.06, 1.705, 0.044, 1]),
	colorSector([0.05, -0.62, 0.78], [4.40, 2.255, 0.066, 1]),
	colorSector([-0.62, 0.24, 0.75], [4.20, 0.06, 0.14, 1]),
	colorSector([-0.38, 0.08, 0.92], [4.80, 0.10, 0.16, 1]),
	colorSector([-0.55, -0.52, 0.65], [0.60, 0.08, 2.95, 1]),
];

export const DEFAULT_SPOT_HIGHLIGHTS = [
	spotHighlight([0.50, 0.44, 0.75], [7.50, 4.80, 0.65, 1], 1.10, 16, 0.60),
	spotHighlight([0.50, -0.30, 0.81], [0.25, 3.40, 4.80, 1], 1, 14, 0.55),
	spotHighlight([-0.48, 0.16, 0.86], [4.80, 0.18, 0.22, 1], 1, 14, 0.55),
];

export const DEFAULT_STRIP_HIGHLIGHTS = STRIP_PROFILES.map(profile => STRIP_PROFILE_SETTINGS[profile].defaultLight);
