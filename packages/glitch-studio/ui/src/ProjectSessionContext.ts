import type { ImageValueRange, ImageValueScale } from '@gs/shared/utility/image-value-scale.ts';
import { resolveImageAnalysisValueScale } from '@gs/shared/utility/image-analysis.ts';
import type { ImageAnalysisTarget } from '@gs/shared/utility/image-analysis.ts';
import type { Resolution } from '@gs/shared/resolution.ts';
import type { PreviewImageAnalysisSettings, PreviewWaveformCanvasSizes } from '@gs/glitch-studio_shared/preview-image-analysis.ts';
import { resolvePreviewAnalysisImageSource } from '@gs/glitch-studio_shared/preview-image-analysis.ts';
import { HighResolutionImageAnalysisController } from './HighResolutionImageAnalysisController.ts';
import { CoalescedAsyncUpdate } from './utility/coalesced-async-update.ts';
import { FULL_PREVIEW_IMAGE_ANALYSIS_VIEWPORT } from '@gs/glitch-studio_shared/preview-image-analysis-viewport.ts';
import type { PreviewImageAnalysisViewport } from '@gs/glitch-studio_shared/preview-image-analysis-viewport.ts';
import type { PreviewWaveformViewports } from '@gs/glitch-studio_shared/preview-waveform-viewport.ts';
import type { PreviewGamutCompressionSettings } from '@gs/glitch-studio_shared/preview-gamut-compression.ts';
import type { PreviewGamutWarningSettings } from '@gs/glitch-studio_shared/preview-gamut-warning.ts';
import type { PreviewImageSource } from '@gs/glitch-studio_shared/preview-image-source.ts';
import { canUseEffectLivePreviewInput } from '@gs/glitch-studio_shared/effect-live-preview-input.ts';
import { DEFAULT_EFFECT_LIVE_PREVIEW_RESOLUTION_SETTING, resolveEffectLivePreviewResolutionOverride } from '@gs/glitch-studio_shared/effect-live-preview-resolution.ts';
import type { EffectLivePreviewResolutionSetting } from '@gs/glitch-studio_shared/effect-live-preview-resolution.ts';
import { findTimelineLayer, flattenTimelineLayers } from '@gs/subsystems_timeline_shared/layer-tree.ts';
import { getVoicevoxRequests } from '@gs/subsystems_timeline_shared/voicevox-requests.ts';
import { getVoicevoxRequestKey, createSpeechResolver } from '@gs/subsystems_timeline_shared/layers/voicevox/voicevox.ts';
import { openAudioFile } from '@gs/subsystems_audio_renderer/audio-file.ts';
import { genId } from '@gs/shared/utility/id.ts';
import { areDataTypesEqual } from '@gs/shared/data-type/data-type.ts';

import { getTimelineScenesWithProjectFunctionCurves } from '@gs/glitch-studio_shared/project/function-curves.ts';
import { computed, ref, shallowReactive, shallowRef, markRaw, nextTick, watch } from 'vue';
import type { Ref, ShallowRef } from 'vue';
import { deepClone } from '@gs/shared/utility/deep-clone.js';
import { getSceneDuration } from '@gs/subsystems_timeline_shared/scenes.js';
import { deepEqual } from '@gs/shared/utility/deep-equal.js';
import { nativeEffectDefinitions as effectDefinitions } from '@gs/subsystems_effect_native-effects/definitions.ts';
import { getSceneAudioClips } from '@gs/subsystems_timeline_shared/scene-audio.js';
import { VoicevoxGeneration } from './audio/voicevox-generation.ts';
import { AudioOutput } from './audio/audio-output.ts';
import { EffectLivePreviewManagerController } from './EffectLivePreviewManagerController.ts';
import { MediaPlayerController } from './MediaPlayerController.ts';
import type { MediaPlayerRendererController } from './MediaPlayerRendererController.ts';
import type { MediaPlayerPreviewOptions } from '@gs/glitch-studio_renderer/media-player-renderer.ts';
import { preferences } from './preferences.ts';
import { TimelineRendererManagerController } from './TimelineRendererManagerController.ts';
import { TimelineAudioPreview } from './audio/timeline-audio-preview.ts';
import { PreviewPlaybackController } from './PreviewPlaybackController.ts';
import type { PreviewPlaybackState } from './PreviewPlaybackController.ts';
import { RendererProjectSynchronizer } from './RendererProjectSynchronizer.ts';
import { ProjectRenderValidation } from './ProjectRenderValidation.ts';
import { PreviewRenderEngine } from './PreviewRenderEngine.ts';
import { DEFAULT_EFFECT_LIVE_PREVIEW_SAMPLE_IMAGE_ID } from './utility/effect-live-preview-sample-images.ts';
import { PreviewParameterEditingController } from './utility/preview-parameter-editing.ts';
import { getImageAnalysisValueRange } from './utility/image-analysis-range.ts';
import { getProjectDisplayName } from './utility/project-display-name.ts';
import type { ImageAnalysisRangePreset } from './utility/image-analysis-range.ts';
import { ProjectSaveController } from './ProjectSaveController.ts';
import { ProjectScriptingController } from './scripting/ProjectScriptingController.ts';
import { showProjectScriptDialog } from './scripting/project-script-dialog.ts';
import type { ProjectFileOperationController } from './ProjectFileOperationController.ts';
import { getRendererAssets } from './utility/renderer-assets.ts';
import { resolveExternalAssets } from './external-assets.ts';
import { getTimelineEditorState, getSelectedTimelineLayerId } from './utility/timeline-editor-state.ts';
import type { TimelineClipboard } from './utility/timeline-editor-state.ts';
import type { WorkspacePanelRevealRequest } from './utility/workspace-panel-reveal.ts';
import type { GeneratedSpeech } from '@gs/glitch-studio_shared/voicevox.ts';
import type { VoicevoxSpeaker } from '@gs/glitch-studio_shared/voicevox.ts';
import type { ProjectFileHandle } from './gsproj.ts';
import type { ProjectContext } from './Project.ts';
import type { TimelineRendererManagerDynamicOptions } from '@gs/glitch-studio_renderer/timeline-renderer-manager.ts';
import type { EffectLivePreviewManagerDynamicOptions } from '@gs/glitch-studio_renderer/effect-live-preview-manager.ts';
import type { EffectLivePreviewMediaSelection, EffectLivePreviewParamValues, EffectLivePreviewSource } from './types/effect-live-preview.ts';
import { i18n } from '@/i18n.ts';
import * as ui from '@/ui.ts';

const DEFAULT_TIMELINE_PREVIEW_MOTION_BLUR_SAMPLES = 0;
const DEFAULT_EFFECT_LIVE_PREVIEW_MEDIA_SELECTION = {
	kind: 'sampleImage',
	sampleImageId: DEFAULT_EFFECT_LIVE_PREVIEW_SAMPLE_IMAGE_ID,
} as const satisfies EffectLivePreviewMediaSelection;

export const TIMELINE_PREVIEW_MOTION_BLUR_SAMPLE_OPTIONS = [0, 2, 4, 8] as const;

