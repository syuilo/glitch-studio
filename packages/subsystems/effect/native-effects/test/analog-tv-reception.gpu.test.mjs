import { test } from 'node:test';
import { runEffectGpuTest } from './run-effect-gpu-test.mjs';

// 【NTSC-Jの受信画像を既知の放送パターンで検査する】
// 送信・伝搬・検波・同期・復調を通した結果を読む。サンプル周期や搬送波の符号が
// 違っていてもそれらしく見えるので、ゴースト位置、独立局の走査とビート、局所放電、
// 色・白黒縞への応答を数値で確認する。すべての妨害が共存する状態でもシークを検証する。
test('receives NTSC-J stations with independent clocks, moving multipath and impulse noise on WebGPU', { skip: process.env.CHROME_PATH == null, timeout: 90000 }, async () => {
	await runEffectGpuTest(new URL('./helpers/analog-tv-reception-gpu.ts', import.meta.url), 'run', 75000);
});
