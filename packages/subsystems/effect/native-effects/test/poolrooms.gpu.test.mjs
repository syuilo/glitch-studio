import { test } from 'node:test';
import { runEffectGpuTest } from './run-effect-gpu-test.mjs';

// 【Poolroomsのレイマーチングで、時刻とSeedに対応する室内・水面を描画できる】
// 同じ時刻へのシークとタイル分割では画素が一致する。タイルの光沢と水面上下のコースティクスは設定の切替で確認する。
// カメラを固定した縦長の画像も描画し、波の動きがカメラの座標や縦横比に依存しないことを確認する。
// 暗い通路では、懐中電灯の強度が照射範囲内の明るさに反映され、外側に光が漏れないことも確かめる。
// 光源サイズを変えたときは釉薬の反射が集まり、拡散光の画素は一致する。
// 天窓の直射を受けた床は、釉薬のある壁タイルにも映り込む。
// 天窓の間接光はSeedごとに1回計算し、初回フレームが送信されなかった場合は作り直す。
// 大部屋と水没通路は区画境界をまたぐ。アーチより高いレイと水面下のレイを通し、境界に偽の壁がないことを確認する。
// 広間の柱列と水面、橋の床とその下の空間、横窓から水面へ届く直射と間接光も同じシェーダーで確認する。
// 水面で反射する光は柱やプールの縁を貫かず、カメラを固定したままでも壁と天井で模様が動く。
test('ray marches the seeded Poolrooms with deterministic seeking, tiling, and controllable lighting', { skip: process.env.CHROME_PATH == null }, () =>
	runEffectGpuTest(new URL('./helpers/poolrooms-gpu.ts', import.meta.url), 'run'));
