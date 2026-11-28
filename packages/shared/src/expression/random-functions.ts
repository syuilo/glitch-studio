import { randomAt } from '../utility/random-at.ts';

declare const USE_RANDOM_EXPRESSION: boolean;
declare const USE_NOISE_EXPRESSION: boolean;

function random(...args: unknown[]): number {
	const [index, seed = 0] = args;
	if (args.length < 1 || args.length > 2 || typeof index !== 'number' || !Number.isSafeInteger(index)
		|| typeof seed !== 'number' || !Number.isSafeInteger(seed)) {
		throw new Error('RANDOM requires a safe integer index and an optional safe integer seed');
	}
	return randomAt(index, seed);
}

function noise(...args: unknown[]): number {
	const [coordinate, seed = 0] = args;
	if (args.length < 1 || args.length > 2 || typeof coordinate !== 'number' || !Number.isFinite(coordinate)
		|| typeof seed !== 'number' || !Number.isSafeInteger(seed)) {
		throw new Error('NOISE requires a finite coordinate and an optional safe integer seed');
	}
	const leftIndex = Math.floor(coordinate);
	const fraction = coordinate - leftIndex;
	// Gradient Noiseは格子点で0になる。安全な整数を超える有限値も、小数部を表せないのでここに含まれる。
	// 先に処理することで、その範囲で隣の格子点を計算したり、不正確な整数をhashへ渡したりしない。
	if (fraction === 0) return 0;

	// 隣り合う格子点に決定的な勾配を割り当て、各格子点からの距離との積を補間する1次元Perlin Noise。
	// 値自体を補間するValue Noiseと異なり、格子点を越えても勾配を保つので、そこで毎回停止しない。
	const leftGradient = randomAt(leftIndex, seed) * 2 - 1;
	const rightGradient = randomAt(leftIndex + 1, seed) * 2 - 1;
	// 5次の補間率は端点で1階・2階微分が0になるため、区間の境界でも滑らかに繋がる。
	const weight = fraction * fraction * fraction * (fraction * (fraction * 6 - 15) + 10);
	// 勾配の絶対値は1以下で、補間後の絶対値は最大1/2。2倍して出力を-1〜1に収める。
	return 2 * ((1 - weight) * leftGradient * fraction + weight * rightGradient * (fraction - 1));
}

// 時刻・プロパティ・呼び出し回数に依存しない共通関数。式エンジンへの公開はパラメータ評価器が行う。
export const randomExpressionFunctions = {
	...(typeof USE_RANDOM_EXPRESSION === 'undefined' || USE_RANDOM_EXPRESSION ? { RANDOM: random } : {}),
	...(typeof USE_NOISE_EXPRESSION === 'undefined' || USE_NOISE_EXPRESSION ? { NOISE: noise } : {}),
};
