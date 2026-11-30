import { computed, readonly, ref, shallowRef, watch } from 'vue';
import { deepClone } from '@gs/shared/utility/deep-clone.ts';
import { DEFAULT_EFFECT_LIVE_PREVIEW_RESOLUTION_SETTING } from '@gs/glitch-studio_shared/effect-live-preview-resolution.ts';
import type { EffectLivePreviewResolutionSetting } from '@gs/glitch-studio_shared/effect-live-preview-resolution.ts';
import { getTimelinePreviewFrameIndex, getTimelinePreviewFrameTime } from '@gs/glitch-studio_shared/timeline-preview-frame.ts';
import type { TimelinePreviewSeekMode } from '@gs/glitch-studio_shared/timeline-preview-frame.ts';
import type { EffectLivePreviewSource, EffectLivePreviewParamValues } from './types/effect-live-preview.ts';
import type { EffectLivePreviewManagerController } from './EffectLivePreviewManagerController.ts';
import type { TimelineRendererManagerController } from './TimelineRendererManagerController.ts';

export type PreviewPlaybackState =
	| { mode: 'effectLivePreview'; effectSource: EffectLivePreviewSource }
	| { mode: 'mediaPlayer' }
	| { mode: 'timeline'; playing: boolean };

type EffectLivePreviewRenderer = Pick<EffectLivePreviewManagerController, 'startEffectLivePreviewRenderLoop' | 'updateEffectLivePreviewParamValues' | 'stopRenderLoop' | 'resetRenderHistory'>;
type TimelineAudio = {
	start(time: number, duration: number): void;
	stop(): void;
	currentTime(): number;
	error: { value: string | null };
};
type TimelineRenderer = Pick<TimelineRendererManagerController, 'renderTimelineAt' | 'renderTimelineAtAndWait' | 'cancelSeek' | 'isReady' | 'errorMessage' | 'isFrameCacheEnabled' | 'frameCacheUsageRatio' | 'resetRenderHistory'>;

/** プレビューの切り替えとTimelineの時刻更新を所有する。 */
export class PreviewPlaybackController {
	private disposed = false;
	private readonly playbackState = shallowRef<PreviewPlaybackState>({ mode: 'timeline', playing: false });
	private readonly timelineTime = ref(0);
	private timelineRafId: number | null = null;
	private pendingTimelineSeek = false;
	private timelineSeekMode: TimelinePreviewSeekMode = 'frame';
	private lastTimelinePreviewRequest: { time: number; seekMode: TimelinePreviewSeekMode } | null = null;
	private readonly suspended = ref(false);
	private readonly timelineBake = shallowRef<{ stopRequested: boolean } | null>(null);
	private effectLivePreviewParams: EffectLivePreviewParamValues = {};

	public readonly state = readonly(this.playbackState);
	public readonly currentTimelineTime = readonly(this.timelineTime);
	public readonly isTimelinePlaying = computed(() => !this.suspended.value && this.playbackState.value.mode === 'timeline' && this.playbackState.value.playing);
	public readonly isTimelineBaking = computed(() => this.timelineBake.value != null);
	public readonly livePreviewEffectSource = computed(() => this.playbackState.value.mode === 'effectLivePreview' ? this.playbackState.value.effectSource : null);
	public readonly livePreviewNodesEffectId = computed(() => this.livePreviewEffectSource.value?.type === 'nodesEffectReference' ? this.livePreviewEffectSource.value.id : null);
	public readonly livePreviewCustomShaderEffectId = computed(() => this.livePreviewEffectSource.value?.type === 'customShaderEffectReference' ? this.livePreviewEffectSource.value.id : null);

	constructor(
		private readonly effectLivePreviewRenderer: EffectLivePreviewRenderer,
		private readonly timelineRenderer: TimelineRenderer,
		private readonly getTimelinePreviewFps: () => number | null,
		private readonly getDuration: () => number = () => Infinity,
		private readonly audio?: TimelineAudio,
		private readonly onEffectLivePreviewInputsChanged?: (effectSource: EffectLivePreviewSource, params: EffectLivePreviewParamValues) => void,
		private readonly getEffectLivePreviewResolutionSetting?: (effectSource: EffectLivePreviewSource) => EffectLivePreviewResolutionSetting,
	) {}

