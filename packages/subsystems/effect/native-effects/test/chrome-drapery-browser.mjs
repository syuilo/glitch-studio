import { srgbToLinearSrgb } from '@gs/shared/color-space.ts';
import { createDefaultParameterBinding } from '@gs/shared/parameter/parameter-default.ts';
import definition from '../src/fx/chromeDrapery/_def_.ts';
import { check, near, withGpu } from './native-effect-gpu-fixture.mjs';

const frameZero = { time: 0, timeDelta: 0 };
const defaultResolution = { width: 52, height: 36 };
const defaultExposure = Math.log2(0.70);
const literal = value => ({ inputSource: 'literal', value });
const lightArrayIds = ['colorSectors', 'spotHighlights', 'stripHighlights'];

function lightBinding(id, elements) {
	return createDefaultParameterBinding({ dataType: definition.paramDefs[id].dataType, defaultValue: elements });
}

function samePixels(actual, expected, reason) {
	check(actual.length === expected.length && actual.every((value, index) => value === expected[index]), reason);
}

function expectedStudioColor(exposed) {
	const luminance = ([red, green, blue]) => 0.2126 * red + 0.7152 * green + 0.0722 * blue;
	const clampUnit = value => Math.max(0, Math.min(1, value));
	const compression = 1 + Math.max(luminance(exposed), 0.0001) * 0.68;
	const mixed = exposed.map(value => {
		const aces = value * (2.51 * value + 0.03) / (value * (2.43 * value + 0.59) + 0.14);
		return 0.64 * clampUnit(aces) + 0.36 * clampUnit(value / compression);
	});
	const gray = luminance(mixed);
	const display = mixed.map(channel => {
		const gamma = Math.pow(clampUnit(gray + (channel - gray) * 1.16), 1 / 2.2);
		const t = clampUnit((gamma + 0.012) / 1.024);
		return t * t * (3 - 2 * t);
	});
	return srgbToLinearSrgb([...display, 1]);
}

