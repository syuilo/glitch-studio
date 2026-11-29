fn toSimulationColor(inputColor: vec4f) -> vec4f {
	// R・Gの表示上の中間値を流れの中立点とする。補間で透明部の色が混ざらないよう、内部も乗算済みで保持する。
	return colorReplaceRgb(inputColor, colorLinearToSrgb(colorUnpremultiply(inputColor)));
}

@fragment
fn initialize(@location(0) position: vec2f) -> @location(0) vec4f {
	return toSimulationColor(read_input(position));
}