export class ProjectSessionContext {
	public readonly id: string;
	// プロジェクト外への参照を貼り付けないよう、内部クリップボードもセッションに閉じる。
	public readonly timelineClipboard = shallowRef<TimelineClipboard | null>(null);
	public readonly workspacePanelRevealRequest = shallowRef<WorkspacePanelRevealRequest | null>(null);
	// 表示だけの状態をセッション内で保持し、選択切替でも復元する。保存・Undo/Redoには含めない。
	public readonly parameterExpansionStates = shallowReactive(new Map<string, boolean>());
	private disposed = false;
	private startupStarted = false;
	private disposal: Promise<void> | null = null;
	private readonly sessionDisposers: (() => void)[] = [];
	public get isDisposed() { return this.disposed; }
	private readonly onWindowFocus = () => {
		if (!this.disposed) void resolveExternalAssets(this.projectContext.stateManager.state.assets.value);
	};
	private synchronizedPreviewDisplayMode: PreviewPlaybackState['mode'] | null = null;
	// 複数のパネルやプレビュー対象メニューから、同じ一時的な入力値を使う。
	private readonly effectLivePreviewMediaSelections = shallowReactive(new Map<string, EffectLivePreviewMediaSelection>());
	private readonly nodesEffectPreviewParamValues = shallowReactive(new Map<string, EffectLivePreviewParamValues>());
	private readonly customShaderEffectPreviewParamValues = shallowReactive(new Map<string, EffectLivePreviewParamValues>());
	private readonly effectLivePreviewResolutionSettings = shallowReactive(new Map<string, EffectLivePreviewResolutionSetting>());
	public readonly previewParameterEditing = markRaw(new PreviewParameterEditingController());
	public readonly projectContext: ProjectContext;
	public readonly scripting: ProjectScriptingController;
	public activeSceneId: Ref<string | null>;
	public timelineEvaluationScenes = computed(() => getTimelineScenesWithProjectFunctionCurves(
		this.projectContext.stateManager.state.timelineScenes.value, this.projectContext.stateManager.state.functionCurves.value,
	));
	public activeScene = computed(() => this.projectContext.stateManager.state.timelineScenes.value.find(scene => scene.id === this.activeSceneId.value) ?? null);
	public selectedTimelineLayer = computed(() => {
		const scene = this.activeScene.value;
		if (scene == null) return null;
		const layerId = getSelectedTimelineLayerId(getTimelineEditorState(scene).selection);
		return (layerId == null ? null : findTimelineLayer(scene.layers, layerId)) ?? null;
	});
	public effectLivePreviewFpsLimit = ref<number | null>(60);
	public timelinePreviewFpsFactor = ref(0.5);
	public timelinePreviewMotionBlurSamples = ref<(typeof TIMELINE_PREVIEW_MOTION_BLUR_SAMPLE_OPTIONS)[number]>(DEFAULT_TIMELINE_PREVIEW_MOTION_BLUR_SAMPLES);
	public effectLivePreviewTimeFactor = ref(1);
	public resolutionFactor: Ref<number>;
	public readonly activeEffectLivePreviewResolutionOverride = computed(() => {
		const source = this.previewPlayback.livePreviewEffectSource.value;
		return source == null ? null : resolveEffectLivePreviewResolutionOverride(
			this.getEffectLivePreviewResolutionSetting(source), this.effectLivePreviewManagerController.previewInputResolution.value,
		);
	});
	public highlightClipping = ref(false);
	/** 警告の判定対象だけを切り替え、作品・解析・保存データは変更しない。 */
	public previewWarningImageSource = ref<PreviewImageSource>('original');
	/** 判定色域も両プレビューで共有し、プロジェクトや環境設定には保存しない。 */
	public previewGamutWarning = shallowRef<PreviewGamutWarningSettings>({ enabled: false, referenceGamut: 'srgb', bounds: 'unit' });
	/** 作品・保存データとは独立した、両プレビュー共通の表示用露出（EV）。 */
	public previewExposure = ref(0);
	/** 両プレビュー共通のsRGB確認。作品・保存データを変更せず、色域圧縮の設定値も保持する。 */
	public previewSrgbProof = ref(false);
	/** カスタム量はモード切替でも保持する。変更はオブジェクトを置き換えて両Workerへ同期する。 */
	public previewGamutCompression = shallowRef<PreviewGamutCompressionSettings>({ mode: 'none', customAmount: 0.5 });
	public analysisValueScale = ref<ImageValueScale>('srgb');
	public analysisTarget = ref<ImageAnalysisTarget>('rgb');
	/** RGB以外では元画像へ固定するが、RGBへ戻った際の選択値は保持する。 */
	public analysisImageSource = ref<PreviewImageSource>('original');
	public analysisRangePreset = ref<ImageAnalysisRangePreset>('zeroToOne');
	public analysisCustomRange = ref<ImageValueRange>({ minimum: 0, maximum: 1 });
	public analysisValueRange = computed(() => getImageAnalysisValueRange(this.analysisRangePreset.value, this.analysisCustomRange.value));
	public readonly highResolutionImageAnalysis: HighResolutionImageAnalysisController<EffectLivePreviewManagerController | TimelineRendererManagerController | MediaPlayerRendererController>;
	public readonly analysisWaveformCanvasSizes = shallowRef<PreviewWaveformCanvasSizes | null>(null);
	public readonly analysisWaveformViewports = shallowRef<PreviewWaveformViewports | null>(null);
	public readonly analysisHistogramViewport = shallowRef<ImageValueRange | null>(null);
	private readonly displayedWaveformViewports = shallowRef<PreviewWaveformViewports | null>(null);
	private readonly displayedHistogramViewport = shallowRef<ImageValueRange | null>(null);
	private readonly imageAnalysisDisplayUpdate: CoalescedAsyncUpdate;
	public readonly imageAnalysisSettings = computed<PreviewImageAnalysisSettings>(() => ({ target: this.analysisTarget.value, valueScale: this.analysisValueScale.value,
		imageSource: resolvePreviewAnalysisImageSource(this.analysisTarget.value, this.analysisImageSource.value),
		imageAdjustments: { exposure: this.previewExposure.value, srgbProof: this.previewSrgbProof.value, gamutCompression: { ...this.previewGamutCompression.value } },
		valueRange: { ...this.analysisValueRange.value }, waveformCanvasSizes: this.analysisWaveformCanvasSizes.value, waveformViewports: this.analysisWaveformViewports.value, histogramViewport: this.analysisHistogramViewport.value }));
	public readonly displayedImageAnalysisSettings = computed(() => this.highResolutionImageAnalysis.displayedSettings.value ?? { ...this.imageAnalysisSettings.value, waveformViewports: this.displayedWaveformViewports.value, histogramViewport: this.displayedHistogramViewport.value });
	public readonly imageAnalysisRenderer = computed(() => this.highResolutionImageAnalysis.source.value ?? this.activePreviewRenderer.value);
	public readonly imageAnalysisAvailable = computed(() => preferences.r.analysisMonitorsEnabled.value && !this.renderEngine.isSuspended.value && this.activePreviewRenderer.value.isReady.value);
	public audioOutput = markRaw(new AudioOutput());
	public readonly mediaPlayer: MediaPlayerController;
	public effectLivePreviewManagerController: EffectLivePreviewManagerController;
	public timelineRendererManagerController: TimelineRendererManagerController;
	public timelineAudioPreview: TimelineAudioPreview;
	public previewPlayback: PreviewPlaybackController;
	public readonly voicevoxGeneration: VoicevoxGeneration;
	public readonly voicevoxConnection = { endpoint: ref('http://127.0.0.1:50021'), version: ref(''), speakers: ref<VoicevoxSpeaker[]>([]) };
	private readonly previewSpeech: ShallowRef<GeneratedSpeech[]>;
	private pendingSceneSeek: number | null = null;
	private scenePlaybackTimes = new Map<string, number>();
	public readonly renderValidation: ProjectRenderValidation;
	public readonly renderEngine: PreviewRenderEngine;
	private readonly rendererProjectSynchronizer: RendererProjectSynchronizer;
	private readonly projectSaveController: ProjectSaveController;
	public activePreviewRenderer = computed(() => {
		switch (this.previewPlayback.state.value.mode) {
			case 'effectLivePreview': return this.effectLivePreviewManagerController;
			case 'mediaPlayer': return this.mediaPlayer.renderer;
			case 'timeline': return this.timelineRendererManagerController;
		}
	});
	public get projectFileName() { return this.projectSaveController.projectFileName; }
	public readonly projectDisplayName = computed(() => getProjectDisplayName(this.projectContext.stateManager.state.name.value, this.projectFileName.value));
	public get projectFileHandle() { return this.projectSaveController.projectFileHandle; }
	public get hasUnsavedChanges() { return this.projectSaveController.hasUnsavedChanges; }
	public get isProjectSaving() { return this.projectSaveController.isProjectSaving; }
	public get projectBackupAccess() { return this.projectSaveController.projectBackupAccess; }
	public get projectBackupStatus() { return this.projectSaveController.projectBackupStatus; }