	public startEffectLivePreview(effectSource: EffectLivePreviewSource, params: EffectLivePreviewParamValues = {}) {
		if (this.disposed) return;
		this.pendingTimelineSeek = false;
		this.timelineRenderer.cancelSeek();
		this.pauseTimeline();
		this.effectLivePreviewParams = deepClone(params);
		this.onEffectLivePreviewInputsChanged?.(effectSource, this.effectLivePreviewParams);
		if (!this.suspended.value) this.startEffectLivePreviewRenderLoop(effectSource);
		this.playbackState.value = { mode: 'effectLivePreview', effectSource };
	}

	public updateEffectLivePreviewParamValues(effectSource: EffectLivePreviewSource, params: EffectLivePreviewParamValues) {
		if (this.disposed) return;
		const current = this.livePreviewEffectSource.value;
		if (current?.type !== effectSource.type || current.id !== effectSource.id) {
			this.startEffectLivePreview(effectSource, params);
			return;
		}
		this.effectLivePreviewParams = deepClone(params);
		this.onEffectLivePreviewInputsChanged?.(effectSource, this.effectLivePreviewParams);
		if (!this.suspended.value) this.effectLivePreviewRenderer.updateEffectLivePreviewParamValues(params);
	}

	public playTimeline() {
		if (this.disposed) return;
		this.cancelTimelineBake();
		if (this.isTimelinePlaying.value) return;
		this.pendingTimelineSeek = false;
		this.timelineRenderer.cancelSeek();
		this.switchToTimeline();
		// 同じエラー文は再通知されない。既に失敗している場合は描画の再試行だけを行い、
		// 成功でエラーが解除されるまで音声時計を開始しない。
		if (this.timelineRenderer.errorMessage.value) { this.refresh(); return; }
		const duration = this.getDuration();
		if (duration <= 0) return;
		if (this.timelineTime.value >= duration) this.timelineTime.value = 0;
		this.timelineSeekMode = 'frame';
		this.timelineTime.value = this.snapTimelineTime(this.timelineTime.value);
		this.playbackState.value = { mode: 'timeline', playing: true };
		if (this.suspended.value) return;
		this.audio?.start(this.timelineTime.value, duration);
		this.refresh();

		let previousAdvanceTime: number | null = null;
		const renderLoop = (timestamp: number) => {
			if (!this.isTimelinePlaying.value) return;
			// エラー文の変化ではなく現在の状態を見る。同じ表示フレームの間も停止できるようにする。
			if (this.audio?.error.value || this.timelineRenderer.errorMessage.value) { this.pauseTimeline(); return; }
			this.timelineRafId = window.requestAnimationFrame(renderLoop);
			if (previousAdvanceTime == null) {
				// 停止中の実時間を再生時刻へ加算しない。
				previousAdvanceTime = timestamp;
				return;
			}
			const nextTime = this.audio ? this.audio.currentTime() : (this.timelineTime.value + timestamp - previousAdvanceTime) % this.getDuration();
			this.timelineSeekMode = 'frame';
			// RAFの間隔でもFPS制限すると、音声時計との位相差や浮動小数点の誤差で
			// フレーム境界を逃す。毎RAFで時計を読み、表示フレームが変わった時だけ要求する。
			const previousRequest = this.lastTimelinePreviewRequest;
			if (previousRequest?.seekMode === 'frame' && previousRequest.time === this.getTimelineRenderTime(nextTime)) return;
			// 低FPS設定でUI全体を毎RAF更新しない。音声がない場合の経過時間は、
			// 最後に反映した時刻からまとめて加算し、省略したRAFの時間も保持する。
			this.timelineTime.value = nextTime;
			previousAdvanceTime = timestamp;
			this.refresh();
		};
		this.timelineRafId = window.requestAnimationFrame(renderLoop);
	}

