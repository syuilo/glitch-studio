export const EFFECT_LIVE_PREVIEW_SAMPLE_IMAGES = {
	crow: { fileName: 'crow.webp', labelKey: 'SampleImageCrow' },
	grid: { fileName: 'grid.png', labelKey: 'SampleImageGrid' },
} as const;

export type EffectLivePreviewSampleImageId = keyof typeof EFFECT_LIVE_PREVIEW_SAMPLE_IMAGES;

export const DEFAULT_EFFECT_LIVE_PREVIEW_SAMPLE_IMAGE_ID = 'crow' satisfies EffectLivePreviewSampleImageId;
