import type { NativeEffectImplementation } from '@gs/subsystems_effect_renderer/effect-instance.ts';
import { createFullscreenEffect } from '../../fullscreen-effect.ts';
import { createShaderBuffer } from '@gs/shared/gpu/shader-buffer.ts';
import { getSizeReferenceLength } from '@gs/shared/size-reference.ts';
import { normalizeRandomSeed, randomAt } from '@gs/shared/utility/random-at.ts';
import code, { uniforms as codeUniforms } from './shader.wgsl?shader';
import type definition from './_def_.ts';

const maxTearings = 128;

const implementation: NativeEffectImplementation<typeof definition.paramDefs> = {
	init(context) {
		const { device, resolution, inputs } = context;
		const uniformValues = createShaderBuffer(codeUniforms.uniforms);
		const uniformBuffer = device.createBuffer({ size: uniformValues.arrayBuffer.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		const layout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }] });
		const bindGroup = device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: uniformBuffer } }] });

		const shifts = new Float32Array(maxTearings * 4);
		return createFullscreenEffect(context, {
			code,
			schema: { input: 'color' },
			inputs,
			internalLayouts: [layout],
			// 画素ごとに異なる帯を判定した後で入力を読むため、LODを明示する。
			sampling: 'level0',
			bindResources(pass) {
				const amount = Math.min(maxTearings, Math.max(0, Math.trunc(inputs.amount.value)));
				const seed = normalizeRandomSeed(inputs.seed.value);
				const strength = inputs.strength.value;
				const size = inputs.size.value / 100;
				for (let bandIndex = 0; bandIndex < amount; bandIndex++) {
					// Amountを増減しても同じ帯番号には同じ位置・ずれ・幅を割り当てる。
					const sampleIndex = bandIndex * 3;
					const offset = bandIndex * 4;
					// 帯の中心もシェーダーと同じ[-1, 1]の座標で渡す。
					shifts[offset] = randomAt(sampleIndex, seed) * 2 - 1;
					shifts[offset + 1] = (1 - randomAt(sampleIndex + 1, seed) * 2) * strength;
					shifts[offset + 2] = randomAt(sampleIndex + 2, seed) * size * 0.5;
				}
				const referenceLength = getSizeReferenceLength(inputs.sizeReference.value, resolution);
				uniformValues.set({
					coordinateScale: [resolution.width / referenceLength, resolution.height / referenceLength],
					amount,
					angle: inputs.angle.value * (2 * Math.PI),
					channelShift: inputs.channelShift.value,
					shifts,
				});
				device.queue.writeBuffer(uniformBuffer, 0, uniformValues.arrayBuffer);
				pass.setBindGroup(0, bindGroup);
			},
			disposeResources() { uniformBuffer.destroy(); },
		});
	},
};

export default implementation;
