import { test } from 'node:test';
import { runEffectGpuTest } from './run-effect-gpu-test.mjs';

// 【Chrome Draperyの出力色・時刻・画角・画質・タイル境界をWebGPUで検証する】
// 既定値での描画だけでは、二重のsRGB変換、時刻の積算、タイル内座標による映り込みのずれを検出できない。
// 実際の登録とパラメータ評価を経由して、HDRとStudio、シーク前後、分割描画と通常描画を比較する。
test('renders deterministic Chrome Drapery in Studio and HDR with seamless tiles', { skip: process.env.CHROME_PATH == null, timeout: 60000 }, () =>
	runEffectGpuTest(new URL('./chrome-drapery-browser.mjs', import.meta.url), 'run', 45000));
