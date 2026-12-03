struct Settings {
	background: vec4f,
	samplingGrid: vec2u,
	reflection: vec2f,
	delay: f32,
	noiseAmplitude: f32,
	horizontalGain: f32,
	comb: u32,
	fieldSeed: u32,
	seed: u32,
	parity: i32,
	carrierQuarter: i32,
}
@group(0) @binding(0) var<uniform> settings: Settings;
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
fn firstActiveLine() -> i32 { return 21 + settings.parity; }
fn fieldOffset() -> f32 { return (f32(settings.parity) - 0.5) * 0.5; }

// 4 fscなので基準発振器は4相で表現できる。受像側の位相はバーストから合わせる。
fn quadrature(index: i32) -> vec2f {
	return array(vec2f(1, 0), vec2f(0, 1), vec2f(-1, 0), vec2f(0, -1))[u32(index) & 3u];
}
fn multiplyComplex(a: vec2f, b: vec2f) -> vec2f {
	return vec2f(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
}
