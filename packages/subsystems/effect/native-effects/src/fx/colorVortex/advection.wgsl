struct AdvectionStep {
	orientation: vec2f,
	stirring: f32,
	injectionWeight: f32,
	pointerBounds: vec4f,
	pointerRadius: f32,
	pointerStrength: f32,
	pointerInjectionStrength: f32,
	pointerSegmentOffset: u32,
	pointerSegmentCount: u32,
	useInjectionMask: u32,
};

struct PointerSegment {
	start: vec2f,
	end: vec2f,
};

struct PointerEffects {
	displacement: vec2f,
	injectionWeight: f32,
};

@group(1) @binding(0) var previousState: texture_2d<f32>;
@group(1) @binding(1) var stateSampler: sampler;
@group(1) @binding(2) var<uniform> step: AdvectionStep;
@group(1) @binding(3) var<storage, read> pointerSegments: array<PointerSegment>;

override SPATIAL_WIDTH: f32;
override SPATIAL_HEIGHT: f32;
override REFERENCE_CELL_SIZE: f32;
override STEP_DURATION_SCALE: f32;
override CLOSED_BOUNDARY: bool;

const DIRECTION_COUNT = 5u;
const SCALE_COUNT = 8u;
// 五角形の隣の頂点へ進む72°の回転。
const DIRECTION_ROTATION = vec2f(0.3090169944, 0.9510565163);

fn perpendicular(direction: vec2f) -> vec2f {
	return vec2f(-direction.y, direction.x);
}

fn nextDirection(direction: vec2f) -> vec2f {
	return DIRECTION_ROTATION.x * direction + DIRECTION_ROTATION.y * perpendicular(direction);
}

fn flowSignal(uv: vec2f) -> vec2f {
	let color = textureSampleLevel(previousState, stateSampler, uv, 0);
	// 乗算済みのR・Gから0.5に相当する量を引くと、未乗算色の偏りをalphaで重みづけできる。
	// alphaが0の発光成分は色として運び、流れを駆動する信号からは除く。
	return select(vec2f(0), color.rg - vec2f(0.5 * color.a), color.a > 0.0);
}

fn pairedContribution(uv: vec2f, radiusInUv: vec2f, direction: vec2f, otherDirection: vec2f) -> vec2f {
	let signal = flowSignal(uv + (direction + otherDirection) * radiusInUv);
	let tangent = perpendicular(direction);
	let otherTangent = perpendicular(otherDirection);
	return tangent * dot(otherTangent, signal) + otherTangent * dot(tangent, signal);
}

fn traceOffset(uv: vec2f, uvPerSpatialUnit: vec2f) -> vec2f {
	var offset = vec2f(0);
	var radius = REFERENCE_CELL_SIZE;
	for (var scale = 0u; scale < SCALE_COUNT; scale++) {
		let radiusInUv = radius * uvPerSpatialUnit;
		var direction = step.orientation;
		// 各近傍の循環を接線方向へ戻して合計する。2つの方向を入れ替えても参照位置は同じため、
		// 同方向と、五角形で1・2頂点離れた組を一度ずつ読むだけで、両方の接線への寄与を求められる。
		for (var index = 0u; index < DIRECTION_COUNT; index++) {
			let adjacent = nextDirection(direction);
			let tangent = perpendicular(direction);
			let signal = flowSignal(uv + 2.0 * direction * radiusInUv);
			offset += tangent * dot(tangent, signal);
			offset += pairedContribution(uv, radiusInUv, direction, adjacent);
			offset += pairedContribution(uv, radiusInUv, direction, nextDirection(adjacent));
			direction = adjacent;
		}
		radius *= 2.0;
	}
	// 現在の画素へ到達した色の出発位置を読むため、得られた流れと逆方向へ辿る。
	return -2.0 * REFERENCE_CELL_SIZE / f32(DIRECTION_COUNT) * offset;
}