	constructor(projectContext: ProjectContext, options: {
		id: string;
		fileName: string | null;
		fileHandle: ProjectFileHandle | null;
		fileOperations: ProjectFileOperationController;
		checkSaveDestination: (handle: ProjectFileHandle) => Promise<void>;
	}) {
		this.id = options.id;
		markRaw(this);
		this.projectContext = projectContext;
		this.scripting = new ProjectScriptingController(projectContext.stateManager, {
			dialog: (request, signal) => showProjectScriptDialog(this, request, signal),
			showError: async message => {
				await showProjectScriptDialog(this, { kind: 'alert', title: i18n.ts._Scripting.ErrorTitle, text: message, defaultValue: null, items: [] }, null, 'error');
			},
			historyLabel: i18n.ts._Scripting.HistoryLabel,
			outputTruncated: i18n.ts._Scripting.OutputTruncated,
		});
		const state = projectContext.stateManager.state;
		// 初期値は購読前に決める。初回のScene選択を切替操作として扱わず、生成音声も最初の起動から渡す。
		this.activeSceneId = ref(state.timelineScenes.value[0]?.id ?? null);
		this.previewSpeech = shallowRef(deepClone(state.generatedSpeech.value));
		const maxDimension = Math.max(state.resolution.value.width, state.resolution.value.height);
		this.resolutionFactor = ref(maxDimension > 3000 ? 0.25 : maxDimension > 1500 ? 0.5 : 1);
		this.renderValidation = markRaw(new ProjectRenderValidation(state, effectDefinitions));
		this.renderValidation.reset();

		// 保存済みのAnalyze設定をWorker生成より先に渡す。切り替え時も、映像レンダラーの
		// 再生成を待たず音声モニターを止める。音声再生・作品内の音声解析には適用しない。
		this.sessionDisposers.push(watch(preferences.r.analysisMonitorsEnabled, enabled => {
			void this.audioOutput.preview.setAnalysisEnabled(enabled);
		}, { immediate: true, flush: 'sync' }));

		// Sceneを削除・Undoした場合にも、UIが存在しないSceneを編集し続けないようにする。
		this.sessionDisposers.push(watch(() => this.projectContext.stateManager.state.timelineScenes.value.map(scene => scene.id), ids => {
			if (this.activeSceneId.value == null || !ids.includes(this.activeSceneId.value)) this.activeSceneId.value = ids[0] ?? null;
		}, { flush: 'sync' }));

		this.effectLivePreviewManagerController = markRaw(new EffectLivePreviewManagerController(this.audioOutput));
		this.timelineRendererManagerController = markRaw(new TimelineRendererManagerController());
		this.mediaPlayer = markRaw(new MediaPlayerController(
			this.audioOutput,
			id => this.projectContext.stateManager.state.assets.value.find(asset => asset.id === id),
			() => ({
				displayMode: preferences.r.previewDisplayMode.value,
				analysisEnabled: preferences.r.analysisMonitorsEnabled.value,
				preview: this.getMediaPlayerPreviewOptions(),
			}),
			() => { void resolveExternalAssets(this.projectContext.stateManager.state.assets.value); },
		));

		this.timelineAudioPreview = markRaw(new TimelineAudioPreview(
			() => this.audioOutput.getOutput(),
			() => ({
				generatedSpeech: this.previewSpeech.value,
				assets: deepClone(this.projectContext.stateManager.state.assets.value),
				timelineScenes: deepClone(this.timelineEvaluationScenes.value),
				sceneId: this.activeSceneId.value,
			}),
		));

		this.previewPlayback = markRaw(new PreviewPlaybackController(
			this.effectLivePreviewManagerController,
			this.timelineRendererManagerController,
			() => this.projectContext.stateManager.state.timelineFps.value * this.timelinePreviewFpsFactor.value,
			() => this.activeScene.value == null ? 0 : getSceneDuration(this.activeScene.value),
			this.timelineAudioPreview,
			(effectSource, params) => {
				this.renderValidation.setEffectLivePreviewInputs(effectSource, params);
				this.renderEngine.setValidationError(this.renderValidation.errorMessage.value);
				this.renderEngine.notifyContentChange();
			},
			effectSource => this.getEffectLivePreviewResolutionSetting(effectSource),
		));
		this.sessionDisposers.push(watch(() => JSON.stringify([this.previewPlayback.livePreviewEffectSource.value, this.activeSceneId.value]),
			() => this.previewParameterEditing.clear(), { flush: 'sync' }));
		this.renderEngine = markRaw(new PreviewRenderEngine({
			dispose: reason => {
				if (this.highResolutionImageAnalysis?.source.value !== this.mediaPlayer.renderer) this.highResolutionImageAnalysis?.reset();
				this.imageAnalysisDisplayUpdate?.clear();
				this.displayedWaveformViewports.value = this.analysisWaveformViewports.value;
				this.displayedHistogramViewport.value = this.analysisHistogramViewport.value;
				this.synchronizedPreviewDisplayMode = null;
				this.previewPlayback.suspend();
				this.effectLivePreviewManagerController.disposeManager(reason);
				this.timelineRendererManagerController.disposeManager(reason);
			},
			create: async isCurrent => {
				if (!isCurrent()) return;
				// 初回・設定変更・復旧で同じ境界から取得する。awaitを挟まず両プレビュー分を固定し、
				// 送信後の編集は差分を予約せず、この生成自体を破棄して取り込み直す。
				const state = this.projectContext.stateManager.state;
				const staticOptions = this.getPreviewStaticOptions();
				const previewDisplayMode = this.previewPlayback.state.value.mode;
				const snapshot = deepClone({
					assets: getRendererAssets(state.assets.value),
					project: { customShaderEffects: state.customShaderEffects.value, functionCurves: state.functionCurves.value, nodesEffects: state.nodesEffects.value, timelineScenes: state.timelineScenes.value },
					commonOptions: { resolution: { ...state.resolution.value }, resolutionScale: this.resolutionFactor.value, highlightClipping: this.highlightClipping.value,
						previewWarningImageSource: this.previewWarningImageSource.value, previewGamutWarning: { ...this.previewGamutWarning.value }, previewExposure: this.previewExposure.value, previewSrgbProof: this.previewSrgbProof.value, previewGamutCompression: { ...this.previewGamutCompression.value },
						previewBackground: preferences.s.animatedBgInPreview ? 'checker' as const : 'black' as const, analysisValueScale: this.analysisValueScale.value, analysisTarget: this.analysisTarget.value, analysisImageSource: this.analysisImageSource.value, analysisValueRange: { ...this.analysisValueRange.value }, analysisWaveformCanvasSizes: this.analysisWaveformCanvasSizes.value, analysisWaveformViewports: this.analysisWaveformViewports.value, analysisHistogramViewport: this.analysisHistogramViewport.value },
					effectLivePreviewOptions: { previewActive: previewDisplayMode === 'effectLivePreview', fpsLimit: this.effectLivePreviewFpsLimit.value, effectLivePreviewTimeFactor: this.effectLivePreviewTimeFactor.value },
					timelineOptions: { previewActive: previewDisplayMode === 'timeline', sceneId: this.activeSceneId.value, generatedSpeech: this.previewSpeech.value,
						previewFps: state.timelineFps.value * this.timelinePreviewFpsFactor.value },
				});
				this.synchronizedPreviewDisplayMode = previewDisplayMode;
				const results = await Promise.allSettled([
					this.effectLivePreviewManagerController.initialize({
						staticOptions: staticOptions.effectLivePreview,
						dynamicOptions: { ...snapshot.commonOptions, ...snapshot.effectLivePreviewOptions,
							functionCurves: snapshot.project.functionCurves, nodesEffects: snapshot.project.nodesEffects, customShaderEffects: snapshot.project.customShaderEffects },
						resources: { assets: snapshot.assets },
					}),
					isCurrent() ? this.timelineRendererManagerController.initialize({
						staticOptions: staticOptions.timeline,
						dynamicOptions: { ...snapshot.project, ...snapshot.commonOptions, ...snapshot.timelineOptions },
						resources: { assets: snapshot.assets },
					}) : Promise.resolve(),
				]);
				const failure = results.find(result => result.status === 'rejected');
				if (failure?.status === 'rejected') throw failure.reason;
			},
			onReady: () => {
				this.displayedWaveformViewports.value = this.analysisWaveformViewports.value;
				this.displayedHistogramViewport.value = this.analysisHistogramViewport.value;
				// 初期化中の表示切替も、現在の再生状態から同期してから描画を再開する。
				void this.updatePreviewDisplayActivity();
				this.previewPlayback.resume();
			},
		}));
		this.renderEngine.setValidationError(this.renderValidation.errorMessage.value);
		this.highResolutionImageAnalysis = markRaw(new HighResolutionImageAnalysisController({
			setLivePaused: async paused => {
				await Promise.all([
					this.mediaPlayer.renderer.updateOptions(this.getMediaPlayerPreviewOptions()).catch(() => {}),
					this.updatePreviewOptions({ analysisPaused: paused, analysisTarget: this.analysisTarget.value, analysisImageSource: this.analysisImageSource.value, analysisValueScale: this.analysisValueScale.value, analysisValueRange: { ...this.analysisValueRange.value }, analysisWaveformCanvasSizes: this.analysisWaveformCanvasSizes.value, analysisWaveformViewports: this.analysisWaveformViewports.value, analysisHistogramViewport: this.analysisHistogramViewport.value }),
				]);
				if (!paused) {
					this.displayedWaveformViewports.value = this.analysisWaveformViewports.value;
					this.displayedHistogramViewport.value = this.analysisHistogramViewport.value;
				}
			},
			refreshLive: () => this.previewPlayback.refresh(),
			onError: error => this.renderEngine.fail(error),
		}));
		this.imageAnalysisDisplayUpdate = new CoalescedAsyncUpdate(async () => {
			if (this.highResolutionImageAnalysis.active.value) return;
			const settings = { waveformCanvasSizes: this.analysisWaveformCanvasSizes.value, waveformViewports: this.analysisWaveformViewports.value, histogramViewport: this.analysisHistogramViewport.value };
			const source = this.activePreviewRenderer.value;
			const revision = source.canvasRevision.value;
			if (source === this.mediaPlayer.renderer) {
				await this.mediaPlayer.renderer.setImageAnalysisDisplay(settings).catch(() => {});
			} else {
				await this.renderEngine.runRendererUpdate(() => Promise.all([
					this.effectLivePreviewManagerController.setImageAnalysisDisplay(settings, source === this.effectLivePreviewManagerController),
					this.timelineRendererManagerController.setImageAnalysisDisplay(settings, source === this.timelineRendererManagerController),
				]), { waitForInitialization: true });
			}
			if (!this.highResolutionImageAnalysis.active.value && source === this.activePreviewRenderer.value && revision === source.canvasRevision.value) {
				this.displayedWaveformViewports.value = settings.waveformViewports;
				this.displayedHistogramViewport.value = settings.histogramViewport;
			}
		}, error => this.renderEngine.fail(error));
		this.sessionDisposers.push(watch(() => this.previewPlayback.state.value.mode, (mode, previous) => {
			if ((mode === 'mediaPlayer' || previous === 'mediaPlayer') && this.highResolutionImageAnalysis.active.value) {
				void this.highResolutionImageAnalysis.disable().catch(() => {});
			}
			void this.updatePreviewDisplayActivity();
		}, { flush: 'sync' }));
		// 作品の検証エラーや再初期化でMedia Playerを止めず、編集セッションの休止だけを共有する。
		this.sessionDisposers.push(watch([
			() => this.previewPlayback.state.value.mode === 'mediaPlayer',
			this.renderEngine.isSuspended,
			() => this.mediaPlayer.selectedAsset.value?.fileData,
		], ([selected, suspended]) => this.mediaPlayer.syncSource(selected && !suspended), { flush: 'sync' }));
		this.sessionDisposers.push(watch([preferences.r.previewDisplayMode, preferences.r.analysisMonitorsEnabled], () => {
			void this.mediaPlayer.restartRenderer();
		}));
		this.sessionDisposers.push(watch(this.mediaPlayer.renderer.canvasRevision, () => {
			if (this.highResolutionImageAnalysis.source.value === this.mediaPlayer.renderer) this.highResolutionImageAnalysis.reset();
		}, { flush: 'sync' }));
		const mediaPlayerPreviewUpdate = new CoalescedAsyncUpdate(
			() => this.mediaPlayer.renderer.updateOptions(this.getMediaPlayerPreviewOptions()).catch(() => {}),
			() => {},
		);
		this.sessionDisposers.push(watch([
			this.highlightClipping, this.previewWarningImageSource, this.previewGamutWarning, this.previewExposure,
			this.previewSrgbProof, this.previewGamutCompression, preferences.r.animatedBgInPreview,
			this.analysisTarget, this.analysisImageSource, this.analysisValueScale, this.analysisValueRange,
		], () => { mediaPlayerPreviewUpdate.request(); mediaPlayerPreviewUpdate.flush(); }));
		this.sessionDisposers.push(() => mediaPlayerPreviewUpdate.clear());
		for (const controller of [this.effectLivePreviewManagerController, this.timelineRendererManagerController]) {
			controller.onRenderFailure = (error, origin) => {
				this.renderEngine.fail(error, origin);
				void resolveExternalAssets(this.projectContext.stateManager.state.assets.value);
			};
		}
		window.addEventListener?.('focus', this.onWindowFocus);
		this.effectLivePreviewManagerController.onAssetReadFailure = () => {
			void resolveExternalAssets(this.projectContext.stateManager.state.assets.value);
		};
		const activeEffectKey = computed(() => {
			const source = this.previewPlayback.livePreviewEffectSource.value;
			return source == null ? null : this.effectLivePreviewKey(source);
		});
		const previewMedia = computed(() => {
			const source = this.previewPlayback.livePreviewEffectSource.value;
			return source == null ? null : this.getEffectLivePreviewMediaSelection(source);
		});
		const previewMediaAsset = computed(() => {
			const selection = previewMedia.value;
			return selection?.kind === 'asset' ? projectContext.stateManager.state.assets.value.find(asset => asset.id === selection.assetId) ?? null : null;
		});
		this.sessionDisposers.push(watch([this.effectLivePreviewManagerController.isReady, activeEffectKey, previewMedia, previewMediaAsset, () => previewMediaAsset.value?.fileData],
			([isReady, _key, media, asset]) => {
				if (!isReady) return;
				const supportsAudio = this.previewPlayback.livePreviewEffectSource.value?.type === 'nodesEffectReference';
				const input = media?.kind === 'sampleImage' ? media
					: asset != null ? { kind: 'asset' as const, asset }
					: media?.kind === 'webcam' && media.deviceId != null ? { kind: 'webcam' as const, deviceId: media.deviceId, captureAudio: supportsAudio }
					: media?.kind === 'microphone' && media.deviceId != null ? { kind: 'microphone' as const, deviceId: media.deviceId }
					: null;
				this.effectLivePreviewManagerController.setPreviewInput(input);
			}, { flush: 'post' }));
		this.sessionDisposers.push(watch(this.previewPlayback.livePreviewEffectSource, effectSource => {
			if (effectSource != null) return;
			this.renderValidation.setEffectLivePreviewInputs(null);
			this.renderEngine.setValidationError(this.renderValidation.errorMessage.value);
		}, { flush: 'sync' }));
		this.sessionDisposers.push(watch(() => [...projectContext.stateManager.state.customShaderEffects.value], (registrations, previousRegistrations) => {
			const activeId = this.previewPlayback.livePreviewCustomShaderEffectId.value;
			for (const previous of previousRegistrations) {
				const current = registrations.find(registration => registration.id === previous.id);
				if (current === previous) continue;
				if (current == null) {
					this.customShaderEffectPreviewParamValues.delete(previous.id);
					if (activeId === previous.id) this.previewPlayback.showTimeline();
					continue;
				}
				const values = this.customShaderEffectPreviewParamValues.get(current.id);
				if (values == null) continue;
				// 固定IDが同じでも型が変わった入力は、新しい定義の既定値から試せるようにする。
				const entries = Object.entries(values);
				const compatible = entries.filter(([id]) => {
					const definition = current.definition.paramDefs[id];
					return definition != null && areDataTypesEqual(previous.definition.paramDefs[id].dataType, definition.dataType);
				});
				if (compatible.length === entries.length) continue;
				const next = Object.fromEntries(compatible);
				this.customShaderEffectPreviewParamValues.set(current.id, next);
				if (activeId === current.id) this.previewPlayback.updateEffectLivePreviewParamValues({ type: 'customShaderEffectReference', id: current.id }, next);
			}
		}, { flush: 'sync' }));
		this.sessionDisposers.push(watch(() => this.timelineAudioPreview.error.value, message => {
			if (message != null) {
				this.renderEngine.fail(new Error(message));
				void resolveExternalAssets(this.projectContext.stateManager.state.assets.value);
			}
		}));
		this.sessionDisposers.push(projectContext.stateManager.onChange(changes => {
			this.renderValidation.update(changes);
			this.renderEngine.setValidationError(this.renderValidation.errorMessage.value);
			if (changes.some(change => ['customShaderEffect', 'functionCurves', 'node', 'nodesEffect', 'nodesEffectRegistration', 'layer', 'layerTree', 'layerOrder', 'scene'].includes(change.type))) {
				this.renderEngine.notifyContentChange();
			}
		}));

		this.voicevoxGeneration = markRaw(new VoicevoxGeneration({
			getScenes: () => this.projectContext.stateManager.state.timelineScenes.value,
			getSpeech: () => this.projectContext.stateManager.state.generatedSpeech.value,
			setSpeech: speech => { this.projectContext.stateManager.state.generatedSpeech.value = speech; },
			synthesize: async request => {
				if (!window.desktop) throw new Error('VOICEVOX generation requires the Electron app.');
				const result = await window.desktop.voicevoxSynthesize(request);
				const fileData = new Blob([new Uint8Array(result.data)], { type: 'audio/wav' });
				const audio = await openAudioFile(fileData);
				try {
					return {
						key: getVoicevoxRequestKey(request),
						sourceId: genId(),
						durationMs: audio.durationSeconds * 1000,
						fileData,
						engineVersion: result.engineVersion,
						audioQuery: result.audioQuery,
					};
				} finally { audio.dispose(); }
			},
		}));

		// 再生中は生成結果を採用しない。シークで音声Workerを再作成してもこの一覧を使う。
		this.sessionDisposers.push(watch([this.previewPlayback.isTimelinePlaying, this.projectContext.stateManager.state.generatedSpeech], ([playing], previous) => {
			if (!playing || !previous?.[0]) {
				const speech = this.projectContext.stateManager.state.generatedSpeech.value;
				// 配列だけのコピーでは各音声・AudioQueryにVueのProxyが残り、音声Workerの
				// postMessageが失敗する。ここで入れ子まで通常の値にし、再生中の一覧を固定する。
				if (speech.length !== this.previewSpeech.value.length || speech.some((item, index) => item.sourceId !== this.previewSpeech.value[index]?.sourceId)) this.previewSpeech.value = deepClone(speech);
			}
		}, { flush: 'sync' }));
		this.sessionDisposers.push(watch(this.previewSpeech, speech => {
			void this.updateTimelinePreviewOptions({ generatedSpeech: deepClone(speech) }).then(() => this.previewPlayback.refresh()).catch(error => {
				ui.alert({ type: 'error', text: String(error) });
				console.error(error);
			});
		}, { flush: 'sync' }));

		this.sessionDisposers.push(watch(this.activeSceneId, (sceneId, previousId) => {
			this.renderEngine.notifyContentChange();
			// 音声更新のwatchより前に旧Sceneの時計を止め、切替先の長さで位置を丸めない。
			this.previewPlayback.pauseTimeline();
			if (previousId != null) this.scenePlaybackTimes.set(previousId, this.previewPlayback.currentTimelineTime.value);
			this.pendingSceneSeek = sceneId == null ? 0 : this.scenePlaybackTimes.get(sceneId) ?? 0;
		}, { flush: 'sync' }));

		this.sessionDisposers.push(watch(this.highlightClipping, async value => {
			await this.updatePreviewOptions({ highlightClipping: value });
			this.previewPlayback.refresh();
		}, { flush: 'sync' }));
		this.sessionDisposers.push(watch(this.previewWarningImageSource, async value => {
			await this.updatePreviewOptions({ previewWarningImageSource: value });
			this.previewPlayback.refresh();
		}, { flush: 'sync' }));
		this.sessionDisposers.push(watch(this.previewGamutWarning, async value => {
			await this.updatePreviewOptions({ previewGamutWarning: { ...value } });
			this.previewPlayback.refresh();
		}, { flush: 'sync' }));
		this.sessionDisposers.push(watch(preferences.r.animatedBgInPreview, async value => {
			await this.updatePreviewOptions({ previewBackground: value ? 'checker' : 'black' });
			this.previewPlayback.refresh();
		}, { flush: 'sync' }));

		this.sessionDisposers.push(watch([this.analysisTarget, this.analysisValueScale, this.analysisValueRange, this.analysisImageSource], async ([target, valueScale, valueRange, imageSource]) => {
			const resolvedValueScale = resolveImageAnalysisValueScale(target, valueScale);
			if (resolvedValueScale !== valueScale) {
				// 同期watchへ再入して、有効な対象・範囲の組だけをRendererへ渡す。
				this.analysisValueScale.value = resolvedValueScale;
				return;
			}
			if (this.highResolutionImageAnalysis.active.value) {
				this.highResolutionImageAnalysis.update(this.imageAnalysisSettings.value);
				return;
			}
			await this.updatePreviewOptions({ analysisTarget: target, analysisImageSource: imageSource, analysisValueScale: valueScale, analysisValueRange: { ...valueRange } });
			this.previewPlayback.refresh();
		}, { flush: 'sync' }));

		this.sessionDisposers.push(watch([this.analysisWaveformCanvasSizes, this.analysisWaveformViewports, this.analysisHistogramViewport, this.activePreviewRenderer], () => {
			if (this.highResolutionImageAnalysis.active.value) {
				this.highResolutionImageAnalysis.update(this.imageAnalysisSettings.value);
				return;
			}
			this.imageAnalysisDisplayUpdate.request();
		}, { flush: 'sync' }));

		this.sessionDisposers.push(watch(this.previewExposure, async value => {
			await this.updatePreviewOptions({ previewExposure: value });
			this.refreshHeldDisplayAnalysis();
			this.previewPlayback.refresh();
		}, { flush: 'sync' }));
		this.sessionDisposers.push(watch(this.previewSrgbProof, async value => {
			await this.updatePreviewOptions({ previewSrgbProof: value });
			this.refreshHeldDisplayAnalysis();
			this.previewPlayback.refresh();
		}, { flush: 'sync' }));
		this.sessionDisposers.push(watch(this.previewGamutCompression, async value => {
			await this.updatePreviewOptions({ previewGamutCompression: { ...value } });
			this.refreshHeldDisplayAnalysis();
			this.previewPlayback.refresh();
		}, { flush: 'sync' }));

		this.sessionDisposers.push(watch(this.effectLivePreviewFpsLimit, async value => {
			await this.updateEffectLivePreviewOptions({ fpsLimit: value });
		}, { flush: 'sync' }));

		this.sessionDisposers.push(watch(this.effectLivePreviewTimeFactor, async value => {
			await this.updateEffectLivePreviewOptions({ effectLivePreviewTimeFactor: value });
		}, { flush: 'sync' }));
		this.sessionDisposers.push(watch([this.projectContext.stateManager.state.timelineFps, this.timelinePreviewFpsFactor], async () => {
			await this.updateTimelinePreviewOptions({ previewFps: this.projectContext.stateManager.state.timelineFps.value * this.timelinePreviewFpsFactor.value });
			this.previewPlayback.updateTimelinePreviewFps();
		}, { flush: 'sync' }));

		this.sessionDisposers.push(watch([this.projectContext.stateManager.state.resolution, this.resolutionFactor], async () => {
			await this.updatePreviewOptions({
				resolution: { ...this.projectContext.stateManager.state.resolution.value },
				resolutionScale: this.resolutionFactor.value,
			});
			this.previewPlayback.refresh();
		}, { flush: 'sync' }));

		this.sessionDisposers.push(watch(() => this.getPreviewStaticOptions(), (options, previous) => {
			// 同値の再代入を除き、Timeline固有の設定も両プレビューを同じ世代として再生成する。
			if (!deepEqual(options, previous)) this.renderEngine.requestRestart();
		}, { flush: 'sync' }));

		// 編集状態の購読は生成時に揃え、起動待ちの間の変更と終了にも同じ寿命で対応する。
		// 発話編集・削除・Undo/Redoでは、旧音声と新字幕を混在させず再生を停止する。
		this.sessionDisposers.push(watch(() => JSON.stringify(this.projectContext.stateManager.state.timelineScenes.value.map(scene => ({
			id: scene.id,
			layers: flattenTimelineLayers(scene.layers).filter(layer => layer.layerType === 'voicevox').map(layer => ({
				id: layer.id,
				voicevox: layer.voicevox,
				utterances: layer.utterances,
				clips: layer.clips,
				isDisabled: layer.isDisabled,
			})),
		}))), () => { if (this.previewPlayback.isTimelinePlaying.value) this.previewPlayback.pauseTimeline(); }, { flush: 'sync' }));

		// 音声の内容・参照先・ループ長を比較し、映像パラメータの編集では先読みPCMを維持する。
		// 素材原本の変更は下の同期watchがプレビュー全体を再生成し、再開時に最新素材で音声も作り直す。
		this.sessionDisposers.push(watch(() => {
			const layers = this.renderValidation.errorMessage.value || this.activeSceneId.value == null ? [] : getSceneAudioClips(this.timelineEvaluationScenes.value, this.activeSceneId.value, { type: 'all' }, createSpeechResolver(this.previewSpeech.value));
			return {
				layers: deepClone(layers),
				duration: this.activeScene.value == null ? 0 : getSceneDuration(this.activeScene.value),
			};
		}, (next, previous) => {
			if (next.duration !== previous.duration || !deepEqual(next.layers, previous.layers)) {
				this.previewPlayback.refreshAudio();
			}
		}));

		const previewResources = computed<(string | number | boolean | Blob | null | undefined)[][]>(previous => {
			// Blobは不変なので同一性で、URL入力は値で比較する。履歴のメタデータ復元は同値の
			// オブジェクトも再代入するため、その通知や名前・サムネイルだけの変更では再生成しない。
			const next = [
				...state.assets.value.map(asset => [
					'asset', asset.id, asset.fileDataType, asset.width, asset.height, asset.hash,
					asset.isExternalReference, asset.sourceFilePath,
					...(asset.fileData instanceof Blob ? [asset.fileData] : [asset.fileData.url, asset.fileData.size, asset.fileData.error]),
				]),
			];
			return previous != null && next.length === previous.length && next.every((resource, index) =>
				resource.length === previous[index].length && resource.every((value, field) => value === previous[index][field])) ? previous : next;
		});
		this.sessionDisposers.push(watch(previewResources, async (_value, _previous, onCleanup) => {
			// 同じCommandが追加するノードの差分より先に止める。await後では旧素材で解像度を計算してしまう。
			const update = this.renderEngine.beginResourceUpdate();
			onCleanup(update.cancel);
			try {
				// 同期watchはCommandの途中にも呼ばれるため、最終状態になってから参照解決する。
				await Promise.resolve();
				if (!update.isCurrent()) return;
				await resolveExternalAssets(state.assets.value);
				if (!update.isCurrent()) return;
				// 準備中の編集差分は再送せず、再生成経路が素材・ノードの最新状態を取り込む。
				await update.complete();
			} catch (error) {
				if (!update.isCurrent()) return;
				update.cancel();
				this.renderEngine.fail(error);
			}
		}, { flush: 'sync' }));

		// UndoでEffect Live Preview対象が取り除かれたら、復旧や再初期化で存在しないNodes Effectを再生しない。
		this.sessionDisposers.push(this.projectContext.stateManager.onChange(changes => {
			this.previewPlayback.cancelTimelineBake();
			const livePreviewNodesEffectId = this.previewPlayback.livePreviewNodesEffectId.value;
			if (livePreviewNodesEffectId != null && changes.some(change => change.type === 'nodesEffectRegistration' && change.nodesEffectId === livePreviewNodesEffectId)
				&& this.projectContext.getNodesEffectById(livePreviewNodesEffectId) == null) this.previewPlayback.showTimeline();
		}));

		this.rendererProjectSynchronizer = new RendererProjectSynchronizer(this.projectContext.stateManager, {
			apply: changes => this.renderEngine.runRendererUpdate(() => Promise.all([
				this.effectLivePreviewManagerController.applyProjectChanges(changes),
				this.timelineRendererManagerController.applyProjectChanges(changes),
			]), { waitForInitialization: changes.some(change => change.type === 'customShaderEffectRegistration') }),
			onUpdated: () => this.previewPlayback.refresh(),
			onError: error => {
				if (this.renderEngine.canRender.value) this.renderEngine.fail(error);
			},
		});
		this.sessionDisposers.push(() => this.rendererProjectSynchronizer.dispose());

		this.sessionDisposers.push(watch(this.activeSceneId, async (sceneId, _previous, onCleanup) => {
			let cancelled = false;
			// 次のScene選択と購読終了のどちらでも、待機中の処理を同じ経路で失効させる。
			onCleanup(() => { cancelled = true; });
			// Scene追加コマンドの通知は同期watchの後に届く。差分を確定してから参照を切り替える。
			await this.rendererProjectSynchronizer.flush();
			if (cancelled) return;
			await this.updateTimelinePreviewOptions({ sceneId });
			if (cancelled) return;
			if (this.pendingSceneSeek != null) {
				const time = this.pendingSceneSeek;
				this.pendingSceneSeek = null;
				this.previewPlayback.seekTimeline(time, false);
			} else this.previewPlayback.refresh();
		}));

		this.projectSaveController = new ProjectSaveController(
			() => this.projectContext.snapshot(),
			{ fileName: options.fileName, fileHandle: options.fileHandle,
				sessionId: this.id, fileOperations: options.fileOperations, checkSaveDestination: options.checkSaveDestination },
			(component, props, events) => ui.popup(component, props, events, this),
		);
	}

