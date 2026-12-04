// 通常のFM振幅を1とし、1H欠損補償と受信判定で同じ包絡の基準を使う。
const MIN_READABLE_FM_POWER: f32 = 0.15 * 0.15;

@compute @workgroup_size(64)
fn readTape(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= RF_SAMPLES || id.y >= LINE_COUNT) { return; }
	let index = id.y * RF_SAMPLES + id.x;
	let surface = surfaceSamples[index];
	var signal = recordedAt(surface.x) * surface.y;
	if (surface.z > 0.0) {
		let level = surface.z * f32(SPACING_LEVELS - 1u);
		let lower = u32(level);
		let upper = min(lower + 1u, SPACING_LEVELS - 1u);
		signal = 0.0;
		for (var offset = -SPACING_RADIUS; offset <= SPACING_RADIUS; offset++) {
			let tap = u32(offset + SPACING_RADIUS);
			let weight = mix(spacingFilters[lower * SPACING_TAPS + tap], spacingFilters[upper * SPACING_TAPS + tap], fract(level));
			let neighbor = surfaceSamples[u32(clamp(i32(index) + offset, 0, i32(RF_SAMPLES * LINE_COUNT) - 1))];
			// 磁性層の欠損は媒体上の信号へ先に適用し、その結果をヘッドの間隔応答で
			// 読み取る。欠損マスクをフィルタ後へ掛けると、傷の縁の応答が異なってしまう。
			signal += weight * recordedAt(neighbor.x) * neighbor.y;
		}
	}
	// 雑音は読取振幅の減衰後へ加えるため、接触不良でS/Nが低下しFM復調が破綻する。
	let noiseId = hash(id.y * RF_SAMPLES + id.x) ^ uniforms.fieldSeed;
	let noise = (random(noiseId, 41u) + random(noiseId, 43u) + random(noiseId, 47u) - 1.5) * 2.0;
	receivedRf[index] = signal + uniforms.noiseAmplitude * noise;
}

@compute @workgroup_size(64)
fn separateSignals(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= RF_SAMPLES || id.y >= LINE_COUNT) { return; }
	let index = id.y * RF_SAMPLES + id.x;
	var signal = vec4f(0.0);
	for (var offset = -32; offset <= 32; offset++) {
		let sample = receivedRf[u32(clamp(i32(index) + offset, 0, i32(RF_SAMPLES * LINE_COUNT) - 1))];
		signal += sample * filters[u32(offset + 32)];
	}
	// 同じ実数のヘッド出力から、輝度FMと低域色信号の複素解析信号を取り出す。
	analytical[index] = signal;
	// 1H補償後には直前の行が残り、未記録部分にも正しい同期波形が現れ得る。
	// 各区間の中央で、まだ置き換えていないFM包絡の二乗を控えておく。
	let stride = RF_SAMPLES / RECEPTION_PROBES;
	if (uniforms.blueBackOnSignalLoss != 0u && id.x % stride == stride / 2u) {
		uncompensatedFmPower[index / stride] = dot(signal.xy, signal.xy);
	}
}

@compute @workgroup_size(64)
fn compensateDropouts(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= RF_SAMPLES || uniforms.compensate == 0u) { return; }
	var previous = analytical[id.x].xy;
	for (var line = 0u; line < LINE_COUNT; line++) {
		let index = line * RF_SAMPLES + id.x;
		let sample = analytical[index];
		var luminance = sample.xy;
		// FM包絡の欠落を検出し、復調前に1H遅延の信号で置換する。
		// 連続欠損中も補償結果を遅延するため、最後に読めた走査線が繰り返される。
		if (dot(luminance, luminance) < MIN_READABLE_FM_POWER) { luminance = previous; }
		analytical[index] = vec4f(luminance, sample.zw);
		previous = luminance;
	}
}

