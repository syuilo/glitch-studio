import { rasterLines, rasterSamples, sampleRate, samplesPerLine, transmitPrefix, filterRadius } from './signal.ts';

const lightSpeed = 299792458;

/** 平面波を受ける散乱体が、入射方向に垂直な面内を一定速度で通過する。
 * 送信側の行路長は一定なので、受信点までの距離がそのまま直接波との行路差となる。
 * 位相を倍精度でラインごとに折り返し、GPUでの巨大な絶対時刻・搬送周波数の積を避ける。 */
export function movingReflectionPath(knots: Float32Array, startSample: number, closestTime: number, speed: number,
	closestDistance: number, carrierMHz: number, peakAmplitude: number) {
	const startTime = startSample / sampleRate - closestTime;
	const distanceAt = (t: number) => Math.hypot(closestDistance, speed * t);
	const firstDelay = distanceAt(startTime) / lightSpeed * sampleRate;
	const lastDelay = distanceAt(startTime + rasterSamples / sampleRate) / lightSpeed * sampleRate;
	// 近距離は主局のRFをそのまま使う。遠方は遅延時刻の送信窓を生成し、
	// フィールドの先頭値で埋めたり、通過時刻からの経過時間に比例したバッファを持ったりしない。
	const referenceDelay = Math.max(firstDelay, lastDelay) <= transmitPrefix - 2 * filterRadius - 4 ? 0 : Math.floor(firstDelay);
	for (let line = 0; line <= rasterLines; line++) {
		const distance = distanceAt(startTime + line * samplesPerLine / sampleRate);
		const delaySeconds = distance / lightSpeed;
		const phase = -delaySeconds * carrierMHz * 1e6;
		knots.set([delaySeconds * sampleRate - referenceDelay, phase - Math.floor(phase), peakAmplitude * closestDistance / distance, 0], line * 4);
	}
	return referenceDelay;
}

export const pulseTailSamples = 24;
export const maxPulseRate = 20000;
// 1区間に1事象。1Hに尾が掛かるものを含め、この数の区間しか交差しない。
export const pulseSlotsPerLine = Math.ceil((samplesPerLine + pulseTailSamples) / sampleRate * maxPulseRate) + 1;

function eventRandom(slot: number, seed: number) {
	let h = (slot ^ seed) >>> 0;
	h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
	h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
	return (((h ^ (h >>> 16)) >>> 0) + 0.5) / 0x100000000;
}

/** 周期ごとに1回放電し、規則性を下げるほど発生時刻をその区間内でばらつかせる。
 * フィールド外で始まったパルスも尾まで含め、同じ時刻のRFに常に同じ妨害を加える。 */
export function writeImpulseEvents(events: Float32Array, startSample: number, rate: number, regularity: number, seed: number) {
	events.fill(0);
	if (rate <= 0) return;
	const period = sampleRate / rate;
	const startCycle = startSample / period;
	const firstSlot = Math.floor(startCycle) - 1;
	const firstSlotOffset = Math.floor(startCycle) - startCycle - 1;
	const slotCount = Math.ceil(rasterSamples / period) + 2;
	const counts = new Uint8Array(rasterLines);
	for (let i = 0; i < slotCount; i++) {
		const slot = firstSlot + i;
		const fraction = 0.5 + (eventRandom(slot, seed) - 0.5) * (1 - regularity);
		const onset = (firstSlotOffset + i + fraction) * period;
		const phase = 2 * Math.PI * eventRandom(slot, seed ^ 0x94d049bb);
		const firstLine = Math.max(0, Math.floor(onset / samplesPerLine));
		const lastLine = Math.min(rasterLines - 1, Math.floor((onset + pulseTailSamples) / samplesPerLine));
		for (let line = firstLine; line <= lastLine; line++) {
			const index = (line * pulseSlotsPerLine + counts[line]++) * 4;
			events.set([onset - line * samplesPerLine, Math.cos(phase), Math.sin(phase), 0], index);
		}
	}
}