	private getPreviewStaticOptions() {
		const state = this.projectContext.stateManager.state;
		const common = {
			previewDisplayMode: preferences.r.previewDisplayMode.value,
			enableStats: preferences.r.renderingStatsEnabled.value,
			enableWaveformAndHistogram: preferences.r.analysisMonitorsEnabled.value,
			enable32bitDataTextures: preferences.r.enable32bitDataTextures.value,
			effectRenderTiling: preferences.r.effectRenderTiling.value,
		};
		return {
			effectLivePreview: common,
			timeline: { ...common, timelineFps: state.timelineFps.value,
				// 保存する書き出しサンプル数とプレビュー品質は別の設定として扱う。
				timelineMotionBlur: { ...state.timelineMotionBlur.value, samples: this.timelinePreviewMotionBlurSamples.value },
				previewFramesAhead: preferences.r.timelinePreviewFramesAhead.value,
				frameCacheMaxBytes: Math.floor(preferences.r.timelineFrameCacheMaxGiB.value * 1024 ** 3),
				frameCachePrecision: preferences.r.timelineFrameCachePrecision.value },
		};
	}

	private getMediaPlayerPreviewOptions(): MediaPlayerPreviewOptions {
		return {
			highlightClipping: this.highlightClipping.value,
			previewWarningImageSource: this.previewWarningImageSource.value,
			previewGamutWarning: this.previewGamutWarning.value,
			previewExposure: this.previewExposure.value,
			previewSrgbProof: this.previewSrgbProof.value,
			previewGamutCompression: this.previewGamutCompression.value,
			previewBackground: preferences.s.animatedBgInPreview ? 'checker' : 'black',
			analysisTarget: this.analysisTarget.value,
			analysisImageSource: resolvePreviewAnalysisImageSource(this.analysisTarget.value, this.analysisImageSource.value),
			analysisValueScale: this.analysisValueScale.value,
			analysisValueRange: this.analysisValueRange.value,
			analysisPaused: this.highResolutionImageAnalysis.active.value && this.highResolutionImageAnalysis.source.value === this.mediaPlayer.renderer,
			analysisWaveformCanvasSizes: this.analysisWaveformCanvasSizes.value,
			analysisWaveformViewports: this.analysisWaveformViewports.value,
			analysisHistogramViewport: this.analysisHistogramViewport.value,
		};
	}

