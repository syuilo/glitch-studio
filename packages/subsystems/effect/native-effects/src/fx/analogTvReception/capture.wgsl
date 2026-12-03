@group(0) @binding(1) var<storage, read_write> components: array<vec4f>;

@compute @workgroup_size(64)
fn capture(@builtin(global_invocation_id) id: vec3u) {
	let n = i32(id.x);
	if (n >= TX_SAMPLES) { return; }
	let scan = scanAt(n);
	let x = scan.x - ACTIVE_START;
	let y = scan.pictureLine;
	if (x < 0 || x >= ACTIVE_SAMPLES || y < 0 || y >= ACTIVE_LINES) {
		components[n] = vec4f(0);
		return;
	}
	let center = vec2f(f32(x) + 0.5, f32(y) + 0.5 + fieldOffset(scan.parity));
	let grid = station.samplingGrid;
	var sum = vec4f(0);
	for (var j = 0u; j < grid.y; j++) {
		for (var i = 0u; i < grid.x; i++) {
			let offset = (vec2f(f32(i), f32(j)) + 0.5) / vec2f(grid) - 0.5;
			let uv = (center + offset) / vec2f(f32(ACTIVE_SAMPLES), f32(ACTIVE_LINES));
			sum += read_input(uv * vec2f(2, -2) + vec2f(-1, 1));
		}
	}
	let pixel = sum / f32(grid.x * grid.y);
	let linear = pixel.rgb + (1.0 - pixel.a) * station.background.rgb * station.background.a;
	let rgb = colorLinearToSrgb(clamp(linear, vec3f(0), vec3f(1)));
	let yPrime = dot(rgb, vec3f(0.299, 0.587, 0.114));
	components[n] = vec4f(yPrime, 0.493 * (rgb.b - yPrime), 0.877 * (rgb.r - yPrime), 0);
}
