@group(0) @binding(1) var<storage, read> components: array<vec4f>;
@group(0) @binding(2) var<storage, read> chromaTaps: array<f32>;
@group(0) @binding(3) var<storage, read_write> composite: array<f32>;
@group(0) @binding(4) var<storage, read> rfTaps: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> transmitted: array<vec2f>;
@group(0) @binding(6) var<storage, read_write> antenna: array<vec2f>;
@group(0) @binding(7) var<storage, read_write> detected: array<f32>;

@compute @workgroup_size(64)
fn encodeVideo(@builtin(global_invocation_id) id: vec3u) {
	let n = i32(id.x);
	if (n >= SAMPLES) { return; }
	let x = n % LINE;
	let line = n / LINE;
	let localTime = n - settings.parity * (LINE / 2);
	let oscillator = quadrature(n + settings.carrierQuarter);
	var video = 0.0;
	// 3Hずつの前置等化・切込み入り垂直同期・後置等化を半ライン周期で送る。
	if (localTime >= 0 && localTime < 9 * LINE) {
		let wide = localTime >= 3 * LINE && localTime < 6 * LINE;
		video = select(0.0, -0.4, localTime % (LINE / 2) < select(33, LINE / 2 - 67, wide));
	} else if (x < 67) {
		video = -0.4;
	} else if (x >= 76 && x < 112) {
		video = -0.2 * oscillator.y;
	} else if (x >= ACTIVE_START && x < ACTIVE_START + ACTIVE_SAMPLES && line >= firstActiveLine() && line < firstActiveLine() + ACTIVE_LINES) {
		var chroma = vec2f(0);
		for (var k = -RADIUS; k <= RADIUS; k++) {
			chroma += chromaTaps[k + RADIUS] * components[n - k].yz;
		}
		video = components[n].x + dot(chroma, oscillator.yx);
	}
	// NTSC-Jのセットアップは0 IRE。負変調で同期先端は搬送波の100%、白は12.5%。
	composite[n] = max(0.0, 0.75 - 0.625 * video);
}

@compute @workgroup_size(64)
fn modulateVsb(@builtin(global_invocation_id) id: vec3u) {
	let n = i32(id.x);
	if (n >= SAMPLES) { return; }
	var rf = vec2f(0);
	for (var k = -RADIUS; k <= RADIUS; k++) {
		rf += rfTaps[k + RADIUS].xy * composite[sampleIndex(n - k)];
	}
	transmitted[n] = rf;
}

fn hash(value: u32) -> u32 {
	var h = (value ^ (value >> 16u)) * 0x7feb352du;
	h = (h ^ (h >> 15u)) * 0x846ca68bu;
	return h ^ (h >> 16u);
}
fn uniformRandom(value: u32) -> f32 {
	return (f32(hash(value) >> 9u) + 0.5) / 8388608.0;
}

@compute @workgroup_size(64)
fn propagate(@builtin(global_invocation_id) id: vec3u) {
	let n = i32(id.x);
	if (n >= SAMPLES) { return; }
	let delay = i32(ceil(settings.delay));
	let base = n - delay;
	let fraction = f32(delay) - settings.delay;
	// 小数遅延でも副搬送波を過度に減衰させないよう、波形を4点補間する。
	let a = transmitted[sampleIndex(base - 1)];
	let b = transmitted[sampleIndex(base)];
	let c = transmitted[sampleIndex(base + 1)];
	let d = transmitted[sampleIndex(base + 2)];
	let echo = b + 0.5 * fraction * ((c - a) + fraction * ((2.0*a - 5.0*b + 4.0*c - d) + fraction * (-a + 3.0*b - 3.0*c + d)));
	let key = id.x ^ hash(settings.fieldSeed ^ hash(settings.seed));
	let angle = 6.283185307 * uniformRandom(key ^ 0x94d049bbu);
	let noise = sqrt(-2.0 * log(uniformRandom(key))) * vec2f(cos(angle), sin(angle));
	antenna[n] = transmitted[n] + multiplyComplex(settings.reflection, echo) + settings.noiseAmplitude * noise;
}

var<workgroup> ifLine: array<vec2f, LINE>;
var<workgroup> carrierSum: array<vec2f, 64>;

@compute @workgroup_size(64)
fn receive(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
	let start = i32(group.x) * LINE;
	var sum = vec2f(0);
	for (var x = i32(lane); x < LINE; x += 64) {
		var voltage = vec2f(0);
		for (var k = -RADIUS; k <= RADIUS; k++) {
			voltage += multiplyComplex(rfTaps[k + RADIUS].zw, antenna[sampleIndex(start + x - k)]);
		}
		ifLine[x] = voltage;
		sum += voltage;
	}
	// 映像は残留搬送波のあるAM。受信IFの1H平均から局部発振器の位相を取り、
	// 同期検波する。反射で主搬送波自体の位相が変わった場合にも追従する。
	carrierSum[lane] = sum;
	workgroupBarrier();
	for (var stride = 32u; stride > 0u; stride >>= 1u) {
		if (lane < stride) { carrierSum[lane] += carrierSum[lane + stride]; }
		workgroupBarrier();
	}
	let reference = carrierSum[0] / max(length(carrierSum[0]), 1e-8);
	for (var x = i32(lane); x < LINE; x += 64) {
		detected[start + x] = dot(ifLine[x], reference);
	}
}