export async function run() {
	await withGpu(async ({ create, render, read }) => {
		const effectSource = { type: 'nativeEffect', id: 'chromeDrapery' };
		const placements = [];
		async function place(params = {}, resolution = defaultResolution, tiling = { mode: 'disabled' }) {
			const instance = await create(effectSource, ['output'], {}, { params, resolution, tiling });
			placements.push(instance);
			return instance;
		}

		async function pixels(instance) {
			const { texture } = instance.outputs.get('output');
			check(texture.format === 'rgba16float', 'Chrome Drapery uses the linear color texture format');
			const values = await read(texture);
			check(values.every((value, index) => index % 4 === 3 ? value === 1 : Number.isFinite(value)), 'finite color and opaque alpha');
			return values;
		}

		async function draw(instance, frame = frameZero) {
			await instance.prepare(frame);
			render(instance, frame);
			return pixels(instance);
		}

		try {
			const defaults = await place();
			const studio = await draw(defaults);
			const hdr = await draw(await place({ toneMapping: literal('hdr') }));
			const brighter = await draw(await place({ toneMapping: literal('hdr'), exposure: literal(defaultExposure + 1) }));
			check(hdr.some((value, index) => index % 4 !== 3 && value > 1), 'HDR preserves highlights above reference white');
			for (let rgba = 0; rgba < hdr.length; rgba += 4) {
				const expectedStudio = expectedStudioColor(hdr.subarray(rgba, rgba + 3));
				for (let channel = 0; channel < 3; channel++) {
					const index = rgba + channel;
					near(studio[index], expectedStudio[channel], 'Studio writes linear light', 0.004);
					near(brighter[index], hdr[index] * 2, 'a one-stop increase doubles HDR radiance', 0.002);
				}
			}

			// 配列が空なら、既定の照明や周囲の色を混ぜる帯が描画に残らない。
			// 単独の照明を追加して、全プロファイルで設定したRGBだけが反射に現れることを確認する。
			const unlitParams = {
				...Object.fromEntries(lightArrayIds.map(id => [id, literal([])])),
				toneMapping: literal('hdr'),
			};
			const unlit = await draw(await place(unlitParams));
			check(unlit.every((value, index) => index % 4 === 3 || value === 0), 'empty light arrays leave zero HDR radiance');
			for (const id of lightArrayIds) {
				const defaultLights = definition.paramDefs[id].defaultValue;
				for (const light of defaultLights) {
					const lit = await draw(await place({ ...unlitParams, [id]: lightBinding(id, [{ ...light, color: [2, 0, 0, 1] }]) }));
					check(lit.some((value, index) => index % 4 === 0 && value > 0.002), id + ' emits light');
					check(lit.every((value, index) => index % 4 === 0 || index % 4 === 3 || value === 0), id + ' uses its selected RGB components');
				}
				// 他の照明を既定値で描画し、1種類の方位角だけを編集して映り込みが変わるか比較する。
				const [first, ...remaining] = defaultLights;
				const moved = await draw(await place({
					toneMapping: literal('hdr'),
					[id]: lightBinding(id, [{ ...first, azimuth: first.azimuth + 0.125 }, ...remaining]),
				}));
				check(moved.some((value, index) => Math.abs(value - hdr[index]) > 0.05), id + ' changes highlights when a light moves');
			}

			// 上限の灯数まで詰めると、最後尾の帯状ライトもGPUへ正しく渡る。
			const fullParams = { toneMapping: literal('hdr') };
			for (const id of lightArrayIds) {
				const { defaultValue, maxElements } = definition.paramDefs[id];
				const muted = Array.from({ length: maxElements }, (_, index) => ({
					...defaultValue[index % defaultValue.length], intensity: 0,
				}));
				if (id === 'stripHighlights') muted[muted.length - 1] = { ...defaultValue[2], color: [2, 0, 0, 1] };
				fullParams[id] = lightBinding(id, muted);
			}
			const full = await draw(await place(fullParams));
			check(full.some((value, index) => index % 4 === 0 && value > 0.002), 'last strip at full capacity emits light');
			check(full.every((value, index) => index % 4 === 0 || index % 4 === 3 || value === 0), 'zero intensity turns the other lights off');

			// 描画を作り直さずに照明色が変わることと、発光のRGBがHDRの符号を保持することを確認する。
			const animatedSectors = lightBinding('colorSectors', [definition.paramDefs.colorSectors.defaultValue[0]]);
			animatedSectors.value[0].binding.value.color = { inputSource: 'expression', expression: '[2 - TIME, TIME, -0.25, 0]' };
			const animatedLight = await place({
				...unlitParams,
				colorSectors: animatedSectors,
			});
			const redLight = await draw(animatedLight);
			check(redLight.some((value, index) => index % 4 === 0 && value > 0.002), 'light RGB drives emission at alpha zero');
			check(redLight.some((value, index) => index % 4 === 2 && value < -0.002), 'light color preserves negative blue in HDR');
			const greenLight = await draw(animatedLight, { time: 2, timeDelta: 1000 / 60 });
			check(greenLight.every((value, index) => index % 4 !== 0 || value === 0), 'animated light clears red');
			check(greenLight.some((value, index) => index % 4 === 1 && value > 0.002), 'animated light updates green on the same placement');

			// Timeを明示したときだけひだが動き、同じ時刻に戻れば違うtimeDeltaでも画素が一致する。
			samePixels(await draw(defaults, { time: 7, timeDelta: 1000 / 24 }), studio, 'literal Time holds the default pose');
			const animated = await place({ time: { inputSource: 'expression', expression: 'TIME' } });
			const later = await draw(animated, { time: 7, timeDelta: 1000 / 60 });
			check(later.some((value, index) => Math.abs(value - studio[index]) > 0.10), 'TIME changes the folds');
			samePixels(await draw(animated, { time: 0, timeDelta: -1000 / 24 }), studio, 'seeking restores the same folds and highlights');

			// 3倍の解像度の3×3画素の中央は、元の画素中心と同じ座標になる。
			// Offの出力を比較し、画素内のオフセットや隣接画素による反射の平滑化が混ざる回帰を検出する。
			const offParams = { quality: literal('off') };
			const off = await draw(await place(offParams));
			check(off.some((value, index) => Math.abs(value - studio[index]) > 0.002), 'Off differs from two samples');
			const { width, height } = defaultResolution;
			const largerResolution = { width: width * 3, height: height * 3 };
			const larger = await draw(await place(offParams, largerResolution));
			for (let row = 0; row < height; row++) {
				for (let column = 0; column < width; column++) {
					const pixelIndex = (row * width + column) * 4;
					const centerRow = row * 3 + 1;
					const centerColumn = column * 3 + 1;
					const largerPixelIndex = (centerRow * largerResolution.width + centerColumn) * 4;
					for (let channel = 0; channel < 3; channel++) {
						near(off[pixelIndex + channel], larger[largerPixelIndex + channel], 'Off samples the pixel center at either resolution', 0.004);
					}
				}
			}

			// 奇数幅のタイル境界を2×2の微分グループがまたぐ場合も、全画面描画と同じ値を出す。
			const highParams = { quality: literal('high') };
			const high = await draw(await place(highParams));
			check(high.some((value, index) => Math.abs(value - studio[index]) > 0.002), 'Four samples differ from two');
			const tiled = await place(highParams, defaultResolution, { mode: 'manual', tileSize: 11 });
			await tiled.prepare(frameZero);
			await tiled.renderTiled(frameZero);
			samePixels(await pixels(tiled), high, 'odd-sized tiles preserve screen coordinates and derivatives');

			// 解像度の共通領域は長辺を維持すれば同じ画角で描ける。Short Sideでも縦横に同じ基準を使う。
			const squareLongSide = await draw(await place({}, { width: 52, height: 52 }));
			const cropStart = 8 * defaultResolution.width * 4;
			samePixels(squareLongSide.subarray(cropStart, cropStart + studio.length), studio, 'Long Side keeps the framing under vertical crop');
			const squareShortSide = await draw(await place({}, { width: 36, height: 36 }));
			const wideShortSide = await draw(await place({ sizeReference: literal('shortSide') }));
			for (let row = 0; row < 36; row++) {
				const squareRow = row * 36 * 4;
				const wideRow = (row * 52 + 8) * 4;
				samePixels(wideShortSide.subarray(wideRow, wideRow + 36 * 4), squareShortSide.subarray(squareRow, squareRow + 36 * 4),
					'Short Side maintains isotropic framing');
			}

			// 奥行き0でも法線・頂部のマスクは有限で、時刻による形状変化は消える。
			const flat = await place({ foldDepth: literal(0), time: { inputSource: 'expression', expression: 'TIME' } });
			const flatStill = await draw(flat);
			check(flatStill.some((value, index) => Math.abs(value - studio[index]) > 0.10), 'zero Fold Depth flattens the surface');
			samePixels(await draw(flat, { time: 7, timeDelta: 1000 / 30 }), flatStill, 'a flat surface does not move');
		} finally {
			for (const instance of placements) instance.dispose();
		}
	});
}
