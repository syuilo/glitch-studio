struct Uniforms {
	resolution: vec2f,
	foldRotation: vec2f,
	cameraOrigin: vec3f,
	inverseFramingLength: f32,
	studioRotation: vec2f,
	flowTime: f32,
	foldFrequency: f32,
	foldAmplitude: f32,
	marchStepScale: f32,
	roughness: f32,
	iridescence: f32,
	exposureMultiplier: f32,
	toneMapStudio: u32,
	sampleCount: u32,
	sectorColors: array<vec4f, 8>,
	goldSpotColor: vec4f,
	cyanSpotColor: vec4f,
	redSpotColor: vec4f,
	silverStripColor: vec4f,
	warmGlintColor: vec4f,
	paleGlintColor: vec4f,
	warmGlintPaletteScale: vec3f,
	paleGlintPaletteScale: vec3f,
}

@group(0) @binding(0) var<uniform> uniforms: Uniforms;

const OVERHANG = 0.38;
const HIT_EPSILON = 0.0009;
const PRIMARY_STEPS = 195u;
const SECONDARY_STEPS = 42u;
const SECONDARY_DISTANCE = 3.5;
const STUDIO_RADIUS = 3.4;
const GOLD_INTENSITY = 1.10;
const FLAG_CONTRAST = 0.38;
const LUMA = vec3f(0.2126, 0.7152, 0.0722);

fn rotatePlane(point: vec2f, factors: vec2f) -> vec2f {
	let cosine = factors.x;
	let sine = factors.y;
	return vec2f(cosine * point.x - sine * point.y, sine * point.x + cosine * point.y);
}

fn silkFoldProfile(phase: f32, steepness: f32) -> f32 {
	let wave = sin(phase + steepness * sin(phase));
	return wave - 0.22 * (1.0 - wave * wave);
}

fn foldField(position: vec3f) -> f32 {
	let time = uniforms.flowTime;
	var folds = rotatePlane(position.xy * uniforms.foldFrequency, uniforms.foldRotation) * vec2f(1.82, 1.14);
	folds.x += 0.84 * (
		0.72 * sin(folds.y * 1.15 + 0.45 + time * 0.35)
		+ 0.28 * cos(folds.y * 2.05 - 0.70 - time * 0.25)
	);

	let firstWarp = vec2f(
		sin(folds.y * 1.25 + folds.x * 0.48 + 0.35 + time * 0.30),
		cos(folds.x * 1.05 - folds.y * 0.65 - 0.30 - time * 0.22),
	);
	var warp = folds + 1.40 * 0.52 * firstWarp;
	let secondWarp = vec2f(
		cos(warp.y * 1.70 - warp.x * 0.62 + 0.75 - time * 0.18),
		sin(warp.x * 1.40 + warp.y * 0.78 - 0.45 + time * 0.16),
	);
	warp += 1.40 * 0.26 * secondWarp;

	// 高さにも位相を依存させ、ひだが横へせり出す形を作る。tanhで遠い位置での変形を抑える。
	let heightShift = 0.55 * tanh(position.z / 0.55);
	let lean = OVERHANG * vec2f(
		0.85 * sin(warp.y * 1.15 + warp.x * 0.65 + 0.3) + 0.40 * cos(warp.x * 1.30 - warp.y * 0.50),
		0.30 * cos(warp.x * 1.05 + warp.y * 0.82),
	);
	warp += lean * heightShift;

	let firstPhase = warp.x * 2.65 + 0.65 * sin(warp.y * 1.25 + 0.25 + time * 0.28);
	let secondPhase = warp.x * 1.85 + warp.y * 1.35 + 0.58 * cos(warp.y * 1.35 - warp.x * 0.55 - time * 0.22);
	let thirdPhase = warp.x * 5.10 + 1.25 * sin(warp.y * 1.45 + warp.x * 0.65 + 0.5);
	let broadWave = sin(warp.x * 0.95 - warp.y * 0.75 + 0.45 * sin(warp.y * 0.95));
	let height = uniforms.foldAmplitude * (
		0.38 * silkFoldProfile(firstPhase, 0.69)
		+ 0.27 * silkFoldProfile(secondPhase, 0.69 * 0.80)
		+ 0.14 * sin(thirdPhase + 0.35 * sin(thirdPhase))
		+ 0.24 * broadWave
	);
	let distanceScale = 0.19 / max(0.75, uniforms.foldAmplitude * 0.75 + OVERHANG * 0.65);
	return (position.z - height) * distanceScale;
}

