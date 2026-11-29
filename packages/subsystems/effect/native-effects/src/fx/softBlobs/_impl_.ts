import type { LinearSrgbColor } from '@gs/shared/color-space.ts';
import { createShaderBuffer } from '@gs/shared/gpu/shader-buffer.ts';
import { getSizeReferenceLength } from '@gs/shared/size-reference.ts';
import { getSpatialHalfExtent } from '@gs/shared/spatial-coordinate.ts';
import type { NativeEffectImplementation } from '@gs/subsystems_effect_renderer/effect-instance.ts';
import { beginOutputPass, bindParameterValues } from '../../multipass.ts';
import code, { structs, uniforms } from './shader.wgsl?shader';
import type definition from './_def_.ts';

function premultiplyBlobColor([red, green, blue, alpha]: LinearSrgbColor): LinearSrgbColor {
	const coverage = Math.min(1, Math.max(0, alpha));
	return [red * coverage, green * coverage, blue * coverage, coverage];
}

const implementation: NativeEffectImplementation<typeof definition.paramDefs> = {
	async init({ device, resolution, inputs, outputTextures, defaultVertexShaderModule }) {
		const output = outputTextures.get('output')!;
		const outputView = output.createView();
		const params = bindParameterValues(inputs);
		if (params.blobs.length === 0) {
			return {
				cacheKey: 0,
				render({ commandEncoder }) { beginOutputPass(commandEncoder, outputView).end(); },
				dispose() {},
			};
		}

		const pipeline = await device.createRenderPipelineAsync({
			layout: 'auto',
			vertex: { module: defaultVertexShaderModule },
			fragment: { module: device.createShaderModule({ code }), targets: [{ format: output.format }] },
		});
		const frameValues = createShaderBuffer(uniforms.frame);
		const blobValues = createShaderBuffer(structs.SoftBlob);
		const blobBytes = new Uint8Array(blobValues.arrayBuffer);
		// 配列の形は配置中固定される。実際の要素数で確保し、構造体のstrideはWGSLから得る。
		const encodedBlobs = new Uint8Array(blobBytes.byteLength * params.blobs.length);
		const frameBuffer = device.createBuffer({ size: frameValues.arrayBuffer.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		const blobBuffer = device.createBuffer({ size: encodedBlobs.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
		const bindGroup = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
			{ binding: 0, resource: { buffer: frameBuffer } },
			{ binding: 1, resource: { buffer: blobBuffer } },
		] });
		const halfExtent = getSpatialHalfExtent(resolution);
		const longSide = getSizeReferenceLength('longSide', resolution);

		return {
			cacheKey: 0,
			render({ commandEncoder }) {
				const animationTime = params.time;
				const radiusScale = getSizeReferenceLength(params.sizeReference, resolution) / longSide;
				frameValues.set({ halfExtent, halfPixel: 0.5 / longSide, time: animationTime });
				for (const [index, blob] of params.blobs.entries()) {
					const phase = (blob.phase % 1) * (2 * Math.PI);
					const [centerX, centerY] = blob.position;
					// 中心と濃淡は画面内で共通なのでフレームごとに求める。位相を円周上で
					// ノイズのオフセットに変換し、1周をまたぐときも模様が連続するようにする。
					blobValues.set({
						center: [
							centerX + 0.06 * Math.sin(animationTime * 0.201 + phase),
							centerY + 0.06 * Math.sin(animationTime * 0.151 - phase),
						],
						radius: blob.radius * radiusScale,
						softness: Math.min(2, Math.max(0, blob.softness)),
						colorA: premultiplyBlobColor(blob.colorA),
						colorB: premultiplyBlobColor(blob.colorB),
						patternOffset: [1.5 * Math.cos(phase), 1.5 * Math.sin(phase)],
						density: 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(animationTime * 0.42 + phase)) ** 1.2,
					});
					encodedBlobs.set(blobBytes, index * blobBytes.byteLength);
				}
				device.queue.writeBuffer(frameBuffer, 0, frameValues.arrayBuffer);
				device.queue.writeBuffer(blobBuffer, 0, encodedBlobs);

				const pass = beginOutputPass(commandEncoder, outputView);
				pass.setPipeline(pipeline);
				pass.setBindGroup(0, bindGroup);
				pass.draw(3);
				pass.end();
			},
			dispose() {
				frameBuffer.destroy();
				blobBuffer.destroy();
			},
		};
	},
};

export default implementation;
