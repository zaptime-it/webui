<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { settingsStore } from '#lib/stores/settings.svelte.js';
	import { restartClock, forceFullRefresh, showText } from '#lib/api/client.js';
	import LedColorPickers from './LedColorPickers.svelte';
	import FrontlightControls from './FrontlightControls.svelte';
	import SystemInfo from './SystemInfo.svelte';
	import FirmwareUpdater from '#lib/features/firmware/FirmwareUpdater.svelte';

	const data = $derived(settingsStore.data);

	let customText = $state('');

	const send = () => {
		if (!customText) return;
		showText(customText).catch(() => {});
	};

	const restart = () => {
		restartClock().catch(() => {});
	};

	const fullRefresh = () => {
		forceFullRefresh().catch(() => {});
	};
</script>

<div class="card bg-base-100 shadow @container" id="control-card">
	<div class="card-body space-y-4">
		<h2 class="card-title">{m['section.control.title']()}</h2>

		<section class="control-row" data-accent="primary">
			<div class="space-y-2">
				<div class="grid grid-cols-1 @sm:grid-cols-3 items-center gap-2">
					<label class="label @sm:col-span-1" for="customText">
						{m['section.control.text']()}
					</label>
					<input
						id="customText"
						type="text"
						class="input input-bordered input-sm w-full @sm:col-span-2 uppercase"
						bind:value={customText}
						oninput={(e) =>
							(customText = (
								e.currentTarget as HTMLInputElement
							).value.toUpperCase())}
						maxlength={data?.numScreens}
					/>
				</div>
				<div class="flex justify-end">
					<button type="button" class="btn btn-sm btn-primary" onclick={send}>
						{m['section.control.showText']()}
					</button>
				</div>
			</div>
		</section>

		{#if !data?.disableLeds}
			<section class="control-row" data-accent="secondary">
				<LedColorPickers />
			</section>
		{/if}

		{#if data?.hasFrontlight && !data?.flDisable}
			<section class="control-row" data-accent="warning">
				<FrontlightControls />
			</section>
		{/if}

		<section class="control-row" data-accent="info">
			<div class="space-y-3">
				<SystemInfo />
				<div class="flex justify-end gap-2">
					<button
						type="button"
						class="btn btn-sm btn-error"
						id="restartBtn"
						onclick={restart}
					>
						{m['button.restart']()}
					</button>
					<button
						type="button"
						class="btn btn-sm btn-warning"
						id="forceFullRefresh"
						onclick={fullRefresh}
					>
						{m['button.forceFullRefresh']()}
					</button>
				</div>
			</div>
		</section>

		{#if data?.otaEnabled}
			<section class="control-row" data-accent="accent">
				<div class="space-y-3">
					<h3 class="text-lg font-semibold">{m['section.control.firmwareUpdate']()}</h3>
					<FirmwareUpdater />
				</div>
			</section>
		{/if}
	</div>
</div>

<style>
	/* Each sub-section gets a thin leading bar in a distinct DaisyUI semantic
	   color so rows are visually separated without heavy horizontal rules.
	   Color is picked via `data-accent` so the HTML stays declarative.
	   Uses logical properties (inline-start / *-start-* radii) so the bar
	   and rounding flip to the right edge under RTL locales (e.g. Arabic). */
	.control-row {
		position: relative;
		padding-inline-start: 0.75rem;
		border-inline-start: 3px solid
			color-mix(in oklab, var(--control-row-color, var(--color-primary)) 45%, transparent);
		border-start-start-radius: 0;
		border-start-end-radius: 0.25rem;
		border-end-end-radius: 0.25rem;
		border-end-start-radius: 0;
	}
	.control-row + .control-row {
		margin-top: 1rem;
	}
	.control-row[data-accent='primary'] {
		--control-row-color: var(--color-primary);
	}
	.control-row[data-accent='secondary'] {
		--control-row-color: var(--color-secondary);
	}
	.control-row[data-accent='accent'] {
		--control-row-color: var(--color-accent);
	}
	.control-row[data-accent='info'] {
		--control-row-color: var(--color-info);
	}
	.control-row[data-accent='warning'] {
		--control-row-color: var(--color-warning);
	}
</style>