fn foldHeightBound() -> f32 {
	return 1.25 * uniforms.foldAmplitude + 0.10;
}

fn march(origin: vec3f, direction: vec3f, start: f32, end: f32, stepLimit: u32) -> f32 {
	if (start > end) {
		return -1.0;
	}
	var rayDistance = start;
	var previousDistance = start;
	for (var step = 0u; step < stepLimit; step++) {
		let fieldDistance = foldField(origin + direction * rayDistance);
		if (fieldDistance < 0.0) {
			// 丸いひだの面を越えた場合は、符号が変わった区間から交点を求め直す。
			var positiveDistance = previousDistance;
			var negativeDistance = rayDistance;
			for (var refinement = 0u; refinement < 6u; refinement++) {
				let midpoint = 0.5 * (positiveDistance + negativeDistance);
				if (foldField(origin + direction * midpoint) < 0.0) {
					negativeDistance = midpoint;
				} else {
					positiveDistance = midpoint;
				}
			}
			return 0.5 * (positiveDistance + negativeDistance);
		}
		if (fieldDistance < HIT_EPSILON) {
			return rayDistance;
		}
		previousDistance = rayDistance;
		rayDistance = min(end, rayDistance + fieldDistance * uniforms.marchStepScale);
		if (rayDistance <= previousDistance) {
			break;
		}
	}
	return -1.0;
}

fn foldNormal(position: vec3f, epsilon: f32) -> vec3f {
	const directions = array(vec3f(1, -1, -1), vec3f(-1, -1, 1), vec3f(-1, 1, -1), vec3f(1, 1, 1));
	var gradient = vec3f(0.0);
	for (var index = 0u; index < 4u; index++) {
		let direction = directions[index] * 0.57735027;
		gradient += direction * foldField(position + direction * epsilon);
	}
	let magnitudeSquared = dot(gradient, gradient);
	return select(vec3f(0.0, 0.0, 1.0), gradient * inverseSqrt(max(magnitudeSquared, 1e-20)), magnitudeSquared > 1e-20);
}

fn ambientOcclusion(position: vec3f, normal: vec3f) -> f32 {
	const distances = vec3f(0.028, 0.090, 0.180);
	const weights = vec3f(1.15, 0.72, 0.42);
	var occlusion = 0.0;
	for (var index = 0u; index < 3u; index++) {
		let offset = distances[index];
		occlusion += max(offset - foldField(position + normal * offset), 0.0) * weights[index];
	}
	return clamp(1.0 - 2.25 * occlusion, 0.06, 1.0);
}

fn softShadow(position: vec3f, normal: vec3f) -> f32 {
	const lightDirection = normalize(vec3f(0.45, 0.50, 0.74));
	let origin = position + normal * 0.014;
	var shadow = 1.0;
	var rayDistance = 0.04;
	for (var index = 0u; index < 3u; index++) {
		let fieldDistance = foldField(origin + lightDirection * rayDistance);
		shadow = min(shadow, 3.0 * fieldDistance / rayDistance);
		rayDistance += clamp(fieldDistance, 0.05, 0.22);
	}
	return clamp(shadow, 0.25, 1.0);
}

fn rotateStudioDirection(direction: vec3f) -> vec3f {
	let rotated = rotatePlane(direction.xz, uniforms.studioRotation);
	return vec3f(rotated.x, direction.y, rotated.y);
}

fn studioStrip(direction: vec3f, normalAxis: vec3f, lengthAxis: vec3f, width: f32, lengthLimit: f32, roughness: f32) -> f32 {
	let widened = width + roughness * 0.16;
	let transverse = dot(direction, normalAxis) / widened;
	let along = abs(dot(direction, lengthAxis));
	let falloff = 1.0 - smoothstep(lengthLimit * 0.25, lengthLimit, along);
	return exp(-transverse * transverse) * falloff * mix(1.0, width / widened, 0.55);
}

// sectorColorsと同じ順番で、スタジオにおける各色領域の向きを定義する。
const STUDIO_SECTOR_DIRECTIONS = array(
	normalize(vec3f(-0.18, -0.10, 0.98)), // Cobalt
	normalize(vec3f(0.45, -0.32, 0.83)), // Cyan
	normalize(vec3f(-0.12, 0.65, 0.75)), // Teal
	normalize(vec3f(0.52, 0.46, 0.72)), // Gold
	normalize(vec3f(0.05, -0.62, 0.78)), // Amber
	normalize(vec3f(-0.62, 0.24, 0.75)), // Red
	normalize(vec3f(-0.38, 0.08, 0.92)), // Crimson
	normalize(vec3f(-0.55, -0.52, 0.65)), // Violet
);

