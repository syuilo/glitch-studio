import {
	MAXIMUM_SPOT_SPREAD, MINIMUM_SPOT_SPREAD, MINIMUM_STRIP_LENGTH, MINIMUM_STRIP_WIDTH, STRIP_PROFILE_SETTINGS,
	studioSphericalFactors, studioTangentAxes,
	type StudioColorSector, type StudioDirection, type StudioSpotHighlight, type StudioStripHighlight,
} from './studio-light-settings.ts';

const TAU = 2 * Math.PI;

function lightDirection(light: StudioColorSector): StudioDirection {
	const { sinAzimuth, cosAzimuth, sinElevation, cosElevation } = studioSphericalFactors(light.azimuth, light.elevation);
	return [sinAzimuth * cosElevation, sinElevation, cosAzimuth * cosElevation];
}

function lightRadiance({ color, intensity }: StudioColorSector): StudioDirection {
	const multiplier = Math.max(0, intensity);
	return [color[0] * multiplier, color[1] * multiplier, color[2] * multiplier];
}

function combineAxes(first: StudioDirection, second: StudioDirection, firstScale: number, secondScale: number): StudioDirection {
	return [
		first[0] * firstScale + second[0] * secondScale,
		first[1] * firstScale + second[1] * secondScale,
		first[2] * firstScale + second[2] * secondScale,
	];
}

function stripUniforms(light: StudioStripHighlight) {
	const { right, up } = studioTangentAxes(light.azimuth, light.elevation);
	const angle = (light.roll % 1) * TAU;
	const cosine = Math.cos(angle);
	const sine = Math.sin(angle);
	const normalAxis = combineAxes(right, up, cosine, sine);
	const perpendicular = combineAxes(right, up, -sine, cosine);
	const profile = STRIP_PROFILE_SETTINGS[light.profile];
	const lengthAxis = combineAxes(normalAxis, perpendicular, profile.axisSkew, Math.sqrt(1 - profile.axisSkew ** 2));
	const radiance = lightRadiance(light);
	const referenceColor = profile.defaultLight.color;
	return {
		normalAxis,
		lengthAxis,
		width: Math.max(MINIMUM_STRIP_WIDTH, Math.min(1, light.width)),
		lengthLimit: Math.max(MINIMUM_STRIP_LENGTH, Math.min(1, light.length)),
		radiance,
		paletteMix: profile.paletteMix,
		// 光量と設定色を周囲の照明から混ざる成分にも反映し、黒や強度0で帯全体を消す。
		paletteScale: [radiance[0] / referenceColor[0], radiance[1] / referenceColor[1], radiance[2] / referenceColor[2]],
	};
}

export function getStudioLightUniforms({ colorSectors, spotHighlights, stripHighlights }: {
	colorSectors: readonly StudioColorSector[];
	spotHighlights: readonly StudioSpotHighlight[];
	stripHighlights: readonly StudioStripHighlight[];
}) {
	const sectors = colorSectors.map(light => ({ direction: lightDirection(light), radiance: lightRadiance(light) }));
	const spots = spotHighlights.map(light => {
		const angle = Math.max(MINIMUM_SPOT_SPREAD, Math.min(MAXIMUM_SPOT_SPREAD, light.spread)) * TAU;
		return {
			direction: lightDirection(light),
			radiance: lightRadiance(light),
			exponent: Math.LN2 / -Math.log(Math.cos(angle)),
			crestEmphasis: Math.max(0, Math.min(1, light.crestEmphasis)),
		};
	});
	const softboxes: ReturnType<typeof stripUniforms>[] = [];
	const glints: ReturnType<typeof stripUniforms>[] = [];
	for (const light of stripHighlights) {
		const strip = stripUniforms(light);
		// 暗い帯を挟んで前後に加算するため、SoftboxとGlintを連続した区間にまとめる。
		if (light.profile === 'softbox') softboxes.push(strip);
		else glints.push(strip);
	}
	return {
		sectorCount: sectors.length,
		spotCount: spots.length,
		softboxCount: softboxes.length,
		stripCount: softboxes.length + glints.length,
		sectors,
		spots,
		strips: [...softboxes, ...glints],
	};
}