	public pauseTimeline() {
		if (this.disposed) return;
		this.stopTimelinePlayback();
		this.refresh();
	}

	/** 停止と表示時刻の丸めを分け、コマ送りは丸め前の音声時刻から移動先を決める。 */
	private stopTimelinePlayback() {
		this.cancelTimelineBake();
		if (this.isTimelinePlaying.value && this.audio) this.timelineTime.value = this.audio.currentTime();
		this.audio?.stop();
		if (this.timelineRafId != null) {
			window.cancelAnimationFrame(this.timelineRafId);
			this.timelineRafId = null;
		}
		if (this.playbackState.value.mode === 'timeline') {
			this.playbackState.value = { mode: 'timeline', playing: false };
		}
	}

	public showTimeline() {
		if (this.disposed) return;
		this.switchToTimeline();
		this.refresh();
	}

	public showMediaPlayer() {
		if (this.disposed || this.playbackState.value.mode === 'mediaPlayer') return;
		this.pendingTimelineSeek = false;
		this.timelineRenderer.cancelSeek();
		this.stopTimelinePlayback();
		this.stopEffectLivePreview();
		this.playbackState.value = { mode: 'mediaPlayer' };
	}

	public seekTimeline(time: number, isManualSeek = true, seekMode: TimelinePreviewSeekMode = 'frame') {
		if (this.disposed) return;
		this.cancelTimelineBake();
		this.switchToTimeline();
		this.timelineSeekMode = seekMode;
		this.timelineTime.value = seekMode === 'precise' ? Math.max(0, time) : this.snapTimelineTime(time);
		this.pendingTimelineSeek = isManualSeek && !this.isTimelinePlaying.value;
		if (this.isTimelinePlaying.value) this.audio?.start(this.timelineTime.value, this.getDuration());
		this.refresh();
	}

	private snapTimelineTime(time: number): number {
		const fps = this.getTimelinePreviewFps();
		if (fps == null || fps <= 0) return Math.max(0, time);
		const snapped = getTimelinePreviewFrameTime(time, fps);
		const duration = this.getDuration();
		// 終端は再生区間外。区間内からの通常シークだけを最終フレームへ制限し、
		// 区間外にも置けるキーフレームへのジャンプは引き続き許可する。
		return time <= duration && Number.isFinite(duration) && duration > 0
			? Math.min(snapped, Math.max(0, Math.ceil(duration * fps / 1000) - 1) * 1000 / fps) : snapped;
	}

	public stepTimelineFrame(direction: -1 | 1) {
		if (this.disposed) return;
		this.stopTimelinePlayback();
		const fps = this.getTimelinePreviewFps();
		if (fps == null || fps <= 0) return;
		// 精密位置からも隣の境界へ進む。四捨五入してから加減すると一枚飛ばしてしまう。
		const position = this.timelineTime.value * fps / 1000;
		const frame = direction === 1 ? Math.floor(position + 1e-7) + 1 : Math.ceil(position - 1e-7) - 1;
		this.seekTimeline(Math.min(this.getDuration(), Math.max(0, frame) * 1000 / fps));
	}