fn sampleStudio(origin: vec3f, ray: vec3f, roughness: f32, crestMask: f32) -> vec3f {
	// 球面との交点で光源を引き、反射方向が同じでもひだの位置に応じて映り込みを変える。
	let projectedOrigin = dot(origin, ray);
	let radiusOffset = dot(origin, origin) - STUDIO_RADIUS * STUDIO_RADIUS;
	let farIntersection = -projectedOrigin + sqrt(max(projectedOrigin * projectedOrigin - radiusOffset, 0.0));
	let hitDirection = rotateStudioDirection(normalize(origin + ray * farIntersection));
	let direction = rotateStudioDirection(normalize(ray));

	let sectorSharpness = 11.5 / (1.0 + roughness * 2.2);
	var radiance = vec3f(0.0);
	var totalWeight = 0.0001;
	for (var sectorIndex = 0u; sectorIndex < 8u; sectorIndex++) {
		let weight = exp(sectorSharpness * dot(hitDirection, STUDIO_SECTOR_DIRECTIONS[sectorIndex]));
		radiance += uniforms.sectorColors[sectorIndex].rgb * weight;
		totalWeight += weight;
	}
	radiance *= (0.28 + 1.10 * smoothstep(-0.35, 0.85, hitDirection.z)) / totalWeight;

	let peakSharpness = 1.0 / (1.0 + roughness * 2.4);
	let goldPeak = pow(max(dot(hitDirection, normalize(vec3f(0.50, 0.44, 0.75))), 0.0), 16.0 * peakSharpness);
	let cyanPeak = pow(max(dot(hitDirection, normalize(vec3f(0.50, -0.30, 0.81))), 0.0), 14.0 * peakSharpness);
	let redPeak = pow(max(dot(hitDirection, normalize(vec3f(-0.48, 0.16, 0.86))), 0.0), 14.0 * peakSharpness);
	radiance += uniforms.goldSpotColor.rgb * goldPeak * GOLD_INTENSITY * (0.40 + 0.60 * crestMask);
	radiance += uniforms.cyanSpotColor.rgb * cyanPeak * (0.45 + 0.55 * crestMask);
	radiance += uniforms.redSpotColor.rgb * redPeak * (0.45 + 0.55 * crestMask);

	let silverBand = studioStrip(direction, normalize(vec3f(0.74, -0.50, -0.45)),
		normalize(vec3f(0.56, 0.80, -0.20)), 0.080, 0.86, roughness);
	radiance += uniforms.silverStripColor.rgb * silverBand;

	let inverseFlagWidth = 1.0 / (0.15 + roughness * 0.16);
	let firstFlag = dot(direction, normalize(vec3f(0.28, -0.15, 0.95))) * inverseFlagWidth;
	let secondFlag = dot(direction, normalize(vec3f(-0.44, 0.28, 0.85))) * inverseFlagWidth;
	radiance *= 1.0 - FLAG_CONTRAST * 0.90 * exp(-firstFlag * firstFlag);
	radiance *= 1.0 - FLAG_CONTRAST * 0.82 * exp(-secondFlag * secondFlag);

	let palette = radiance + vec3f(0.25);
	// 設定色の負の成分が加算分を打ち消しても、帯状ライトの色を有限に保つ。
	let sectorHue = palette * inverseSqrt(max(dot(palette, palette), 1e-8));
	let firstGlintTint = mix(uniforms.warmGlintColor.rgb, sectorHue * uniforms.warmGlintPaletteScale, 0.35);
	let secondGlintTint = mix(uniforms.paleGlintColor.rgb, sectorHue * uniforms.paleGlintPaletteScale, 0.50);
	let firstGlint = studioStrip(direction, normalize(vec3f(0.84, 0.42, -0.34)),
		normalize(vec3f(-0.40, 0.88, 0.25)), 0.042, 0.85, roughness);
	let secondGlint = studioStrip(direction, normalize(vec3f(0.10, 0.92, -0.38)),
		normalize(vec3f(0.95, -0.14, 0.26)), 0.038, 0.76, roughness);
	let glintStrength = (0.35 + 0.65 * crestMask) / (1.0 + roughness * 3.2);
	radiance += firstGlintTint * (9.0 * firstGlint * (0.55 + 0.50 * GOLD_INTENSITY) * glintStrength);
	radiance += secondGlintTint * (7.6 * secondGlint * glintStrength);
	return radiance;
}

