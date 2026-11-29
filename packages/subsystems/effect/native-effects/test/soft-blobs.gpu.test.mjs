import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runEffectGpuTest } from './run-effect-gpu-test.mjs';

// 【配列で配置するにじみが同じ時刻・設定で同じ画像になる】
// 要素数の変更や空配列、並べ替えで座標・色・位相がずれないことを実際のWebGPU出力で確認する。
// 半透明の重なり、HDR・負のRGB、横長・縦長での等方性、描画側の時刻から独立したTimeも検証する。
test('renders editable soft blobs with order-independent coverage on WebGPU', { skip: process.env.CHROME_PATH == null, timeout: 60000 }, async t => {
	const checks = await runEffectGpuTest(new URL('./helpers/soft-blobs-gpu.ts', import.meta.url), 'run');
	assert.deepEqual(checks, ['array length', 'premultiplied overlap', 'time', 'aspect ratio and size reference']);
	t.diagnostic(checks.join(', '));
});
