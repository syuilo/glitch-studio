import { test } from 'node:test';
import { runEffectGpuTest } from './run-effect-gpu-test.mjs';

// 【画像の色で渦が育ち、初期化・品質・固定ステップが反映される】
// 画像の差し替えが履歴に混ざる回帰や、複数ステップの描画で同じ回転角を使う回帰を防ぐ。
// 全品質で格子寸法が変わり、最大の格子でもタイル描画で移流できることを確認する。
// 透明度とHDRを画像として扱えることも確認する。
// レートごとの更新間隔、移流量と駆動量の換算、高レート・高倍率での追いつきを確認する。
// 注入時に描画ごとの入力が反映され、各レートで同じシミュレーション時間に同じ割合だけ色と透明度が混ざることを確認する。
// ポインターの軌跡が半径内の色を移動方向に運び、固定ステップの分割や一時停止で重複して適用される回帰を防ぐ。
// 軌跡への注入が引き寄せと全体注入から独立し、現在の色と透明度を指定した半径内だけに加えることを確認する。
// マスクによる注入は画素ごとの混合率を使い、値が1の場所で過去の色や透明度が残る回帰を防ぐ。
// 数値のマスクと全体注入・ポインター注入の併用も確認する。
// 閉じた境界で端からの回り込みと壁に垂直な移動を抑え、壁に沿う移動を保つことを確認する。
test('advects Color Vortex history using image colors and a fixed simulation step', { skip: process.env.CHROME_PATH == null, timeout: 60000 }, async () => {
	await runEffectGpuTest(new URL('./helpers/color-vortex-gpu.ts', import.meta.url), 'run');
});