fn thinFilmTint(cosineViewAngle: f32, thickness: f32) -> vec3f {
	let pathDifference = thickness * (0.42 + 0.58 * cosineViewAngle);
	let phase = pathDifference * vec3f(1.0, 1.15, 1.34) + vec3f(0.0, 0.33, 0.67);
	let interference = 0.5 + 0.5 * cos(6.2831853 * phase);
	return mix(vec3f(0.88), 0.40 + 1.15 * interference, 0.58);
}

struct SurfaceHit {
	position: vec3f,
	normal: vec3f,
	reflection: vec3f,
	found: bool,
}

fn traceSurface(ray: vec3f) -> SurfaceHit {
	let origin = uniforms.cameraOrigin;
	if (ray.z < 0.0) {
		let heightBound = foldHeightBound();
		let start = max(0.2, (heightBound - origin.z) / ray.z);
		let end = min(10.5, (-heightBound - origin.z) / ray.z);
		let hitDistance = march(origin, ray, start, end, PRIMARY_STEPS);
		if (hitDistance >= 0.0) {
			let position = origin + ray * hitDistance;
			let normal = foldNormal(position, 0.0032);
			return SurfaceHit(position, normal, reflect(ray, normal), true);
		}
	}
	return SurfaceHit(vec3f(0.0), vec3f(0.0), vec3f(0.0, 0.0, 1.0), false);
}

fn traceReflection(origin: vec3f, reflection: vec3f) -> f32 {
	let heightBound = foldHeightBound();
	var end = SECONDARY_DISTANCE;
	if (abs(reflection.z) > 0.0001) {
		let exitHeight = select(-heightBound, heightBound, reflection.z > 0.0);
		end = min(end, (exitHeight - origin.z) / reflection.z);
	}
	if (end <= 0.02 || foldField(origin) <= 0.0005) {
		return -1.0;
	}
	return march(origin, reflection, 0.0, end, SECONDARY_STEPS);
}

fn shadeSurface(ray: vec3f, surface: SurfaceHit, antialiasRoughness: f32) -> vec3f {
	if (!surface.found) {
		return sampleStudio(uniforms.cameraOrigin, ray, 0.12, 0.5);
	}

	let position = surface.position;
	let normal = surface.normal;
	let cosineViewAngle = clamp(dot(normal, -ray), 0.0, 1.0);
	let grazing = 1.0 - cosineViewAngle;
	let fresnel = 0.18 + 0.82 * grazing * grazing * grazing;
	let ao = ambientOcclusion(position, normal);
	let shadow = softShadow(position, normal);
	// 平らに近いひだでも、交点の許容誤差で明暗が反転しない幅を確保する。
	let crestHeight = smoothstep(-0.75, 0.50, position.z / max(uniforms.foldAmplitude, 0.025));
	let crestMask = clamp(ao * (0.30 + 0.70 * crestHeight) * (0.45 + 0.55 * shadow), 0.0, 1.0);
	let roughness = clamp(uniforms.roughness + antialiasRoughness + pow(grazing, 2.5) * 0.44, 0.0, 0.92);
	let direct = sampleStudio(position, surface.reflection, roughness, crestMask);
	let film = 1.30 + 0.45 * sin(position.x * 0.95 - position.y * 0.75 + position.z * 1.10);
	let metalTint = mix(vec3f(1.0), thinFilmTint(cosineViewAngle, film), uniforms.iridescence * (0.25 + 0.75 * pow(grazing, 1.4)));

	var reflectedLight = direct;
	let reflectionOrigin = position + normal * 0.024;
	let bounceDistance = traceReflection(reflectionOrigin, surface.reflection);
	if (bounceDistance > 0.0) {
		let bouncePosition = reflectionOrigin + surface.reflection * bounceDistance;
		let bounceNormal = foldNormal(bouncePosition, 0.0040);
		let bounceOcclusion = 0.24 + 0.76 * smoothstep(0.06, 1.35, bounceDistance);
		let bounceViewAngle = clamp(dot(bounceNormal, -surface.reflection), 0.0, 1.0);
		let bounceRoughness = clamp(roughness + 0.22 + pow(1.0 - bounceViewAngle, 2.2) * 0.36, 0.18, 0.95);
		let bounceFilm = 1.45 + 0.40 * cos(bouncePosition.y + bouncePosition.x * 0.85);
		let bounceTint = mix(vec3f(1.0), thinFilmTint(bounceViewAngle, bounceFilm), uniforms.iridescence * 0.75);
		let bounceLight = sampleStudio(bouncePosition, reflect(surface.reflection, bounceNormal), bounceRoughness, 0.22 * bounceOcclusion);
		let bounceColor = bounceLight * bounceTint * (0.20 + 0.80 * bounceOcclusion) * 0.85;
		let bounceWeight = 1.0 - smoothstep(2.0, SECONDARY_DISTANCE, bounceDistance);
		reflectedLight = mix(direct, bounceColor, bounceWeight);
	}

	let occlusion = (0.14 + 0.86 * ao) * (0.58 + 0.42 * shadow) * (0.48 + 0.52 * crestHeight);
	return mix(reflectedLight * metalTint * occlusion, direct * (0.32 + 0.68 * ao), fresnel * 0.32);
}

