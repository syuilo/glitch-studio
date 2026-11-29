struct Frame {
	halfExtent: vec2f,
	halfPixel: f32,
	time: f32,
};

struct SoftBlob {
	center: vec2f,
	radius: f32,
	softness: f32,
	colorA: vec4f,
	colorB: vec4f,
	patternOffset: vec2f,
	density: f32,
};

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read> blobs: array<SoftBlob>;

fn permute(cells: vec3f) -> vec3f {
	let hashed = (34.0 * cells + vec3f(1.0)) * cells;
	return hashed - 289.0 * floor(hashed / 289.0);
}

// 2D Simplex Noiseを0〜1に収め、混合率と輪郭のぼかし幅の両方に使う。
fn simplexNoise(position: vec2f) -> f32 {
	const constants = vec4f(0.211324865405187, 0.366025403784439, -0.577350269189626, 1.0 / 41.0);
	var cell = floor(position + vec2f(dot(position, constants.yy)));
	let firstCorner = position - cell + vec2f(dot(cell, constants.xx));
	let secondCell = select(vec2f(0.0, 1.0), vec2f(1.0, 0.0), firstCorner.x > firstCorner.y);
	let secondCorner = firstCorner + constants.xx - secondCell;
	let thirdCorner = firstCorner + constants.zz;

	cell -= 289.0 * floor(cell / 289.0);
	let permutation = permute(permute(vec3f(cell.y) + vec3f(0.0, secondCell.y, 1.0)) + vec3f(cell.x) + vec3f(0.0, secondCell.x, 1.0));
	var weights = max(vec3f(0.5) - vec3f(dot(firstCorner, firstCorner), dot(secondCorner, secondCorner), dot(thirdCorner, thirdCorner)), vec3f(0.0));
	weights *= weights;
	weights *= weights;

	let gradient = 2.0 * fract(permutation * constants.w) - vec3f(1.0);
	let gradientY = abs(gradient) - vec3f(0.5);
	let gradientX = gradient - floor(gradient + vec3f(0.5));
	weights *= vec3f(1.79284291400159) - 0.85373472095314 * (gradientX * gradientX + gradientY * gradientY);
	let projected = gradientX * vec3f(firstCorner.x, secondCorner.x, thirdCorner.x)
		+ gradientY * vec3f(firstCorner.y, secondCorner.y, thirdCorner.y);
	return clamp(0.5 + 65.0 * dot(weights, projected), 0.0, 1.0);
}

@fragment
fn fs(@location(0) normalizedPosition: vec2f) -> @location(0) vec4f {
	let position = normalizedPosition * frame.halfExtent;
	// 同じ画素での輪郭ノイズは全要素で共有し、要素数が増えても一度だけ計算する。
	let edgeNoise = pow(simplexNoise(position * vec2f(2.3805, 1.788) + frame.time * vec2f(0.275, 0.165)), 1.15);
	let palettePosition = position * 2.6 + frame.time * vec2f(0.136, -0.08);
	var weightedColorSum = vec4f(0.0);
	var coverage = 0.0;
	for (var index = 0u; index < arrayLength(&blobs); index++) {
		let blob = blobs[index];
		if (blob.radius <= 0.0) { continue; }
		let offset = position - blob.center;
		let distanceSquared = dot(offset, offset);
		let edgeWidth = max(frame.halfPixel, blob.radius * (0.005 + 0.35 * blob.softness * edgeNoise));
		let outerRadius = blob.radius + edgeWidth;
		if (distanceSquared >= outerRadius * outerRadius) { continue; }

		let mask = 1.0 - smoothstep(blob.radius - edgeWidth, outerRadius, sqrt(distanceSquared));
		let colorMix = simplexNoise(palettePosition + blob.patternOffset);
		let contribution = mix(blob.colorA, blob.colorB, colorMix) * (mask * blob.density);
		weightedColorSum += contribution;
		coverage += (1.0 - coverage) * contribution.a;
	}

	if (weightedColorSum.a == 0.0) { return vec4f(0.0); }
	// 色は要素の被覆率で加重平均し、alphaは被覆の和集合にする。重なりの色と
	// 不透明度を要素順から独立させ、重ねるだけで色が加算されるのを防ぐ。
	return vec4f(weightedColorSum.rgb * (coverage / weightedColorSum.a), coverage);
}
