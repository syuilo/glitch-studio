const UINT32_RANGE = 0x100000000;

// 32bit整数の演算でbitを混ぜ、超越関数の実装や乱数生成器の状態に依存しない値を得る。
function mixUint32(value: number): number {
	let mixed = Math.imul(value ^ (value >>> 16), 0x85ebca6b);
	mixed = Math.imul(mixed ^ (mixed >>> 13), 0xc2b2ae35);
	return (mixed ^ (mixed >>> 16)) >>> 0;
}

/** 安全な整数のindexとseedから、呼び出し順に依存しない0以上1未満の疑似乱数を返す。 */
export function randomAt(index: number, seed: number): number {
	// JSのbit演算だけでは上位bitが失われ、2^32離れたindexやseedが同じになる。
	// 符号付きの整数を下位32bitと残りの上位bitに分け、順序を保って両方を混ぜる。
	let hash = mixUint32(0x9e3779b9 ^ (index >>> 0));
	hash = mixUint32(hash ^ Math.floor(index / UINT32_RANGE));
	hash = mixUint32(hash ^ (seed >>> 0));
	return mixUint32(hash ^ Math.floor(seed / UINT32_RANGE)) / UINT32_RANGE;
}

/** 小数部を取り除き、安全な整数に収まらない値はseed 0として扱う。 */
export function normalizeRandomSeed(value: number): number {
	const seed = Math.trunc(value);
	return Number.isSafeInteger(seed) ? seed : 0;
}