	/** 実時間の時計を使わず、GPU完了ごとにプレビューの次のフレームを要求する。 */
	public async toggleTimelineBake(): Promise<void> {
		if (this.disposed) return;
		const currentBake = this.timelineBake.value;
		if (currentBake != null) {
			// 送信済みの描画は取り消せない。再押下では一枚の完了を待って止める。
			currentBake.stopRequested = true;
			return;
		}
		const fps = this.getTimelinePreviewFps();
		const duration = this.getDuration();
		if (this.suspended.value || !this.timelineRenderer.isReady.value || !this.timelineRenderer.isFrameCacheEnabled.value
			|| this.timelineRenderer.errorMessage.value != null || fps == null || !Number.isFinite(fps) || fps <= 0
			|| !Number.isFinite(duration) || duration <= 0) return;
		this.stopTimelinePlayback();
		this.switchToTimeline();
		this.pendingTimelineSeek = false;
		this.timelineRenderer.cancelSeek();
		if (this.timelineTime.value >= duration) return;
		this.timelineSeekMode = 'frame';
		const endFrame = Math.ceil(duration * fps / 1000);
		const startFrame = Math.min(endFrame - 1, getTimelinePreviewFrameIndex(this.timelineTime.value, fps));
		const bake = { stopRequested: false };
		this.timelineBake.value = bake;
		const stopWatchingCacheUsage = watch(() => this.timelineRenderer.frameCacheUsageRatio.value, ratio => {
			// 容量通知は間引かれるため、超過を一度検知したら停止要求を保持する。
			// GPU処理は取り消さず、手動停止と同じく現在の一枚が終わってから止める。
			if (ratio != null && ratio > 0.9) bake.stopRequested = true;
		}, { immediate: true, flush: 'sync' });
		try {
			for (let frame = startFrame; frame < endFrame; frame++) {
				if (this.timelineBake.value !== bake || bake.stopRequested) break;
				// 加算を繰り返すと誤差が蓄積するため、常に整数の番号から境界を求める。
				// キャッシュの有無は通常描画へ委ね、LRUもそのまま適用する。
				const time = frame * 1000 / fps;
				this.timelineTime.value = time;
				if (!await this.timelineRenderer.renderTimelineAtAndWait(time)) break;
			}
		} finally {
			stopWatchingCacheUsage();
			// 通常操作から新しいBAKEが始まっていても、古い待機の終了で止めない。
			if (this.timelineBake.value === bake) this.timelineBake.value = null;
		}
	}

	public cancelTimelineBake() {
		if (this.timelineBake.value == null) return;
		this.timelineBake.value = null;
		this.timelineRenderer.cancelSeek();
	}

	public updateTimelinePreviewFps() {
		if (this.disposed) return;
		this.timelineSeekMode = 'frame';
		if (!this.isTimelinePlaying.value) this.timelineTime.value = this.snapTimelineTime(this.timelineTime.value);
		this.refresh();
	}

	/** 編集・Undo/Redoでは旧PCMを破棄し、実際に聞こえていた位置から生成し直す。 */
	public refreshAudio() {
		if (this.disposed) return;
		this.cancelTimelineBake();
		if (!this.isTimelinePlaying.value) return;
		if (this.getDuration() <= 0) { this.pauseTimeline(); return; }
		if (this.audio) this.timelineTime.value = this.audio.currentTime() % this.getDuration();
		this.audio?.start(this.timelineTime.value, this.getDuration());
	}

	/** 表示モードによらず両プレビューの履歴を初期化し、現在位置から描画を再開する。 */
	public resetRenderHistory() {
		if (this.disposed) return;
		this.cancelTimelineBake();
		this.timelineRenderer.resetRenderHistory();
		this.effectLivePreviewRenderer.resetRenderHistory();
		this.refresh();
	}

	/** 編集による再描画では表示モードを切り替えない。Effect Live PreviewはWorkerのループが描画する。 */
	public refresh() {
		if (this.disposed) return;
		this.cancelTimelineBake();
		if (!this.suspended.value && this.playbackState.value.mode === 'timeline' && this.timelineRenderer.isReady.value) {
			// 音声時計自体は丸めない。表示する画像だけを丸め誤差を許容したフレーム境界に揃え、
			// 停止中はカーソルの時刻も描画時刻に一致させる。
			const precise = this.timelineSeekMode === 'precise';
			const renderTime = this.getTimelineRenderTime(this.timelineTime.value);
			if (!this.isTimelinePlaying.value && !precise) this.timelineTime.value = renderTime;
			// 編集・シーク・Worker再生成後の明示的なrefreshは、同じフレームでも必ず描き直す。
			this.lastTimelinePreviewRequest = { time: renderTime, seekMode: this.timelineSeekMode };
			if (precise) {
				const manualSeek = this.pendingTimelineSeek;
				this.pendingTimelineSeek = false;
				this.timelineRenderer.renderTimelineAt(renderTime, manualSeek, 'precise');
				return;
			}
			if (this.pendingTimelineSeek) {
				this.pendingTimelineSeek = false;
				this.timelineRenderer.renderTimelineAt(renderTime, true);
			} else this.timelineRenderer.renderTimelineAt(renderTime);
		}
	}

