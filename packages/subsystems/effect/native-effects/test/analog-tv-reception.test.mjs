import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBroadcastFilters, fieldRate, fieldTiming, filterRadius, sampleRate, samplesPerLine } from '../src/fx/analogTvReception/signal.ts';

// 【半ラインの境界でも副搬送波の位相が連続する】
// 奇数フィールドはメモリ上の水平原点と送信開始時刻が異なる。ここを丸めると
// 4フィールド周期の偽色の動きが変わり、負の時刻へのシークで走査位置も逆転する。
test('keeps the four-field subcarrier phase across positive and negative half-line boundaries', () => {
	for (let field = -6; field < 7; field++) {
		const timing = fieldTiming((field + 0.25) / fieldRate);
		const phaseAtFieldStart = (timing.carrierQuarter + timing.parity * samplesPerLine / 2) & 3;
		assert.equal(phaseAtFieldStart, (field * 262.5 * samplesPerLine) & 3);
		assert.equal(timing.parity, field & 1);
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
