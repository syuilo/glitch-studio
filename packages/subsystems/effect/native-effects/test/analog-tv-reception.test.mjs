import assert from 'node:assert/strict';
import { test } from 'node:test';
import { colorCycleSamples, createBroadcastFilters, fieldRate, fieldTiming, filterRadius, interferingStationClock, rasterLines, rasterSamples, sampleRate, samplesPerLine, transmitPrefix, transmitterOrigin } from '../src/fx/analogTvReception/signal.ts';
import { movingReflectionPath, pulseSlotsPerLine, pulseTailSamples, writeImpulseEvents } from '../src/fx/analogTvReception/propagation.ts';

// 【半ラインの境界でも副搬送波の位相が連続する】
// 奇数フィールドはメモリ上の水平原点と送信開始時刻が異なる。ここを丸めると
// 4フィールド周期の偽色の動きが変わり、負の時刻へのシークで走査位置も逆転する。
test('keeps the four-field subcarrier phase across positive and negative half-line boundaries', () => {
	for (let field = -6; field < 7; field++) {
		const timing = fieldTiming((field + 0.25) / fieldRate);
		const phaseAtFieldStart = (transmitterOrigin(timing.startSample) + transmitPrefix + timing.parity * samplesPerLine / 2) & 3;
		assert.equal(phaseAtFieldStart, (field * 262.5 * samplesPerLine) & 3);
		assert.equal(timing.parity, field & 1);
	}
});

// 【独立局の走査時計と搬送波の位相を絶対時刻から再構成する】
// 半ラインや4フィールドをまたいでも両方の位相を連続させる。片方の周波数差を
// 他方にも適用すると、画像の流れとビート縞を独立して操作できなくなる。
test('keeps scan drift separate from carrier beat across station clock wraps', () => {
	for (const field of [-201, -1, 0, 1, 200, 200001]) {
		const { startSample } = fieldTiming((field + 0.5) / fieldRate);
		for (const ppm of [-500, 0, 37.5, 500]) {
			const clock = interferingStationClock(startSample, -1234.5, ppm);
			const other = interferingStationClock(startSample, 502, ppm);
			assert.equal(clock.origin, other.origin);
			assert.equal(clock.fraction, other.fraction);
			for (const n of [0, rasterSamples - 1]) {
				const reconstructed = clock.origin + transmitPrefix + n * (1 + clock.rateError) + clock.fraction;
				const expected = (startSample + n) * (1 + ppm * 1e-6);
				const difference = (reconstructed - expected) / colorCycleSamples;
				assert.ok(Math.abs(difference - Math.round(difference)) * colorCycleSamples < 0.00003);
				const phase = clock.phase + n * clock.turnsPerSample - (startSample + n) / sampleRate * -1234.5;
				assert.ok(Math.abs(phase - Math.round(phase)) < 1e-7);
			}
		}
	}
});

// 【移動経路の遅延・搬送波位相・減衰を同一の行路差に結び付ける】
// 最接近を挟んだ対称位置で同じ干渉となり、遠距離用の送信窓へ切り替わっても
// サンプル位置と位相が保たれることを物理単位で確認する。
test('ties moving reflection delay, carrier phase and voltage to the same path', () => {
	const knots = new Float32Array((rasterLines + 1) * 4);
	for (const t of [-100, -2, 0, 2, 100]) {
		const shift = movingReflectionPath(knots, t * sampleRate, 0, 400, 100, 600, 0.5);
		assert.equal(shift > 0, Math.abs(t) === 100);
		for (const line of [0, 1, rasterLines]) {
			const distance = Math.hypot(100, (t + line * samplesPerLine / sampleRate) * 400);
			const seconds = distance / 299792458;
			const index = 4 * line;
			assert.ok(Math.abs(knots[index] + shift - seconds * sampleRate) < 0.0001);
			const phase = knots[index + 1] + seconds * 600e6;
			assert.ok(Math.abs(phase - Math.round(phase)) < 1e-6);
			assert.ok(Math.abs(knots[index + 2] - 50 / distance) < 1e-6);
		}
	}
});

// 【放電の周期・ジッタ・走査線をまたぐ尾は描画の区切りに依存しない】
// 波形がラインやフィールドの境界で消えたり、シークごとに別の時刻に再抽選されたり
// するのを防ぐため、同じ区間を異なる開始サンプルから生成して比較する。
test('places seeded impulses on the continuous RF clock including pulses crossing line boundaries', () => {
	const period = samplesPerLine * 2 - 8;
	const stride = pulseSlotsPerLine * 4;
	const pulses = new Float32Array(rasterLines * stride);
	const shifted = pulses.slice();
	writeImpulseEvents(pulses, 0, sampleRate / period, 1, 37);
	assert.equal(pulses[0], samplesPerLine - 4);
	assert.equal(pulses[stride], -4);
	assert.equal(pulses[stride + 1], pulses[1]);
	assert.ok(pulseTailSamples > 4);
	for (const rate of [77, 20000]) {
		writeImpulseEvents(pulses, -190 * samplesPerLine, rate, 0.2, 37);
		writeImpulseEvents(shifted, -189 * samplesPerLine, rate, 0.2, 37);
		assert.deepEqual(pulses.subarray(stride), shifted.subarray(0, -stride));
	}
});

// 【59.94 fpsで再生するとき、秒への変換で境界のフィールドを落とさない】
// 絶対時刻の積をそのまま切り捨てると、ごく小さい丸め誤差で前のフィールドを
// 二度表示してしまう。境界より1 µs前の時刻は通常どおり前のフィールドに属する。
test('selects the intended field on exact NTSC timing boundaries', () => {
	for (let field = -200; field <= 200; field++) {
		const time = field * 1001 / 60000;
		assert.equal(fieldTiming(time).fieldSeed, field >>> 0);
		assert.equal(fieldTiming(time - 1e-6).fieldSeed, (field - 1) >>> 0);
	}
});

// 【検波後の利得と受信帯域内の雑音電力を揃える】
// VSBの虚部を落とすと直交位相の反射が再現できない。IFの雑音帯域を無視すると
// 同じC/Nの設定でもフィルタの変更に伴い、砂嵐と同期外れの発生点が動いてしまう。
test('preserves the video passband and calibrates C/N after the asymmetric IF filter', () => {
	const { rf, chroma, noiseScale } = createBroadcastFilters();
	function response(frequency, pair) {
		let real = 0;
		let imaginary = 0;
		for (let k = -filterRadius; k <= filterRadius; k++) {
			const angle = -2 * Math.PI * frequency / sampleRate * k;
			const index = (k + filterRadius) * 4 + pair;
			real += rf[index] * Math.cos(angle) - rf[index + 1] * Math.sin(angle);
			imaginary += rf[index] * Math.sin(angle) + rf[index + 1] * Math.cos(angle);
		}
		return Math.hypot(real, imaginary);
	}
	for (const f of [0, 0.25e6, 0.75e6, 2e6, 3.58e6]) {
		const upper = response(f, 0) * response(f, 2);
		const lower = response(-f, 0) * response(-f, 2);
		assert.ok(Math.abs((upper + lower) / 2 - 1) < 0.035, `video response at ${f} Hz`);
	}
	assert.ok(response(-2e6, 0) < 0.01 && response(2e6, 0) > 0.99);
	assert.ok(Math.abs(chroma.reduce((sum, x) => sum + x, 0) - 1) < 1e-5);
	const noisePower = rf.reduce((sum, x, i) => sum + (i % 4 >= 2 ? x * x : 0), 0);
	assert.ok(Math.abs(2 * noiseScale ** 2 * noisePower - 1) < 1e-6);
});
