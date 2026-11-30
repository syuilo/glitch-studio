<template>
<div :class="$style.root">
	<GsSelect
		data-test-effect-preview-resolution-mode
		:modelValue="mode"
		:items="modes"
		@update:modelValue="selectMode"
	>
		<template #label>{{ i18n.ts._EffectPreview.Resolution }}</template>
		<template v-if="captionResolution != null" #caption>{{ captionResolution.width }} × {{ captionResolution.height }} px</template>
	</GsSelect>
	<template v-if="mode === 'custom'">
		<div :class="$style.dimensions">
			<GsInput
				v-model="width"
				data-test-effect-preview-resolution-width
				type="number"
				:min="1"
				:step="1"
				@enter="apply"
			>
				<template #label>{{ i18n.ts.Width }}</template>
				<template #suffix>px</template>
			</GsInput>
			<GsInput
				v-model="height"
				data-test-effect-preview-resolution-height
				type="number"
				:min="1"
				:step="1"
				@enter="apply"
			>
				<template #label>{{ i18n.ts.Height }}</template>
				<template #suffix>px</template>
			</GsInput>
		</div>
		<div v-if="!isValid" :class="$style.error">{{ i18n.ts._Project.InvalidResolution }}</div>
		<GsButton
			data-test-effect-preview-resolution-apply
			inline
			:disabled="!canApply"
			@click="apply"
		>{{ i18n.ts.Apply }}</GsButton>
	</template>
</div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { scaleResolution } from '@gs/shared/resolution.ts';
import type { EffectLivePreviewResolutionSetting } from '@gs/glitch-studio_shared/effect-live-preview-resolution.ts';
import GsButton from './common/GsButton.vue';
import GsInput from './common/GsInput.vue';
import GsSelect from './common/GsSelect.vue';
import { i18n } from '@/i18n.ts';
import { useProjectSession } from '@/project-session.ts';
import type { EffectLivePreviewSource } from '@/types/effect-live-preview.ts';

const props = defineProps<{ effectSource: EffectLivePreviewSource }>();
const emit = defineEmits<{ activate: [] }>();
const session = useProjectSession();
const projectPreviewResolution = computed(() => scaleResolution(session.projectContext.stateManager.state.resolution.value, session.resolutionFactor.value));
const resolutionSetting = computed(() => session.getEffectLivePreviewResolutionSetting(props.effectSource));
const isActive = computed(() => {
	const source = session.previewPlayback.livePreviewEffectSource.value;
	return source?.type === props.effectSource.type && source.id === props.effectSource.id;
});
const modes = computed(() => [
	{ value: 'project' as const, label: i18n.ts._EffectPreview.FollowProjectResolution },
	{ value: 'auto' as const, label: i18n.ts.Auto },
	{ value: 'custom' as const, label: i18n.ts._EffectPreview.CustomResolution },
]);
const mode = ref(resolutionSetting.value.mode);
const captionResolution = computed(() => {
	if (mode.value === 'project') return projectPreviewResolution.value;
	if (mode.value === 'auto' && isActive.value) return session.activeEffectLivePreviewResolutionOverride.value ?? projectPreviewResolution.value;
	return null;
});
const customResolution = computed(() => resolutionSetting.value.mode === 'custom' ? resolutionSetting.value.resolution : null);
const width = ref(0);
const height = ref(0);
const isValid = computed(() => [width.value, height.value].every(value => Number.isSafeInteger(value) && value > 0));
const canApply = computed(() => isValid.value && (customResolution.value?.width !== width.value || customResolution.value?.height !== height.value));

watch([() => props.effectSource.type, () => props.effectSource.id, resolutionSetting], ([, , setting]) => {
	mode.value = setting.mode;
	const dimensions = setting.mode === 'custom' ? setting.resolution : projectPreviewResolution.value;
	width.value = dimensions.width;
	height.value = dimensions.height;
}, { immediate: true });

function selectMode(nextMode: EffectLivePreviewResolutionSetting['mode']) {
	if (nextMode === mode.value) return;
	if (nextMode === 'custom') {
		const dimensions = captionResolution.value ?? projectPreviewResolution.value;
		width.value = dimensions.width;
		height.value = dimensions.height;
	} else if (resolutionSetting.value.mode !== nextMode) {
		applyResolutionSetting({ mode: nextMode });
	}
	mode.value = nextMode;
}

function apply() {
	if (!canApply.value) return;
	applyResolutionSetting({ mode: 'custom', resolution: { width: width.value, height: height.value } });
}

function applyResolutionSetting(setting: EffectLivePreviewResolutionSetting) {
	session.setEffectLivePreviewResolutionSetting(props.effectSource, setting);
	if (!isActive.value) emit('activate');
}
</script>

<style module lang="scss">
.root {
	display: grid;
	gap: 6px;
	padding: 0 10px;
}

.dimensions {
	display: grid;
	grid-template-columns: repeat(2, minmax(0, 1fr));
	gap: 6px;
}

.error {
	color: var(--THEME-error);
}
</style>
