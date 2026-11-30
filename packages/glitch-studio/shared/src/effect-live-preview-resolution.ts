import type { Resolution } from '@gs/shared/resolution.ts';

export type EffectLivePreviewResolutionSetting =
	| { mode: 'project' | 'auto' }
	| { mode: 'custom'; resolution: Resolution };

export const DEFAULT_EFFECT_LIVE_PREVIEW_RESOLUTION_SETTING = { mode: 'auto' } as const satisfies EffectLivePreviewResolutionSetting;

/** プレビュー倍率を適用せずに使う寸法。nullの場合はプロジェクトの解像度とプレビュー倍率を使う。 */
export function resolveEffectLivePreviewResolutionOverride(setting: EffectLivePreviewResolutionSetting, inputResolution: Resolution | null): Resolution | null {
	if (setting.mode === 'auto') return inputResolution;
	return setting.mode === 'custom' ? setting.resolution : null;
}
