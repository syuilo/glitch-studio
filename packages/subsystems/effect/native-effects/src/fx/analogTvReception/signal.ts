// 4 fscでは1Hがちょうど910サンプル、1フィールドは262.5H。
// 半ライン境界を含むフィールドを、水平同期に揃えた263行のメモリに収める。
export const samplesPerLine = 910;
export const rasterLines = 263;
export const activeLines = 240;
export const activeSamples = 754;
export const sampleRate = 315e6 / 22;
export const fieldRate = 60000 / 1001;
export const filterRadius = 24;
export const fieldSamples = 262.5 * samplesPerLine;
export const colorCycleSamples = 4 * fieldSamples;
export const rasterSamples = rasterLines * samplesPerLine;
// 先行する80 µsの反射、色差・VSBの2段のFIR、小数遅延の4点補間を覆う。
const filterMargin = 2 * filterRadius + 4;
export const transmitPrefix = Math.ceil(80e-6 * sampleRate) + filterMargin;
export const transmitSamples = transmitPrefix + rasterSamples + Math.ceil(rasterSamples * 500e-6) + filterMargin;

export function fieldTiming(time: number) {
	const position = time * fieldRate;
	const nearest = Math.round(position);
	// 例えば15フィールド目の時刻を秒にして戻すと14.999999999999998になる。
	// 境界の丸め誤差だけを吸収し、59.94 fpsで同じフィールドを二度表示するのを防ぐ。
	const field = Math.abs(position - nearest) <= 2 * Number.EPSILON * Math.abs(position) ? nearest : Math.floor(position);
	const parity = field & 1;
	// 奇数フィールドの作業領域は、フィールド境界の半ライン前にある水平原点から始まる。
	return { fieldSeed: field >>> 0, parity, startSample: field * fieldSamples - parity * samplesPerLine / 2 };
}

/** 同じ入力画像から4フィールドの連続放送を合成する。GPUへは短い整数だけを渡す。 */
export function transmitterOrigin(startSample: number) {
	return ((startSample - transmitPrefix) % colorCycleSamples + colorCycleSamples) % colorCycleSamples;
}

export function interferingStationClock(startSample: number, frequencyOffsetHz: number, clockOffsetPpm: number) {
	const rateError = clockOffsetPpm * 1e-6;
	const slip = startSample * rateError;
	const carrierTurns = startSample / sampleRate * frequencyOffsetHz;
	return {
		origin: transmitterOrigin(startSample + Math.floor(slip)),
		fraction: slip - Math.floor(slip), rateError,
		phase: carrierTurns - Math.floor(carrierTurns), turnsPerSample: frequencyOffsetHz / sampleRate,
	};
}

// 送信VSBと受信IFの規格に沿った近似応答を、独立した複素FIRへ変換する。
// 搬送波に対し非対称な側波帯の情報は虚部に残り、直交位相の反射の形を決める。
export function createBroadcastFilters() {
	const tapCount = 2 * filterRadius + 1;
	const bins = 512;
	const rf = new Float32Array(tapCount * 4);
	const chroma = new Float32Array(tapCount);
	const ramp = (value: number) => Math.min(1, Math.max(0, value));
	let transmitDc = 0;
	let receiveDc = 0;
	let chromaDc = 0;
	for (let tap = 0; tap < tapCount; tap++) {
		const offset = tap - filterRadius;
		const window = 0.5 + 0.5 * Math.cos(Math.PI * offset / filterRadius);
		for (let bin = -bins / 2; bin < bins / 2; bin++) {
			const frequencyMHz = bin / bins * sampleRate / 1e6;
			const upperEdge = ramp((4.4 - frequencyMHz) / 0.4);
			const transmit = upperEdge * ramp((frequencyMHz + 1.25) / 0.5);
			// ナイキストスロープの中央が映像搬送波。上下側波帯を検波後に加えると
			// 重複帯域も片側波帯域も同じ利得になる。
			const receive = upperEdge * ramp((frequencyMHz + 0.75) / 1.5);
			const angle = 2 * Math.PI * bin / bins * offset;
			const real = window * Math.cos(angle) / bins;
			const imag = window * Math.sin(angle) / bins;
			const index = tap * 4;
			rf[index] += transmit * real;
			rf[index + 1] += transmit * imag;
			rf[index + 2] += receive * real;
			rf[index + 3] += receive * imag;
			if (Math.abs(frequencyMHz) <= 0.6) chroma[tap] += real;
		}
		transmitDc += rf[tap * 4];
		receiveDc += rf[tap * 4 + 2];
		chromaDc += chroma[tap];
	}
	let receiveNoiseGainSquared = 0;
	for (let tap = 0; tap < tapCount; tap++) {
		const index = tap * 4;
		rf[index] /= transmitDc;
		rf[index + 1] /= transmitDc;
		rf[index + 2] /= receiveDc;
		rf[index + 3] /= receiveDc;
		chroma[tap] /= chromaDc;
		receiveNoiseGainSquared += rf[index + 2] ** 2 + rf[index + 3] ** 2;
	}
	// C/Nの雑音電力は受信帯域内で定義する。I・Q各成分の分散とIFの等価雑音帯域を織り込む。
	return { rf, chroma, noiseScale: 1 / Math.sqrt(2 * receiveNoiseGainSquared) };
}