	public async toggleHighResolutionImageAnalysis() {
		const source = this.activePreviewRenderer.value;
		try {
			if (this.highResolutionImageAnalysis.active.value) await this.highResolutionImageAnalysis.disable();
			else await this.highResolutionImageAnalysis.enable(source, this.imageAnalysisSettings.value);
		} catch (error) {
			if (source !== this.mediaPlayer.renderer) this.renderEngine.fail(error);
		}
	}

	public setWaveformCanvasSize(direction: keyof PreviewWaveformCanvasSizes, size: PreviewWaveformCanvasSizes['horizontal']) {
		const previous = this.analysisWaveformCanvasSizes.value;
		if (previous?.[direction].width === size.width && previous[direction].height === size.height) return;
		this.analysisWaveformCanvasSizes.value = { horizontal: { width: 1, height: 1 }, vertical: { width: 1, height: 1 }, ...previous, [direction]: { ...size } };
		if (!this.highResolutionImageAnalysis.active.value) this.imageAnalysisDisplayUpdate.flush();
	}

	public setWaveformViewport(direction: keyof PreviewWaveformViewports, viewport: PreviewImageAnalysisViewport) {
		const previous = this.analysisWaveformViewports.value;
		const current = previous?.[direction] ?? FULL_PREVIEW_IMAGE_ANALYSIS_VIEWPORT;
		if (current.x === viewport.x && current.y === viewport.y && current.width === viewport.width && current.height === viewport.height) return;
		this.analysisWaveformViewports.value = { horizontal: { ...FULL_PREVIEW_IMAGE_ANALYSIS_VIEWPORT }, vertical: { ...FULL_PREVIEW_IMAGE_ANALYSIS_VIEWPORT }, ...previous, [direction]: { ...viewport } };
	}