@compute @workgroup_size(1)
fn demodulate(@builtin(global_invocation_id) id: vec3u) {
	let line = id.x;
	if (line >= LINE_COUNT) { return; }
	var deEmphasized = -0.4;
	for (var x = 0u; x < BASEBAND_SAMPLES; x++) {
		var frequency = 0.0;
		for (var sub = 0u; sub < 4u; sub++) {
			let index = line * RF_SAMPLES + x * 4u + sub;
			let current = analytical[index].xy;
			let previous = analytical[select(0u, index - 1u, index > 0u)].xy;
			// 振幅を画像の明るさへ変換せず、隣り合う複素信号の位相差から瞬時周波数を得る。
			let cross = previous.x * current.y - previous.y * current.x;
			let product = dot(previous, current);
			frequency += atan2(cross, product) / TAU * f32(RF_SAMPLES) / LINE_PERIOD;
		}
		let emphasized = clamp((frequency * 0.25 - FM_BLACK) / FM_DEVIATION, -1.0, 2.0);
		deEmphasized = (emphasized + EMPHASIS * deEmphasized) / (1.0 + EMPHASIS);
		let time = (f32(x) + 0.5) / f32(BASEBAND_SAMPLES) * LINE_PERIOD;
		let phase = TAU * fract(lines[line].phase.y + CHROMA_FREQUENCY * time);
		let color = analytical[line * RF_SAMPLES + x * 4u + 2u].zw;
		let chroma = vec2f(dot(color, vec2f(cos(phase), sin(phase))), dot(color, vec2f(sin(phase), -cos(phase)))) / 0.3;
		decoded[line * BASEBAND_SAMPLES + x] = vec4f(deEmphasized, chroma, 1.0);
	}
}

@compute @workgroup_size(1)
fn recoverTiming() {
	var receiverPhase = 0.0;
	var readableProbes = 0u;
	var reliableSyncLines = 0u;
	// 雑音だけの強い瞬間を読取成功に数えないよう、雑音設定に応じて判定床を上げる。
	let noisePowerFloor = 2.25 * uniforms.noiseAmplitude * uniforms.noiseAmplitude;
	for (var line = 0u; line < LINE_COUNT; line++) {
		var bestScore = -1e6;
		var measured = receiverPhase;
		var found = false;
		// 予想位置の周辺で同期パルスとポーチの形を照合する。画像のテープ変位量を
		// 直接参照せず、復調できた同期信号から受像側の時計を求める。
		for (var offset = -80; offset <= 80; offset++) {
			let center = 2.35e-6 / LINE_PERIOD * f32(BASEBAND_SAMPLES) - 0.5 + f32(offset);
			let inside = (decodedAt(line, center - 8.0).x + decodedAt(line, center).x + decodedAt(line, center + 8.0).x) / 3.0;
			let outside = (decodedAt(line, center - 27.0).x + decodedAt(line, center + 27.0).x) * 0.5;
			let score = outside - inside;
			if (inside < -0.12 && outside > -0.12 && score > bestScore) {
				bestScore = score;
				measured = f32(offset);
				found = true;
			}
		}
		if (found) { receiverPhase = mix(receiverPhase, measured, 0.05); }
		if (uniforms.blueBackOnSignalLoss != 0u && line >= ACTIVE_LINE_START && line < ACTIVE_LINE_START + ACTIVE_LINE_COUNT) {
			for (var probe = 0u; probe < RECEPTION_PROBES; probe++) {
				let power = uncompensatedFmPower[line * RECEPTION_PROBES + probe];
				readableProbes += u32(power >= max(MIN_READABLE_FM_POWER, noisePowerFloor));
			}
			// 水平追従は弱い同期候補も使う。受信判定には同期先端と両側のポーチの
			// レベルを確認し、1H補償だけで復元された同期や雑音のピークを除く。
			if (found) {
				let center = 2.35e-6 / LINE_PERIOD * f32(BASEBAND_SAMPLES) - 0.5 + measured;
				let tips = vec3f(decodedAt(line, center - 8.0).x, decodedAt(line, center).x, decodedAt(line, center + 8.0).x);
				let porches = vec2f(decodedAt(line, center - 27.0).x, decodedAt(line, center + 27.0).x);
				let probe = u32((f32(line * BASEBAND_SAMPLES) + center + 0.5) * f32(RECEPTION_PROBES) / f32(BASEBAND_SAMPLES));
				if (all(abs(tips + 0.4) < vec3f(0.20)) && all(abs(porches) < vec2f(0.18)) && uncompensatedFmPower[probe] > noisePowerFloor) {
					reliableSyncLines++;
				}
			}
		}
		let timing = select(receiverPhase, mix(receiverPhase, measured, uniforms.timeBaseCorrection), found);
		var burst = vec2f(0.0);
		for (var sample = -4; sample <= 4; sample++) {
			burst += decodedAt(line, 6.9e-6 / LINE_PERIOD * f32(BASEBAND_SAMPLES) - 0.5 + timing + f32(sample)).yz;
		}
		burst /= 9.0;
		let amplitude = length(burst);
		var phase = 0.0;
		if (amplitude > 0.000001) { phase = atan2(burst.y, burst.x) * uniforms.chromaCorrection; }
		// バーストの位相から色を補正し、振幅からACCとcolor killerを駆動する。
		let gain = mix(1.0, min(3.0, 0.15 / max(amplitude, 0.000001)), uniforms.chromaCorrection);
		let lock = smoothstep(0.008, 0.035, amplitude);
		recovery[line] = vec4f(timing, phase, gain, lock);
	}
	// 有効走査行全体で、読めたFMと水平同期が両方とも乏しいときだけミュートする。
	// フィールドごとに上書きし、設定の切替やシーク後に青画面を持ち越さない。
	fieldReception.showBlueBack = u32(uniforms.blueBackOnSignalLoss != 0u &&
		readableProbes * 100u < 15u * ACTIVE_LINE_COUNT * RECEPTION_PROBES &&
		reliableSyncLines * 100u < 20u * ACTIVE_LINE_COUNT);
}

