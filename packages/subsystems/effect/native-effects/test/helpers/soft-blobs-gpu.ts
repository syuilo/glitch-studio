import type { LinearSrgbColor } from '@gs/shared/color-space.ts';
import vertexCode from '@gs/shared/gpu/vertex.wgsl?raw';
import type { EffectGpuContext } from '@gs/subsystems_effect_renderer/effect-instance.ts';
import definition from '../../src/fx/softBlobs/_def_.ts';
import implementation from '../../src/fx/softBlobs/_impl_.ts';
import { nativeEffectProbe } from './native-effect-probe.ts';

const probe = nativeEffectProbe({ ...definition, id: 'softBlobs' }, implementation);
const defaultBlob = definition.paramDefs.blobs.element.defaultValue;

function solidBlob(color: LinearSrgbColor) {
	return { ...defaultBlob, softness: 0, colorA: color, colorB: color };
}

function assert(condition: boolean, message: string) {
	if (!condition) throw new Error(message);
}

function near(actual: number, expected: number, message: string, tolerance = 0.001) {
	assert(Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance, `${message}: ${actual} != ${expected}`);
}

function createRenderer(wgpu: EffectGpuContext, width: number, height: number) {
	const { device } = wgpu;
	const resolution = { width, height };
	const output = probe.createTexture('output', { wgpu, resolution });
	const instance = probe.place(wgpu, resolution);
	const bytesPerRow = Math.ceil(width * 8 / 256) * 256;
	const readback = device.createBuffer({ size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
	return {
		async render(params: Record<string, unknown> = {}, frameTime = 0) {
			const commandEncoder = device.createCommandEncoder();
			await instance.draw({ params, outputs: { output }, time: frameTime, commandEncoder });
			commandEncoder.copyTextureToBuffer({ texture: output }, { buffer: readback, bytesPerRow }, resolution);
			device.queue.submit([commandEncoder.finish()]);
			await readback.mapAsync(GPUMapMode.READ);
			const pixels = new Float16Array(readback.getMappedRange().slice(0));
			readback.unmap();
			return {
				pixels,
				at(x: number, y: number) {
					const start = y * bytesPerRow / 2 + x * 4;
					return Array.from(pixels.subarray(start, start + 4));
				},
			};
		},
		dispose() {
			instance.dispose();
			readback.destroy();
			output.destroy();
		},
	};
}

export async function run() {
	const adapter = await navigator.gpu.requestAdapter();
	if (adapter == null) throw new Error('WebGPU adapter unavailable');
	const device = await adapter.requestDevice();
	const wgpu = { device, defaultVertexShaderModule: device.createShaderModule({ code: vertexCode }), enable32bitDataTextures: false };
	device.pushErrorScope('validation');
	const square = createRenderer(wgpu, 65, 65);
	const landscape = createRenderer(wgpu, 129, 65);
	const portrait = createRenderer(wgpu, 65, 129);
	const checks: string[] = [];

	try {
		const white = solidBlob([1, 1, 1, 1]);
		const defaultFrame = await square.render();
		for (const [x, y] of [[18, 18], [49, 37], [16, 42]]) {
			assert(defaultFrame.at(x, y)[3] > 0.3, 'default layout should draw three visible blobs');
		}
		assert(defaultFrame.at(64, 0).every(value => value === 0), 'background should be transparent');

		const empty = await square.render({ blobs: [] });
		assert(empty.pixels.every(value => value === 0), 'an empty array must clear a previously drawn frame');
		const many = Array.from({ length: 49 }, (_, index) => ({
			...white,
			position: [(index % 7 - 3) * 0.1, (Math.floor(index / 7) - 3) * 0.1],
			radius: 0.03,
		}));
		const manyFrame = await square.render({ blobs: many });
		assert(manyFrame.at(51, 13)[3] > 0.5, 'the last blob in a long array must be drawn');
		const flat = await square.render({ blobs: [{ ...white, radius: 0 }] });
		assert(flat.at(32, 32).every(value => value === 0), 'zero radius should be transparent');
		checks.push('array length');

		const red = solidBlob([6, -0.5, 0, 0.5]);
		const blue = { ...solidBlob([0, 0, 1, 0.75]), phase: 0.25 };
		const redAlpha = (await square.render({ blobs: [red] })).at(32, 32)[3];
		const tinted = await square.render({ blobs: [{ ...red, colorB: [0, 64, 64, 0] }] });
		const [tintedRed, , tintedBlue, tintedAlpha] = tinted.at(32, 32);
		assert(tintedAlpha > 0 && tintedAlpha < redAlpha, 'a transparent palette endpoint must fade the mixed color');
		near(tintedRed, tintedAlpha * 6, 'the visible endpoint keeps its straight color', 0.002);
		near(tintedBlue, 0, 'the transparent palette endpoint must not tint the output');

		const blueAlpha = (await square.render({ blobs: [blue] })).at(32, 32)[3];
		const combined = await square.render({ blobs: [red, blue] });
		const reversed = await square.render({ blobs: [blue, red] });
		const [r, g, b, a] = combined.at(32, 32);
		near(a, redAlpha + (1 - redAlpha) * blueAlpha, 'union coverage');
		const weight = a / (redAlpha + blueAlpha);
		assert(r > 1, 'premultiplied output must keep HDR above reference white');
		near(r, redAlpha * 6 * weight, 'HDR premultiplied red', 0.002);
		near(g, -redAlpha * 0.5 * weight, 'negative premultiplied green');
		near(b, blueAlpha * weight, 'premultiplied blue');
		assert(reversed.pixels.every((value, index) => Math.abs(value - combined.pixels[index]) <= 0.001), 'order must preserve colors, edges and phase');

		checks.push('premultiplied overlap');

		const atSevenSeconds = await square.render({ time: 7 });
		const laterFrame = await square.render({ time: 7 }, 11);
		const rewound = await square.render({ time: 0 }, 11);
		assert(laterFrame.pixels.every((value, index) => value === atSevenSeconds.pixels[index]), 'the same Time must draw the same image at different frame times');
		assert(atSevenSeconds.pixels.some((value, index) => Math.abs(value - defaultFrame.pixels[index]) > 0.05), 'changing Time must animate the default blobs');
		assert(rewound.pixels.every((value, index) => value === defaultFrame.pixels[index]), 'Time zero must restore the default image');
		checks.push('time');

		const referenceBlob = { ...white, position: [12 / 129, 4 / 129] };
		for (const [renderer, centerX, centerY] of [[landscape, 76, 28], [portrait, 44, 60]] as const) {
			const longReference = await renderer.render({ blobs: [referenceBlob] });
			const shortReference = await renderer.render({ blobs: [referenceBlob], sizeReference: 'shortSide' });
			const rightAlpha = longReference.at(centerX + 13, centerY)[3];
			const topAlpha = longReference.at(centerX, centerY - 13)[3];
			assert(rightAlpha > 0.5 && topAlpha > 0.5, 'long-side radius should extend equally on both axes');
			near(rightAlpha, topAlpha, 'isotropic radius');
			near(shortReference.at(centerX, centerY)[3], longReference.at(centerX, centerY)[3], 'size reference must keep the center');
			assert(shortReference.at(centerX + 13, centerY)[3] === 0 && shortReference.at(centerX, centerY - 13)[3] === 0, 'short-side radius should shrink equally on both axes');
		}
		checks.push('aspect ratio and size reference');

		const error = await device.popErrorScope();
		if (error != null) throw error;
		return checks;
	} finally {
		square.dispose();
		landscape.dispose();
		portrait.dispose();
		device.destroy();
	}
}