	public setHistogramViewport(viewport: ImageValueRange) {
		const current = this.analysisHistogramViewport.value;
		if ((current?.minimum ?? 0) === viewport.minimum && (current?.maximum ?? 1) === viewport.maximum) return;
		this.analysisHistogramViewport.value = { ...viewport };
	}

	public flushImageAnalysisDisplay() {
		if (this.highResolutionImageAnalysis.active.value) this.highResolutionImageAnalysis.flush();
		else this.imageAnalysisDisplayUpdate.flush();
	}

	private refreshHeldDisplayAnalysis() {
		if (this.highResolutionImageAnalysis.active.value && this.imageAnalysisSettings.value.imageSource === 'previewAdjusted') {
			this.highResolutionImageAnalysis.update(this.imageAnalysisSettings.value);
		}
	}

	private updatePreviewOptions(options: Partial<Pick<TimelineRendererManagerDynamicOptions, 'resolution' | 'resolutionScale' | 'highlightClipping' | 'previewWarningImageSource' | 'previewGamutWarning' | 'previewExposure' | 'previewSrgbProof' | 'previewGamutCompression' | 'previewBackground' | 'analysisValueScale' | 'analysisTarget' | 'analysisImageSource' | 'analysisValueRange' | 'analysisPaused' | 'analysisWaveformCanvasSizes' | 'analysisWaveformViewports' | 'analysisHistogramViewport'>>) {
		this.renderEngine.notifyContentChange();
		return this.renderEngine.runRendererUpdate(() => Promise.all([
			this.effectLivePreviewManagerController.updateDynamicOptions(options),
			this.timelineRendererManagerController.updateDynamicOptions(options),
		]));
	}

