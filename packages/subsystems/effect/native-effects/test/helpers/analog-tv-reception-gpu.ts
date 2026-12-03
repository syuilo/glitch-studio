import { textureShaderInput } from '@gs/shared/gpu/shader-input.ts';
import vertexCode from '@gs/shared/gpu/vertex.wgsl?raw';
import definition from '../../src/fx/analogTvReception/_def_.ts';
import implementation from '../../src/fx/analogTvReception/_impl_.ts';
import { activeLines, activeSamples, fieldSamples, fieldTiming, sampleRate, samplesPerLine } from '../../src/fx/analogTvReception/signal.ts';
import { nativeEffectProbe } from './native-effect-probe.ts';

function check(condition: boolean, description: string) {
	if (!condition) throw new Error(description);
}

export async function run() {
	const adapter = await navigator.gpu.requestAdapter();
	if (adapter == null) throw new Error('WebGPU adapter unavailable');
	const device = await adapter.requestDevice();
	const gpu = { device, defaultVertexShaderModule: device.createShaderModule({ code: vertexCode }), enable32bitDataTextures: false };
	const probe = nativeEffectProbe(definition, implementation);
	const width = 768;
	const resolution = { width, height: 32 };
	const output = probe.createTexture('output', { wgpu: gpu, resolution });
	const alternate = probe.createTexture('output', { wgpu: gpu, resolution: { width: width / 3, height: resolution.height * 3 } });
	const effect = probe.place(gpu);
	const bytesPerRow = width * 8;
	const readback = device.createBuffer({ size: bytesPerRow * resolution.height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
	const pattern = device.createTexture({ size: [activeSamples, 1], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
	const bandWidth = 32;
	const band = device.createTexture({ size: [bandWidth, activeLines], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
	const input = textureShaderInput(pattern, { fitMode: 'stretch', wrapMode: 'clamp', filterMode: 'nearest' });
	function setPattern(colorAt: (x: number) => number[]) {
		const data = new Float16Array(activeSamples * 4);
		for (let x = 0; x < activeSamples; x++) data.set([...colorAt(x), 1], x * 4);
		device.queue.writeTexture({ texture: pattern }, data, { bytesPerRow: activeSamples * 8 }, [activeSamples, 1]);
	}
	async function render(params: Record<string, unknown>, hostTime = 0, target = output) {
		device.pushErrorScope('validation');
		const encoder = device.createCommandEncoder();
		await effect.draw({ params: { input, reflectionLevel: -80, carrierToNoise: 80, ...params }, outputs: { output: target }, commandEncoder: encoder, time: hostTime });
		encoder.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow: target.width * 8 }, [target.width, target.height]);
		device.queue.submit([encoder.finish()]);
		const error = await device.popErrorScope();
		if (error != null) throw new Error(error.message);
		await readback.mapAsync(GPUMapMode.READ);
		const data = new Float16Array(readback.getMappedRange().slice(0));
		readback.unmap();
		check(data.every((value, i) => Number.isFinite(value) && (i % 4 !== 3 || value === 1)), 'finite opaque SDR output');
		return data;
	}
	const middle = (x: number) => (16 * width + x) * 4;
	const near = (actual: number, expected: number, tolerance: number, label: string) =>
		check(Math.abs(actual - expected) < tolerance, `${label}: ${actual} (expected ${expected})`);
	try {
		const bars = [[0.8, 0.8, 0.8], [0.8, 0.8, 0.04], [0.04, 0.8, 0.8], [0.04, 0.8, 0.04], [0.8, 0.04, 0.8], [0.8, 0.04, 0.04], [0.04, 0.04, 0.8], [0.04, 0.04, 0.04]];
		setPattern(x => bars[Math.floor(x / activeSamples * 8)]);
		// 4フィールドとも受信側で同じ色相を取り戻す。負の時刻でも位相の向きを維持する。
		for (const field of [-1, 0, 1, 2]) {
			const data = await render({ time: (field + 0.5) * 1001 / 60000 });
			for (const [i, bar] of bars.entries()) {
				const offset = middle((i + 0.5) * width / 8);
				bar.forEach((component, channel) => near(data[offset + channel], component, 0.035, `field ${field}, bar ${i}, RGB ${data.slice(offset, offset + 3)}`));
			}
		}
		const onBackground = await render({ input: [1, 0, 0, 0.5], backgroundColor: [0, 0, 0.5, 1] });
		near(onBackground[middle(300)], 0.5, 0.02, 'red coverage');
		near(onBackground[middle(300) + 2], 0.25, 0.02, 'linear background composite');
		const hdr = await render({ input: [3, -0.25, 0.25, 1] });
		near(hdr[middle(300)], 1, 0.035, 'SDR reference white');
		near(hdr[middle(300) + 1], 0, 0.01, 'SDR reference black');

		// グレー背景上の白い棒。反射位相を反転させると負のゴーストも測定できる。
		setPattern(x => Array(3).fill(x >= 180 && x < 192 ? 0.85 : 0.18));
		const linePeriodUs = samplesPerLine / sampleRate * 1e6;
		for (const delay of [2, 4, linePeriodUs + 2]) {
			const echoed = await render({ reflectionLevel: -10, reflectionDelay: delay });
			const expectedCenter = (186 + (delay % linePeriodUs) * sampleRate / 1e6) * width / activeSamples;
			const background = echoed[middle(350)];
			let weight = 0;
			let moment = 0;
			for (let x = 204; x < 280; x++) {
				const excess = Math.max(0, echoed[middle(x)] - background - 0.015);
				weight += excess;
				moment += x * excess;
			}
			check(weight > 0.35, 'visible positive ghost');
			near(moment / weight, expectedCenter, 2, 'ghost delay in microseconds');
			const inverted = await render({ reflectionLevel: -10, reflectionDelay: delay, reflectionPhase: 0.5 });
			check(inverted[middle(Math.round(expectedCenter))] < inverted[middle(350)] - 0.035, 'negative ghost');
			const quadrature = await render({ reflectionLevel: -10, reflectionDelay: delay, reflectionPhase: 0.25 });
			const leftEdge = quadrature[middle(Math.round(expectedCenter) - 5)];
			const rightEdge = quadrature[middle(Math.round(expectedCenter) + 5)];
			check(Math.abs(leftEdge - rightEdge) > 0.03, 'quadrature ghost changes the edge shape');
		}

		// 副搬送波の帯域に入る白黒縞は、ライン間で同じなら1Hコムで偽色が減る。
		setPattern(x => Array(3).fill(x % 4 < 2 ? 0.1 : 0.8));
		const notch = await render({ separation: 'notch' });
		const comb = await render({ separation: 'comb' });
		function falseColor(data: Float16Array) {
			let sum = 0;
			for (let y = 2; y < resolution.height - 2; y++) {
				for (let x = 32; x < width - 32; x++) {
					const i = (y * width + x) * 4;
					sum += Math.abs(data[i] - data[i + 2]) + Math.abs(data[i] - data[i + 1]);
				}
			}
			return sum / ((width - 64) * (resolution.height - 4));
		}
		check(falseColor(notch) > 0.15 && falseColor(comb) < falseColor(notch) * 0.1, 'Y/C separation suppresses cross-color');

		const gray = { input: [0.3, 0.3, 0.3, 1], seed: 91, time: 2 };
		const snowy = await render({ ...gray, carrierToNoise: -4 });
		const nextField = await render({ ...gray, carrierToNoise: -4, time: 2.1 });
		check(snowy.some((v, i) => v !== nextField[i]), 'new field produces different noise');
		const replay = await render({ ...gray, carrierToNoise: -4 }, 18);
		check(snowy.every((v, i) => v === replay[i]), 'seek-independent receiver');
		let noisePower = 0;
		for (let i = 0; i < snowy.length; i += 4) noisePower += (snowy[i] - 0.3) ** 2;
		check(noisePower * 4 / snowy.length > 0.015, 'weak carrier produces snow');
		check(falseColor(snowy) < 0.025, 'color killer suppresses unlocked chroma');
		const resized = await render({ ...gray, carrierToNoise: -4 }, 0, alternate);
		// 横を1/3、縦を3倍にすると、両出力に共通の画素中心がある。
		// 雑音やライン時計が描画サイズで変わらないことを同じ信号位置で測る。
		for (let y = 0; y < resolution.height; y++) {
			for (let x = 0; x < alternate.width; x++) {
				near(resized[((3 * y + 1) * alternate.width + x) * 4], snowy[(y * width + 3 * x + 1) * 4], 0.001, 'fixed broadcast raster');
			}
		}

		// 同じ雑音で水平ループの帯域だけを変え、縦縞の水平位相を測る。
		// 雪粒の位置を輪郭の揺れと誤認しないよう、走査線全体で基本波を相関検出する。
		const stripes = 8;
		setPattern(x => Array(3).fill(Math.cos(2 * Math.PI * stripes * (x + 0.5) / activeSamples) > 0 ? 0.8 : 0.04));
		function phaseVariance(picture: Float16Array) {
			const positions: number[] = [];
			for (let y = 2; y < resolution.height - 2; y++) {
				let real = 0;
				let imaginary = 0;
				for (let x = 0; x < width; x++) {
					const angle = 2 * Math.PI * stripes * (x + 0.5) / width;
					const value = picture[(y * width + x) * 4];
					real += value * Math.cos(angle);
					imaginary += value * Math.sin(angle);
				}
				positions.push(Math.atan2(imaginary, real));
			}
			const mean = positions.reduce((sum, x) => sum + x, 0) / positions.length;
			return positions.reduce((sum, x) => sum + (x - mean) ** 2, 0) / positions.length;
		}
		const narrow = phaseVariance(await render({ carrierToNoise: 6, horizontalBandwidth: 20 }));
		const wide = phaseVariance(await render({ carrierToNoise: 6, horizontalBandwidth: 2000 }));
		check(wide > narrow, `horizontal tracking follows measured sync jitter: ${wide} vs ${narrow}`);

		// 第2局だけに縦棒を放送する。クロック偏差を正にすると第2局の送信が先に進み、
		// 同じ字幕が主局の走査線上では左へ動く。搬送周波数差はここではゼロに固定する。
		setPattern(x => Array(3).fill(x >= 356 && x < 380 ? 0.85 : 0.18));
		const station = { input: [0.18, 0.18, 0.18, 1], interferingInput: input, interferingLevel: -8, carrierOffset: 0, time: 1.005 };
		function barCenter(picture: Float16Array) {
			const background = picture[middle(250)];
			let weight = 0;
			let moment = 0;
			for (let x = 280; x < 450; x++) {
				const excess = Math.max(0, picture[middle(x)] - background - 0.015);
				weight += excess;
				moment += x * excess;
			}
			check(weight > 0.5, 'second station carries its own picture');
			return moment / weight;
		}
		const aligned = barCenter(await render({ ...station, scanClockOffset: 0 }));
		const advanced = barCenter(await render({ ...station, scanClockOffset: 3 }));
		near(aligned - advanced, 3e-6 * sampleRate * width / activeSamples, 3, 'station clock drift in samples');
		// 妨害局が主局より5フィールド以上進むと、色周期を一周し奇偶も変わる。
		// 水平位置だけをずらす近似では、画面中央の明るい横帯が上へ移動しない。
		const horizontalBand = new Float16Array(4 * bandWidth * activeLines);
		for (let y = 0; y < activeLines; y++) {
			for (let x = 0; x < bandWidth; x++) {
				const gray = x >= 8 && x < 26 && y >= 110 && y < 145 ? 0.85 : 0.18;
				horizontalBand.set([gray, gray, gray, 1], 4 * (y * bandWidth + x));
			}
		}
		device.queue.writeTexture({ texture: band }, horizontalBand, { bytesPerRow: bandWidth * 8 }, [bandWidth, activeLines]);
		const verticalStation = { ...station, interferingInput: textureShaderInput(band, { fitMode: 'stretch', wrapMode: 'clamp', filterMode: 'nearest' }), time: 200 };
		const ppm = (5 * fieldSamples + 39.5 * samplesPerLine) / fieldTiming(verticalStation.time).startSample * 1e6;
		async function bandCenter(scanClockOffset: number) {
			const picture = await render({ ...verticalStation, scanClockOffset });
			// 別局の同期やブランキングも流れて受像機の利得が変わるため、同じ送信時計で
			// 無地を放送した対照画像を使い、入力した帯に由来する明るさだけを測定する。
			const reference = await render({ ...verticalStation, scanClockOffset, interferingInput: station.input });
			let sum = 0;
			let moment = 0;
			for (let y = 4; y < resolution.height - 3; y++) {
				const index = (y * width + 380) * 4;
				const light = Math.max(0, picture[index] - reference[index] - 0.015);
				sum += light;
				moment += y * light;
			}
			check(sum > 0.1, 'received horizontal band');
			return moment / sum;
		}
		const alignedBand = await bandCenter(0);
		const advancedBand = await bandCenter(ppm);
		near(alignedBand - advancedBand, 39.5 / activeLines * resolution.height, 1.1, 'independent station field timing');
		const flatStation = { ...station, interferingInput: station.input, scanClockOffset: 0 };
		const alignedGray = await render(flatStation);
		const beat = await render({ ...flatStation, carrierOffset: 2 * sampleRate / samplesPerLine });
		function beatMagnitude(picture: Float16Array) {
			// 一定輝度の2局に2H⁻¹の搬送波差を与え、中央の1周期からビート成分を検出する。
			const period = samplesPerLine / 2 * width / activeSamples;
			let real = 0;
			let imaginary = 0;
			for (let x = 100; x < 100 + Math.round(period); x++) {
				const angle = 2 * Math.PI * x / period;
				real += picture[middle(x)] * Math.cos(angle);
				imaginary += picture[middle(x)] * Math.sin(angle);
			}
			return Math.hypot(real, imaginary) / period;
		}
		check(beatMagnitude(beat) > beatMagnitude(alignedGray) + 0.03, 'RF carrier difference produces the predicted beat');

		// 速度0の反射体は同じ経路差の静止反射と等価。周波数を選び、同相と逆相を両方確認する。
		for (const phase of [0, 0.5]) {
			const fixed = await render({ reflectionLevel: -8, reflectionDelay: 2, reflectionPhase: phase });
			const stationary = await render({ movingReflectionLevel: -8, reflectorSpeed: 0, closestDistance: 299792458 * 2e-6, visionCarrier: 600 + phase / 2 });
			check(stationary.every((v, i) => Math.abs(v - fixed[i]) < 0.002), 'stopped reflector matches the equivalent complex echo');
		}
		const flying = { movingReflectionLevel: -4, closestDistance: 200, passTime: 2, reflectorSpeed: 150 };
		const approaching = await render({ ...flying, time: 1.5 });
		const passing = await render({ ...flying, time: 2 });
		check(passing.some((v, i) => Math.abs(v - approaching[i]) > 0.03), 'moving path changes the received image');

		// 一様な背景にまばらな放電を重ねると局所的な傷を生じる。第2局がオフのときは
		// その入力色・両時計によらず基準画像へ戻ることも、同じ配置で確認する。
		const flat = { input: [0.3, 0.3, 0.3, 1], time: 1, seed: 51 };
		const baseline = await render(flat);
		const disabled = await render({ ...flat, interferingInput: [0, 1, 0, 1], carrierOffset: -24000, scanClockOffset: -500, impulseLevel: 40 });
		check(disabled.every((v, i) => v === baseline[i]), 'disabled transmitters and impulses are silent');
		const withSparks = await render({ ...flat, impulseRate: 2500, impulseLevel: 12, impulseRegularity: 0.3 });
		let changed = 0;
		for (let i = 0; i < baseline.length; i += 4) if (Math.abs(withSparks[i] - baseline[i]) > 0.05) changed++;
		check(changed > 5 && changed < width * resolution.height * 0.25, `localized RF impulses: ${changed} pixels`);

		// 遠方の反射波と第2局はGPUの作業バッファを時間順に共用する。全部有効の場合も
		// 片方が上書きされず、別時刻から戻したときは同じ受信波形になる。
		const combined = { ...flying, interferingInput: [0.7, 0.1, 0.2, 1], interferingLevel: -8, carrierOffset: 560,
			closestDistance: 3000, reflectorSpeed: 400, passTime: 0, time: 65, impulseRate: 7300, impulseLevel: 9, seed: 33 };
		const all = await render(combined);
		for (const off of [{ movingReflectionLevel: -80 }, { interferingLevel: -80 }, { impulseRate: 0 }]) {
			const partial = await render({ ...combined, ...off });
			check(partial.some((v, i) => Math.abs(v - all[i]) > 0.005), 'each impairment contributes to the antenna sum');
		}
		await render({ ...combined, time: -0.5, carrierOffset: -3400 });
		const repeat = await render(combined, 27);
		check(all.every((v, i) => v === repeat[i]), 'combined channel is deterministic after seeking');
	} finally {
		effect.dispose();
		output.destroy();
		alternate.destroy();
		pattern.destroy();
		band.destroy();
		readback.destroy();
		device.destroy();
	}
}
