@group(0) @binding(2) var<storage, read> chromaTaps: array<f32>;
@group(0) @binding(7) var<storage, read> detected: array<f32>;
@group(0) @binding(8) var<storage, read_write> measured: array<LineMeasurement>;
@group(0) @binding(9) var<storage, read_write> recovered: array<LineRecovery>;
@group(0) @binding(10) var<storage, read_write> decoded: array<vec4f>;

@compute @workgroup_size(64)
fn measureLine(@builtin(global_invocation_id) id: vec3u) {
	let line = i32(id.x);
	if (line >= LINES) { return; }
	let start = line * LINE;
	// 自走する水平時計の捕捉範囲で、同期の立ち上がり・立ち下がりを対で探す。
	// 有効画像にも暗い領域があるため、単一点の電圧だけを同期と解釈しない。
	var best = -1e10;
	var edge = 0;
	for (var x = -28; x <= 28; x++) {
		var score = 0.0;
		for (var k = 0; k < 8; k++) {
			score += detected[sampleIndex(start + x + k)] - detected[sampleIndex(start + x - k - 1)]
				+ detected[start + x + 66 - k] - detected[start + x + 67 + k];
		}
		if (score > best) { best = score; edge = x; }
	}
	let gate = start + edge;
	var tip = 0.0;
	var blank = 0.0;
	for (var k = 0; k < 12; k++) {
		tip += detected[gate + 28 + k];
		blank += detected[sampleIndex(gate - 16 + k)] + detected[gate + 119 + k];
	}
	var mean = 0.0;
	var energy = 0.0;
	var phasor = vec2f(0);
	// 9周期のバーストの中央5周期を測る。両端の立上り応答まで平均すると、
	// 正常な受信でもバースト振幅を過小評価し、色利得が過大になる。
	for (var k = 0; k < 20; k++) {
		let n = gate + 84 + k;
		let value = detected[n];
		mean += value / 20.0;
		energy += value * value / 20.0;
		phasor -= value * quadrature(n) / 10.0;
	}
	let residual = max(energy - mean * mean - 0.5 * dot(phasor, phasor), 0.0);
	measured[line] = LineMeasurement(vec4f(f32(edge), best / 16.0, tip / 12.0, blank / 24.0), vec4f(phasor, residual, 0));
}

@compute @workgroup_size(1)
fn recoverLineClocks() {
	var phase = 0.0;
	var blank = 0.75;
	var syncDepth = 0.25;
	var colorReference = vec2f(0);
	var confidence = 0.0;
	for (var line = 0; line < LINES; line++) {
		let m = measured[line];
		let depth = m.sync.z - m.sync.w;
		// 受像機の水晶には約25 ppmの偏差を与える。水平同期を失うと自走し、
		// 雑音で条件を満たすパルスを拾えば、その位置に位相を引き込まれる。
		phase += 0.023;
		if (m.sync.y > 0.035 && depth > 0.05) {
			phase += settings.horizontalGain * (m.sync.x - phase);
			syncDepth = mix(syncDepth, depth, 0.12);
		}
		blank = mix(blank, m.sync.w, 0.18);
		let gain = 0.4 / max(syncDepth, 0.08);
		let burst = m.burst.xy * gain;
		colorReference = mix(colorReference, burst, 0.25);
		let coherentPower = dot(m.burst.xy, m.burst.xy) * 0.5;
		let quality = coherentPower / max(m.burst.z, 0.00001);
		confidence = mix(confidence, smoothstep(0.5, 2.0, quality), 0.2);
		let amplitude = length(colorReference);
		let colorGain = smoothstep(0.3, 0.7, confidence) * smoothstep(0.04, 0.11, amplitude) * min(2.0, 0.2 / max(amplitude, 0.01));
		recovered[line] = LineRecovery(vec4f(phase, blank, gain, 0), vec4f(-colorReference / max(amplitude, 0.001), colorGain, 0));
	}
}

@compute @workgroup_size(64)
fn decodeColor(@builtin(global_invocation_id) id: vec3u) {
	let n = i32(id.x);
	if (n >= SAMPLES) { return; }
	let line = n / LINE;
	let state = recovered[line];
	let previous = recovered[max(0, line - 1)].clock;
	var chroma = vec2f(0);
	for (var k = -RADIUS; k <= RADIUS; k++) {
		let p = sampleIndex(n - k);
		var video = (state.clock.y - detected[p]) * state.clock.z;
		if (settings.comb != 0u) {
			// 1Hで副搬送波の位相が反転する。隣接ラインの差から色を抽出すると、
			// 垂直方向に共通な高周波の輝度を打ち消せる。
			let delayed = (previous.y - detected[sampleIndex(p - LINE)]) * previous.z;
			video = 0.5 * (video - delayed);
		}
		chroma += (2.0 * chromaTaps[k + RADIUS] * video) * quadrature(p);
	}
	let yPrime = (state.clock.y - detected[n]) * state.clock.z - dot(chroma, quadrature(n));
	let u = dot(chroma, state.color.xy) * state.color.z;
	let v = dot(chroma, vec2f(state.color.y, -state.color.x)) * state.color.z;
	decoded[n] = vec4f(yPrime, u, v, 0);
}