	private updatePreviewDisplayActivity() {
		const mode = this.previewPlayback.state.value.mode;
		// 表示の切替は作品の変更ではない。非表示側の画像・キャッシュを残したまま、
		// 最終表示のアイドル更新だけを止め、両Workerの再生成も要求しない。
		return this.renderEngine.runRendererUpdate(() => {
			if (mode === this.synchronizedPreviewDisplayMode) return Promise.resolve();
			this.synchronizedPreviewDisplayMode = mode;
			// 初期値は生成時に渡す。同じ表示先への復帰では追加RPCを送らず、
			// 初期化中に切り替わった場合にもonReadyから最新の表示先へ同期する。
			return Promise.all([
				this.effectLivePreviewManagerController.updateDynamicOptions({ previewActive: mode === 'effectLivePreview' }),
				this.timelineRendererManagerController.updateDynamicOptions({ previewActive: mode === 'timeline' }),
			]);
		});
	}

	private updateTimelinePreviewOptions(options: Partial<Omit<TimelineRendererManagerDynamicOptions, 'functionCurves' | 'nodesEffects' | 'timelineScenes'>>) {
		this.renderEngine.notifyContentChange();
		return this.renderEngine.runRendererUpdate(() => this.timelineRendererManagerController.updateDynamicOptions(options));
	}

	private updateEffectLivePreviewOptions(options: Partial<EffectLivePreviewManagerDynamicOptions>) {
		this.renderEngine.notifyContentChange();
		return this.renderEngine.runRendererUpdate(() => this.effectLivePreviewManagerController.updateDynamicOptions(options));
	}

	private effectLivePreviewKey(source: EffectLivePreviewSource) {
		return source.type + ':' + source.id;
	}

	public getEffectLivePreviewResolutionSetting(source: EffectLivePreviewSource): EffectLivePreviewResolutionSetting {
		return this.effectLivePreviewResolutionSettings.get(this.effectLivePreviewKey(source)) ?? DEFAULT_EFFECT_LIVE_PREVIEW_RESOLUTION_SETTING;
	}