fn cameraRay(pixel: vec2f) -> vec3f {
	let screen = (pixel - 0.5 * uniforms.resolution) * uniforms.inverseFramingLength;
	let forward = normalize(-uniforms.cameraOrigin);
	let right = normalize(cross(forward, vec3f(0.0, 1.0, 0.0)));
	let up = cross(right, forward);
	return normalize(forward * 2.45 + right * (screen.x * 1.45) + up * (screen.y * 1.45));
}

fn studioToneMap(hdr: vec3f) -> vec3f {
	let exposed = max(hdr, vec3f(0.0));
	let aces = clamp(exposed * (2.51 * exposed + 0.03) / (exposed * (2.43 * exposed + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
	let luminance = max(dot(exposed, LUMA), 0.0001);
	let compressed = clamp(exposed / (1.0 + luminance * 0.68), vec3f(0.0), vec3f(1.0));
	let mixed = mix(aces, compressed, 0.36);
	let saturated = mix(vec3f(dot(mixed, LUMA)), mixed, 1.16);
	// 表示色に対して階調を整え、出力の作業色空間へ戻してから合成へ渡す。
	let display = smoothstep(vec3f(-0.012), vec3f(1.012), pow(clamp(saturated, vec3f(0.0), vec3f(1.0)), vec3f(1.0 / 2.2)));
	return colorSrgbToLinear(display);
}

@fragment
fn fs(@builtin(position) fragmentPosition: vec4f) -> @location(0) vec4f {
	const offsets = array(vec2f(-0.375, -0.125), vec2f(0.375, 0.125), vec2f(0.125, -0.375), vec2f(-0.125, 0.375));
	// 描画先全体の画素位置を使う。タイルの境界でも原点・Yの向き・サンプル位置は共通。
	let pixel = vec2f(fragmentPosition.x, uniforms.resolution.y - fragmentPosition.y);
	let sampleCount = uniforms.sampleCount;
	let antialiasing = sampleCount > 1u;
	let firstRay = cameraRay(pixel + select(vec2f(0.0), offsets[0], antialiasing));
	let firstSurface = traceSurface(firstRay);
	var firstRoughness = 0.0;
	var sampleRoughness = 0.0;
	if (antialiasing) {
		// 微分には隣接フラグメントの値が要るため、全画素共通のサンプル数で分岐し、
		// 交差の有無に応じてシェーディングする前に評価する。
		let normalChange = length(fwidth(firstSurface.normal));
		let reflectionChange = length(fwidth(firstSurface.reflection));
		let positionChange = length(fwidth(firstSurface.position));
		firstRoughness = clamp(normalChange * 1.65 + reflectionChange * 0.75, 0.0, 0.70);
		let edgeMetric = positionChange * 3.8 + reflectionChange * 1.45;
		sampleRoughness = clamp((edgeMetric - 0.08) * 0.65, 0.0, 0.68);
	}

	var radiance = shadeSurface(firstRay, firstSurface, firstRoughness);
	for (var sampleIndex = 1u; sampleIndex < sampleCount; sampleIndex++) {
		let ray = cameraRay(pixel + offsets[sampleIndex]);
		radiance += shadeSurface(ray, traceSurface(ray), sampleRoughness);
	}
	let exposed = radiance * (uniforms.exposureMultiplier / f32(sampleCount));
	if (uniforms.toneMapStudio != 0u) {
		return vec4f(studioToneMap(exposed), 1.0);
	}
	return vec4f(exposed, 1.0);
}
