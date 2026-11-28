import { test } from 'node:test';
import { runEffectGpuTest } from './run-effect-gpu-test.mjs';

// 【高速の移動で連続した波が起こり、経過時間と履歴を扱える】
// 線分の中央も読み戻して端点だけが反応する回帰を防ぐ。描画間隔、停止、履歴リセットと領域外からの移動も確認する。
// クリックによる波紋の伝播と、毎フレーム届く押下履歴からの再発火防止を確認する。クリックと移動はそれぞれ独立して切り替える。
// 個別の強さを変えても発生済みの波はそのまま広がり、強さ0で受けた入力を後から再生しない。
// 自動発生の間隔と位置を確認し、描画を分割したり履歴をリセットしたりしたときも同じ位置から始まることを保証する。
// 自動波紋の強さは波紋ごとに異なり、ばらつきの設定で位置が変わらず、再描画で同じ強さになることを確認する。
// ステップ数が最も少ない品質でも毎秒30回まで発生し、それ以上の入力が上限に丸められることを確認する。
// 各品質の格子寸法と最初の波が出る時刻を確認し、静的設定が反映されず既定値で動く回帰を防ぐ。
test('simulates ripples from click drops, pointer trails and random drops on WebGPU', { skip: process.env.CHROME_PATH == null, timeout: 60000 }, async () => {
	await runEffectGpuTest(new URL('./helpers/interactive-ripples-simulation-gpu.ts', import.meta.url), 'run');
});
