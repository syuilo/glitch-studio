@group(0) @binding(9) var<storage, read> lineStates: array<LineRecovery>;
@group(0) @binding(10) var<storage, read> decoded: array<vec4f>;

fn readLine(line: i32, x: f32) -> vec3f {
	let position = f32(line * LINE + ACTIVE_START) + x * f32(ACTIVE_SAMPLES) - 0.5 + lineStates[line].clock.x;
	let left = i32(floor(position));
	return mix(decoded[sampleIndex(left)].xyz, decoded[sampleIndex(left + 1)].xyz, fract(position));
}

@fragment
fn fs(@location(0) position: vec2f) -> @location(0) vec4f {
	let uv = position * vec2f(0.5, -0.5) + 0.5;
	let y = clamp(uv.y * f32(ACTIVE_LINES) - 0.5 - fieldOffset(settings.parity), 0.0, f32(ACTIVE_LINES - 1));
	let first = firstActiveLine(settings.parity);
	let line = first + i32(y);
	let signal = mix(readLine(line, uv.x), readLine(min(line + 1, first + ACTIVE_LINES - 1), uv.x), fract(y));
	let red = signal.x + signal.z / 0.877;
	let blue = signal.x + signal.y / 0.493;
	let green = (signal.x - 0.299 * red - 0.114 * blue) / 0.587;
	return vec4f(colorSrgbToLinear(clamp(vec3f(red, green, blue), vec3f(0), vec3f(1))), 1);
}
