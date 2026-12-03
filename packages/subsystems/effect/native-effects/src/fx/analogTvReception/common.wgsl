struct Settings {
	reflection: vec2f,
	delay: f32,
	noiseAmplitude: f32,
	horizontalGain: f32,
	comb: u32,
	fieldSeed: u32,
	seed: u32,
	parity: i32,
	stationAmplitude: f32,
	stationFraction: f32,
	stationRateError: f32,
	carrierPhase: f32,
	carrierTurnsPerSample: f32,
	pulseAmplitude: f32,
}
@group(0) @binding(0) var<uniform> settings: Settings;
struct Transmission {
	background: vec4f,
	samplingGrid: vec2u,
	origin: i32,
}
@group(0) @binding(11) var<uniform> station: Transmission;
struct LineMeasurement {
	sync: vec4f, // エッジ位置、パルスの縁の強さ、先端電圧、ブランキング電圧
	burst: vec4f, // 基準発振器で検出した2成分、バースト窓内の残差電力
}
struct LineRecovery {
	clock: vec4f, // 水平位相、黒基準、検波電圧から映像振幅への利得
	color: vec4f, // 色差Uの基準軸と、カラーキラー・色利得
}
const SAMPLES = LINE * LINES;
const ACTIVE_START = 135i;

fn sampleIndex(index: i32) -> i32 { return clamp(index, 0, SAMPLES - 1); }
fn firstActiveLine(parity: i32) -> i32 { return 21 + parity; }
fn fieldOffset(parity: i32) -> f32 { return (f32(parity) - 0.5) * 0.5; }

struct ScanPosition { x: i32, pictureLine: i32, parity: i32, fieldSample: i32 }
fn scanAt(n: i32) -> ScanPosition {
	let time = station.origin + n;
	let parity = (time / FIELD_SAMPLES) & 1;
	let fieldSample = time % FIELD_SAMPLES;
	let raster = fieldSample + parity * (LINE / 2);
	return ScanPosition(raster % LINE, raster / LINE - firstActiveLine(parity), parity, fieldSample);
}

// 4 fscなので基準発振器は4相で表現できる。受像側の位相はバーストから合わせる。
fn quadrature(index: i32) -> vec2f {
	return array(vec2f(1, 0), vec2f(0, 1), vec2f(-1, 0), vec2f(0, -1))[u32(index) & 3u];
}
fn multiplyComplex(a: vec2f, b: vec2f) -> vec2f {
	return vec2f(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
}
