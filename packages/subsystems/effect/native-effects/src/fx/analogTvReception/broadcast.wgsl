@group(0) @binding(1) var<storage, read> components: array<vec4f>;
@group(0) @binding(2) var<storage, read> chromaTaps: array<f32>;
@group(0) @binding(3) var<storage, read_write> composite: array<f32>;
@group(0) @binding(4) var<storage, read> rfTaps: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> transmitted: array<vec2f>;
@group(0) @binding(6) var<storage, read_write> antenna: array<vec2f>;
@group(0) @binding(7) var<storage, read_write> detected: array<f32>;
@group(0) @binding(12) var<storage, read> pathKnots: array<vec4f>;
@group(0) @binding(13) var<storage, read> pulses: array<vec4f>;

@compute @workgroup_size(64)
fn encodeVideo(@builtin(global_invocation_id) id: vec3u) {
	let n = i32(id.x);
	if (n >= TX_SAMPLES) { return; }
	let scan = scanAt(n);
	let x = scan.x;
	let localTime = scan.fieldSample;
	let oscillator = quadrature(station.origin + n);
	var video = 0.0;
	// 3Hずつの前置等化・切込み入り垂直同期・後置等化を半ライン周期で送る。
	if (localTime >= 0 && localTime < 9 * LINE) {
		let wide = localTime >= 3 * LINE && localTime < 6 * LINE;
		video = select(0.0, -0.4, localTime % (LINE / 2) < select(33, LINE / 2 - 67, wide));
	} else if (x < 67) {
		video = -0.4;
	} else if (x >= 76 && x < 112) {
		video = -0.2 * oscillator.y;
	} else if (x >= ACTIVE_START && x < ACTIVE_START + ACTIVE_SAMPLES && scan.pictureLine >= 0 && scan.pictureLine < ACTIVE_LINES) {
		var chroma = vec2f(0);
		for (var k = -RADIUS; k <= RADIUS; k++) {
			chroma += chromaTaps[k + RADIUS] * components[clamp(n - k, 0, TX_SAMPLES - 1)].yz;
		}
		video = components[n].x + dot(chroma, oscillator.yx);
	}
	// NTSC-Jのセットアップは0 IRE。負変調で同期先端は搬送波の100%、白は12.5%。
	composite[n] = max(0.0, 0.75 - 0.625 * video);
}

@compute @workgroup_size(64)
fn modulateVsb(@builtin(global_invocation_id) id: vec3u) {
	let n = i32(id.x);
	if (n >= TX_SAMPLES) { return; }
	var rf = vec2f(0);
	for (var k = -RADIUS; k <= RADIUS; k++) {
		rf += rfTaps[k + RADIUS].xy * composite[clamp(n - k, 0, TX_SAMPLES - 1)];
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

fn readRf(n: i32, offset: f32) -> vec2f {
	let whole = floor(offset);
	let base = TX_PREFIX + n + i32(whole);
	let fraction = offset - whole;
	// 小数遅延でも副搬送波を過度に減衰させないよう、波形を4点補間する。
	let a = transmitted[base - 1];
	let b = transmitted[base];
	let c = transmitted[base + 1];
	let d = transmitted[base + 2];
	return b + 0.5 * fraction * ((c - a) + fraction * ((2.0*a - 5.0*b + 4.0*c - d) + fraction * (-a + 3.0*b - 3.0*c + d)));
}

@compute @workgroup_size(64)
fn propagate(@builtin(global_invocation_id) id: vec3u) {
	let n = i32(id.x);
	if (n >= SAMPLES) { return; }
	let key = id.x ^ hash(settings.fieldSeed ^ hash(settings.seed));
	let angle = 6.283185307 * uniformRandom(key ^ 0x94d049bbu);
	let noise = sqrt(-2.0 * log(uniformRandom(key))) * vec2f(cos(angle), sin(angle));
	var voltage = transmitted[TX_PREFIX + n] + multiplyComplex(settings.reflection, readRf(n, -settings.delay)) + settings.noiseAmplitude * noise;
	if (settings.pulseAmplitude > 0.0) {
		let start = n / LINE * PULSE_SLOTS;
		for (var k = 0; k < PULSE_SLOTS; k++) {
			let event = pulses[start + k];
			let age = f32(n % LINE) - event.x;
			if (age >= 0.0 && age < PULSE_TAIL) {
				voltage += settings.pulseAmplitude * exp(-age / 3.0) * event.yz;
			}
		}
	}
	antenna[n] = voltage;
}

@compute @workgroup_size(64)
fn addMovingReflection(@builtin(global_invocation_id) id: vec3u) {
	let n = i32(id.x);
	if (n >= SAMPLES) { return; }
	let line = n / LINE;
	let a = pathKnots[line];
	let b = pathKnots[line + 1];
	let fraction = f32(n % LINE) / f32(LINE);
	// ライン間のドップラー位相の変化は半周期未満。折返しを越える場合も短い弧を補間する。
	let phase = 6.283185307 * (a.y + fraction * (fract(b.y - a.y + 0.5) - 0.5));
	let echo = readRf(n, -mix(a.x, b.x, fraction));
	antenna[n] += mix(a.z, b.z, fraction) * multiplyComplex(vec2f(cos(phase), sin(phase)), echo);
}

@compute @workgroup_size(64)
fn addStation(@builtin(global_invocation_id) id: vec3u) {
	let n = i32(id.x);
	if (n >= SAMPLES) { return; }
	// 走査時計は映像・同期・バーストを含む送信波全体の読取り時刻を変える。
	// 映像搬送波の周波数差は別の発振器で与え、IFを通す前にアンテナ電圧へ加算する。
	let signal = readRf(n, settings.stationFraction + f32(n) * settings.stationRateError);
	let phase = 6.283185307 * fract(settings.carrierPhase + f32(n) * settings.carrierTurnsPerSample);
	antenna[n] += settings.stationAmplitude * multiplyComplex(vec2f(cos(phase), sin(phase)), signal);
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