	private getTimelineRenderTime(time: number): number {
		const fps = this.getTimelinePreviewFps();
		if (this.timelineSeekMode === 'precise' || fps == null || fps <= 0) return time;
		if (!this.isTimelinePlaying.value) return this.snapTimelineTime(time);
		// 60Hzの33.333...msが33.3msへ丸められると、厳密な切り捨てでは一つ前のフレームを
		// 重複表示し、次の更新で一枚飛ばしてしまう。境界直前の小さな揺れだけを許容する。
		// 補正は表示フレームの選択に限定し、再生時計や精密シークの時刻には戻さない。
		const frameBoundaryToleranceMs = Math.min(0.5, 1000 / fps / 2);
		const frameIndex = Math.max(0, Math.floor((time + frameBoundaryToleranceMs) * fps / 1000));
		const duration = this.getDuration();
		// 終端直前の許容誤差で区間外の透明フレームを先行表示しない。端数を持つ最終フレームを
		// 含めてScene内に制限し、先頭への周回は丸め前の再生時計が戻ったときに行う。
		const lastFrameIndex = time <= duration && Number.isFinite(duration) && duration > 0
			? Math.max(0, Math.ceil(duration * fps / 1000) - 1) : Infinity;
		return Math.min(frameIndex, lastFrameIndex) * 1000 / fps;
	}

	/** Workerを解放する間も、表示モードと再開位置を保持する。 */
	public suspend() {
		if (this.disposed) return;
		this.cancelTimelineBake();
		if (this.suspended.value) return;
		this.timelineRenderer.cancelSeek();
		if (this.isTimelinePlaying.value && this.audio) this.timelineTime.value = this.audio.currentTime();
		this.audio?.stop();
		if (this.timelineRafId != null) window.cancelAnimationFrame(this.timelineRafId);
		this.timelineRafId = null;
		if (this.playbackState.value.mode === 'effectLivePreview') this.effectLivePreviewRenderer.stopRenderLoop();
		this.suspended.value = true;
	}

	public resume() {
		if (this.disposed) return;
		if (!this.suspended.value) return;
		this.suspended.value = false;
		const state = this.playbackState.value;
		if (state.mode === 'effectLivePreview') {
			this.startEffectLivePreviewRenderLoop(state.effectSource);
		} else if (state.mode === 'timeline' && state.playing) {
			this.playbackState.value = { mode: 'timeline', playing: false };
			this.playTimeline();
		} else {
			this.refresh();
		}
	}

	private startEffectLivePreviewRenderLoop(effectSource: EffectLivePreviewSource) {
		// 対象と解像度の設定を一緒に渡し、切替時やWorkerの再生成時もその対象の設定で描画する。
		this.effectLivePreviewRenderer.startEffectLivePreviewRenderLoop(
			effectSource, this.effectLivePreviewParams, this.getEffectLivePreviewResolutionSetting?.(effectSource) ?? DEFAULT_EFFECT_LIVE_PREVIEW_RESOLUTION_SETTING,
		);
	}

	public dispose() {
		if (this.disposed) return;
		this.disposed = true;
		this.pendingTimelineSeek = false;
		this.timelineRenderer.cancelSeek();
		// 終了時には再描画せず、遅れて届く操作でも再開できない状態にする。
		this.stopTimelinePlayback();
		this.switchToTimeline();
		this.suspended.value = true;
	}

	private switchToTimeline() {
		if (this.playbackState.value.mode === 'timeline') return;
		this.stopEffectLivePreview();
		this.playbackState.value = { mode: 'timeline', playing: false };
	}

	private stopEffectLivePreview() {
		if (!this.suspended.value && this.playbackState.value.mode === 'effectLivePreview') this.effectLivePreviewRenderer.stopRenderLoop();
	}
}
