import { test } from 'node:test';
import { runEffectGpuTest } from './run-effect-gpu-test.mjs';

// 【Poolroomsのレイマーチングで、時刻とSeedに対応する室内・水面を描画できる】
// 同じ時刻へのシークとタイル分割では画素が一致する。タイルの光沢と水面上下のコースティクスは設定の切替で確認する。
// カメラを固定した縦長の画像も描画し、波の動きがカメラの座標や縦横比に依存しないことを確認する。
test('ray marches the seeded Poolrooms with deterministic seeking, tiling, and animated water', { skip: process.env.CHROME_PATH == null }, () =>
	runEffectGpuTest(new URL('./helpers/poolrooms-gpu.ts', import.meta.url), 'run'));