	public setEffectLivePreviewResolutionSetting(source: EffectLivePreviewSource, setting: EffectLivePreviewResolutionSetting) {
		if (deepEqual(this.getEffectLivePreviewResolutionSetting(source), setting)) return;
		const key = this.effectLivePreviewKey(source);
		if (setting.mode === DEFAULT_EFFECT_LIVE_PREVIEW_RESOLUTION_SETTING.mode) this.effectLivePreviewResolutionSettings.delete(key);
		else this.effectLivePreviewResolutionSettings.set(key, setting);
		const activeSource = this.previewPlayback.livePreviewEffectSource.value;
		if (activeSource == null || this.effectLivePreviewKey(activeSource) !== key) return;
		this.renderEngine.notifyContentChange();
		void this.renderEngine.runRendererUpdate(() => this.effectLivePreviewManagerController.updateEffectLivePreviewResolution(setting));
	}

	public getEffectLivePreviewMediaSelection(source: EffectLivePreviewSource): EffectLivePreviewMediaSelection {
		return this.effectLivePreviewMediaSelections.get(this.effectLivePreviewKey(source)) ?? DEFAULT_EFFECT_LIVE_PREVIEW_MEDIA_SELECTION;
	}

	public setEffectLivePreviewMediaSelection(source: EffectLivePreviewSource, selection: EffectLivePreviewMediaSelection) {
		this.effectLivePreviewMediaSelections.set(this.effectLivePreviewKey(source), selection);
	}

	public getNodesEffectPreviewParamValues(id: string): EffectLivePreviewParamValues {
		const storedValues = this.nodesEffectPreviewParamValues.get(id);
		if (storedValues != null) return storedValues;

		const definition = this.projectContext.stateManager.state.nodesEffects.value.find(nodesEffect => nodesEffect.id === id)?.definition;
		if (definition == null) return {};
		const primaryInputId = definition.primaryInputParameter;
		const primaryInputDefinition = primaryInputId == null ? null : definition.paramDefs[primaryInputId];
		const initialValues: EffectLivePreviewParamValues = primaryInputId != null && primaryInputDefinition != null
			&& canUseEffectLivePreviewInput(primaryInputDefinition, 'previewInputImage')
			? { [primaryInputId]: { inputSource: 'previewInputImage' } }
			: {};
		this.nodesEffectPreviewParamValues.set(id, initialValues);
		return initialValues;
	}

	public storeNodesEffectPreviewParamValues(id: string, values: EffectLivePreviewParamValues) {
		// リセットで上書きがなくなっても初期化済みとして扱い、対象を切り替えたときにプレビュー入力画像を再設定しない。
		this.nodesEffectPreviewParamValues.set(id, values);
	}

	public startNodesEffectLivePreview(id: string) {
		this.previewPlayback.startEffectLivePreview({ type: 'nodesEffectReference', id }, this.getNodesEffectPreviewParamValues(id));
	}

	public getCustomShaderEffectPreviewParamValues(customShaderEffectId: string): EffectLivePreviewParamValues {
		return this.customShaderEffectPreviewParamValues.get(customShaderEffectId) ?? {};
	}

	public startCustomShaderEffectLivePreview(customShaderEffectId: string) {
		this.previewPlayback.startEffectLivePreview({ type: 'customShaderEffectReference', id: customShaderEffectId }, this.getCustomShaderEffectPreviewParamValues(customShaderEffectId));
	}

	public updateCustomShaderEffectLivePreviewParamValues(customShaderEffectId: string, values: EffectLivePreviewParamValues) {
		this.customShaderEffectPreviewParamValues.set(customShaderEffectId, values);
		this.previewPlayback.updateEffectLivePreviewParamValues({ type: 'customShaderEffectReference', id: customShaderEffectId }, values);
	}

	/** 再生要求を止めてからGPUリソースを解放し、復帰完了後にだけ再生を戻す。 */
	public async suspendPreview(reason = 'operation') {
		if (this.disposed) return;
		this.renderEngine.suspend(reason);
		// 映像Workerを破棄しても、音声モニターとUIのCanvasは別の寿命で残る。
		// 両方の休止を反映してから、同じGPUを使う書き出しへ進む。
		await Promise.all([this.audioOutput.preview.setRenderingSuspended(true), nextTick()]);
	}

	public async resumePreview(reason = 'operation') {
		if (this.disposed) return;
		try {
			await this.renderEngine.resume(reason);
		} finally {
			// 再初期化の完了待ち中に別の休止が入った場合、その新しい要求を解除しない。
			if (!this.disposed) await this.audioOutput.preview.setRenderingSuspended(this.renderEngine.isSuspended.value);
		}
	}

	public async setActive(active: boolean): Promise<void> {
		if (this.disposed) return;
		if (active) await this.resumePreview('inactive');
		else await this.suspendPreview('inactive');
	}

	/** デスクトップ側への登録とプレビューの起動を一度だけ行う。再試行には新しいセッションを作る。 */
	public async start(): Promise<void> {
		if (this.disposed) return;
		// 最初のawaitより前に記録し、起動途中の重複呼び出しも拒否する。
		if (this.startupStarted) throw new Error('The project session has already started.');
		this.startupStarted = true;
		// マネージャーが非選択化してから起動する。新しいエンジンもenableまで無効なので、
		// 初期化用の休止を重ねず、選択時のsetActive(true)で初めて描画を開始する。

		const fileHandle = this.projectFileHandle.value;
		// セッションは新規生成するため、保存先のない作品には解除すべき旧登録がない。
		if (fileHandle?.kind === 'desktop-project-file') {
			await window.desktop?.setSessionProjectFile?.(this.id, fileHandle.id);
			if (this.disposed) return;
		}

		// 外部への音声生成は、購読の準備とは分けて保存先の登録後に開始する。
		this.sessionDisposers.push(watch(() => JSON.stringify(getVoicevoxRequests(this.projectContext.stateManager.state.timelineScenes.value)), () => {
			if (window.desktop) this.voicevoxGeneration.schedule();
			else this.voicevoxGeneration.synchronizeSpeech();
		}, { immediate: true, flush: 'sync' }));

		const state = this.projectContext.stateManager.state;
		if (state.nodesEffects.value[0] != null) this.startNodesEffectLivePreview(state.nodesEffects.value[0].id);

		await this.renderEngine.enable();
	}

	public async flushRendererProjectChanges(): Promise<void> {
		try {
			await this.rendererProjectSynchronizer.flush();
		} catch (error) {
			if (this.renderEngine.canRender.value) this.renderEngine.fail(error);
		}
	}

	public saveProject(saveAs = false): Promise<void> {
		return this.projectSaveController.saveProject(saveAs);
	}

	/**
	 * 受付と購読は同期的に止め、既に始まったファイル書き込みの後処理だけを待つ。
	 * 非表示・書き出し中の休止とは異なり、このセッションは再開しない。
	 */
	public dispose(): Promise<void> {
		if (this.disposal != null) return this.disposal;
		this.disposed = true;
		this.scripting.dispose();
		for (const stop of this.sessionDisposers.splice(0)) stop();
		window.removeEventListener?.('focus', this.onWindowFocus);
		this.renderEngine.dispose();
		this.mediaPlayer.dispose();
		this.previewParameterEditing.clear();
		this.previewPlayback.dispose();
		this.voicevoxGeneration.dispose();
		// 音声の終了に失敗しても保存の後処理を待つ。先に終了扱いにすると、
		// 最後のタブを閉じた直後のアプリ更新が書き込みを追い越してしまう。
		this.disposal = Promise.allSettled([this.audioOutput.dispose(), this.projectSaveController.dispose()]).then(async results => {
			await window.desktop?.closeProjectSession?.(this.id);
			const failure = results.find(result => result.status === 'rejected');
			if (failure != null) throw failure.reason;
		});
		ui.disposeProjectSessionPopups(this);
		this.projectContext.dispose();
		this.scenePlaybackTimes.clear();
		this.effectLivePreviewMediaSelections.clear();
		this.nodesEffectPreviewParamValues.clear();
		this.customShaderEffectPreviewParamValues.clear();
		this.parameterExpansionStates.clear();
		return this.disposal;
	}
}
