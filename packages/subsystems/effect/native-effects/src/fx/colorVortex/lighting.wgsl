struct LightingParameters {
	gloss: f32,
};

@group(0) @binding(0) var colorState: texture_2d<f32>;
@group(0) @binding(1) var stateSampler: sampler;
@group(0) @binding(2) var<uniform> lighting: LightingParameters;

override SPATIAL_WIDTH: f32;
override SPATIAL_HEIGHT: f32;
override REFERENCE_CELL_SIZE: f32;

fn surfaceHeight(uv: vec2f) -> f32 {
	let color = textureSampleLevel(colorState, stateSampler, uv, 0);
	return length(select(vec3f(0), color.rgb, color.a > 0.0));
}

@fragment
fn shade(@location(0) position: vec2f) -> @location(0) vec4f {
	let uv = position * vec2f(0.5, -0.5) + vec2f(0.5);
	let color = textureSampleLevel(colorState, stateSampler, uv, 0);
	let dx = vec2f(REFERENCE_CELL_SIZE / SPATIAL_WIDTH, 0);
	let dy = vec2f(0, -REFERENCE_CELL_SIZE / SPATIAL_HEIGHT);
	// 色の大きさの勾配で表面の傾きを作る。差分距離を描画解像度から切り離し、光沢の出方を揃える。
	let slope = vec2f(
		surfaceHeight(uv + dx) - surfaceHeight(uv - dx),
		surfaceHeight(uv + dy) - surfaceHeight(uv - dy),
	) / (2.0 * REFERENCE_CELL_SIZE);
	let normal = normalize(vec3f(slope / 75.0, 1.0));
	let directionToLight = normalize(vec3f(1.0, 1.0, 2.0));
	let diffuse = max(0.5, dot(normal, directionToLight));
	let reflection = reflect(-directionToLight, normal);
	let specular = 2.5 * lighting.gloss * pow(max(0.0, reflection.z), 36.0);
	let shaded = vec4f(color.rgb * diffuse + vec3f(specular * color.a), color.a);
	return colorReplaceRgb(shaded, colorSrgbToLinear(colorUnpremultiply(shaded)));
}