@compute @workgroup_size(1)
fn recoverVerticalSync() {
	fieldReception.verticalOffsetLines = 0.0;
	if (uniforms.verticalSyncRecovery == 0u) { return; }
	fieldReception.verticalOffsetLines = uniforms.freeRunningVerticalOffset;
	// 記録した垂直同期は半ライン周期の幅広いパルス6本。復調した輝度を半ラインずつ
	// 調べ、同期先端が長く続き、切れ込みでブランキングレベルに戻る波形を探す。
	// 水平同期は短すぎ、信号消失時に下限へ張り付いた輝度には切れ込みがない。
	var recentPulses = 0u;
	for (var halfLine = 0u; halfLine < u32(2.0 * FIELD_LINE_COUNT); halfLine++) {
		let start = halfLine * (BASEBAND_SAMPLES / 2u);
		var syncTips = 0u;
		var blankSamples = 0u;
		for (var tap = 0u; tap < 16u; tap++) {
			let level = decoded[start + (2u * tap + 1u) * (BASEBAND_SAMPLES / 64u)].x;
			if (level > -0.60 && level < -0.20) { syncTips++; }
			if (abs(level) < 0.14) { blankSamples++; }
		}
		let broadPulse = syncTips >= 10u && blankSamples >= 1u;
		recentPulses = ((recentPulses << 1u) | u32(broadPulse)) & 63u;
		// 6本中4本で捕捉する。先頭のパルスが消えた場合は、実際に読めた最初の
		// パルスが表示の基準になり、部分的な欠損でも半ライン単位の縦揺れが生じる。
		if (countOneBits(recentPulses) >= 4u) {
			fieldReception.verticalOffsetLines = 0.5 * f32(halfLine - firstLeadingBit(recentPulses));
			return;
		}
	}
}