fn pointerEffects(position: vec2f) -> PointerEffects {
	if (any(position < step.pointerBounds.xy) || any(position > step.pointerBounds.zw)) {
		return PointerEffects(vec2f(0), 0.0);
	}
	let radiusSquared = step.pointerRadius * step.pointerRadius;
	var displacement = vec2f(0);
	var strongestInfluence = 0.0;
	for (var index = 0u; index < step.pointerSegmentCount; index++) {
		let segment = pointerSegments[step.pointerSegmentOffset + index];
		let motion = segment.end - segment.start;
		let fromStart = position - segment.start;
		let closestRatio = clamp(dot(fromStart, motion) / max(dot(motion, motion), 1e-12), 0.0, 1.0);
		let fromSegment = fromStart - motion * closestRatio;
		let influence = 1.0 - smoothstep(0.0, radiusSquared, dot(fromSegment, fromSegment));
		displacement += motion * influence;
		// 同じステップの重なりでは最大値を使い、線分の本数だけで濃くなるのを防ぐ。
		strongestInfluence = max(strongestInfluence, influence);
	}
	// 速い移動でも線分全体を使いつつ、一度の引き寄せでブラシの半径を超えないようにする。
	displacement *= step.pointerStrength;
	let distanceSquared = dot(displacement, displacement);
	if (distanceSquared > radiusSquared) {
		displacement *= step.pointerRadius / sqrt(distanceSquared);
	}
	return PointerEffects(displacement, strongestInfluence * step.pointerInjectionStrength);
}

@fragment
fn advect(@location(0) position: vec2f) -> @location(0) vec4f {
	var inputColor = vec4f(0);
	var maskWeight = 0.0;
	if (step.injectionWeight > 0.0 || step.useInjectionMask != 0u || (step.pointerSegmentCount > 0u && step.pointerInjectionStrength > 0.0)) {
		// 入力の暗黙LODを維持するため、画素ごとの混合率で分岐する前にサンプリングする。
		inputColor = read_input(position);
		if (step.useInjectionMask != 0u) {
			maskWeight = clamp(read_injectionMask(position), 0.0, 1.0);
		}
	}
	if (maskWeight >= 1.0) {
		// 完全に置き換わる場所では、前ステップの色や駆動を計算する必要がない。
		return toSimulationColor(inputColor);
	}

	let spatialExtent = vec2f(SPATIAL_WIDTH, SPATIAL_HEIGHT);
	let uv = position * vec2f(0.5, -0.5) + vec2f(0.5);
	let uvPerSpatialUnit = vec2f(1.0, -1.0) / spatialExtent;
	// 60 Hzを基準に移流量と駆動量をステップの長さで換算し、1秒あたりの強さを揃える。
	var sourceUv = uv + traceOffset(uv, uvPerSpatialUnit) * uvPerSpatialUnit * STEP_DURATION_SCALE;
	var injectionWeight = step.injectionWeight;
	if (step.pointerSegmentCount > 0u) {
		let pointer = pointerEffects(position * spatialExtent * 0.5);
		// 移動方向へ色を運ぶには、移動先から逆方向にさかのぼって色を読む。
		sourceUv -= pointer.displacement * uvPerSpatialUnit;
		// 全体注入で残った色に対し、軌跡の範囲でさらに同じ入力を混ぜる。
		injectionWeight += (1.0 - injectionWeight) * pointer.injectionWeight;
	}
	if (CLOSED_BOUNDARY) {
		// 外周セルの中心を壁として扱い、ポインターの変位も含めて各壁の法線方向だけを制限する。
		// 変位の両方向を抑えることで、最外周の色は境界に沿って移動する。
		let firstCellCenter = vec2f(0.5) / vec2f(textureDimensions(previousState));
		let distanceToWall = max(vec2f(0), min(uv - firstCellCenter, vec2f(1) - firstCellCenter - uv));
		sourceUv = uv + clamp(sourceUv - uv, -distanceToWall, distanceToWall);
	}
	let color = textureSampleLevel(previousState, stateSampler, sourceUv, 0);
	// 中心付近に色の流れを持続させる弱い駆動を足す。等方座標を使い、縦横比で駆動の形が伸びないようにする。
	let drivePosition = position * spatialExtent;
	let drive = 0.01 * step.stirring * drivePosition / (0.3 + 10.0 * dot(drivePosition, drivePosition));
	let advected = vec4f(color.rg + color.a * drive * STEP_DURATION_SCALE, color.b, color.a);
	// 全体注入とポインター注入で残った色を、マスクの割合でさらに置き換える。
	injectionWeight += (1.0 - injectionWeight) * maskWeight;
	if (injectionWeight > 0.0) {
		// 現在の位置で色とalphaを混ぜ、次のステップの流れにも反映する。
		return mix(advected, toSimulationColor(inputColor), injectionWeight);
	}
	return advected;
}
