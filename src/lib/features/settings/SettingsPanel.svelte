<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { browser } from '$app/env';
	import { parseSettingsError, restartClock } from '#lib/api/client.js';
	import { settingsStore } from '#lib/stores/settings.svelte.js';
	import { toast } from '#lib/stores/toast.svelte.js';
	import { validateSettings, type FieldValidationError } from '#lib/util/validation.js';
	import { screenRotationValidation } from '#lib/stores/screenRotationValidation.svelte.js';
	import ScreenSpecificSettings from './sections/ScreenSpecificSettings.svelte';
	import ScreenRotationSection from './sections/ScreenRotationSection.svelte';
	import CurrencyRotationSection from './sections/CurrencyRotationSection.svelte';
	import DisplaySettings from './sections/DisplaySettings.svelte';
	import DataSourceSettings from './sections/DataSourceSettings.svelte';
	import ExtraFeaturesSettings from './sections/ExtraFeaturesSettings.svelte';
	import SystemSettings from './sections/SystemSettings.svelte';
	import ProxySettings from './sections/ProxySettings.svelte';
	import DistributedDisplaySettings from './sections/DistributedDisplaySettings.svelte';
	import { DataSourceType } from '#lib/types/settings.js';

	// Map firmware top-level error scopes / pseudo-fields onto the
	// CollapseCard the user needs to expand to see the offending input.
	// Real key names (e.g. `fontName`, `timerSeconds`) live in section
	// content and resolve via the field's id, not via this map.
	const sectionForField: Record<
		string,
		| 'screen'
		| 'screenRotation'
		| 'currencyRotation'
		| 'display'
		| 'dataSource'
		| 'extra'
		| 'system'
		| 'proxy'
		| 'distributed'
	> = {
		screens: 'screenRotation',
		currency: 'currencyRotation',
		actCurrencies: 'currencyRotation',
		dnd: 'extra',
		bitaxe: 'extra',
		miningPool: 'extra',
		nostr: 'extra',
		nwc: 'extra',
		fontName: 'display',
		digitFontPx: 'display',
		labelFitPct: 'display',
		invertedColor: 'display',
		flMaxBrightness: 'display',
		dataSource: 'dataSource',
		hostnamePrefix: 'system',
		mdnsEnabled: 'system',
		httpAuthUser: 'system',
		httpAuthPass: 'system',
		otaPass: 'system',
		otaEnabled: 'system',
		proxyEnabled: 'proxy',
		proxyType: 'proxy',
		proxyHost: 'proxy',
		proxyPort: 'proxy',
		proxyUser: 'proxy',
		proxyPass: 'proxy',
		proxyBypass: 'proxy',
		distMode: 'distributed',
		distPeers: 'distributed',
		distSelfIdx: 'distributed'
	};

	// Brand-form display labels, ordered to match the firmware's
	// AvailablePoolNames() (main/io/mining_pool_selector.cpp) so the
	// dropdown order is API-stable. A missing entry would fall back to
	// the raw NVS id — pre-2026-05 four pools rendered that way.
	const miningPoolMap = new Map<string, string>([
		['ocean', 'Ocean'],
		['noderunners', 'Noderunners'],
		['satoshi_radio', 'Satoshi Radio'],
		['braiins', 'Braiins Pool'],
		['public_pool', 'Public Pool'],
		['local_public_pool', 'Public Pool (local)'],
		['blitzpool', 'Blitzpool'],
		['ckpool', 'CKPool'],
		['eu_ckpool', 'EU CKPool'],
		['nerdminers_org', 'NerdMiner.org'],
		['nerdminer_io', 'NerdMiner.io'],
		['foundry_usa', 'Foundry USA'],
		['viabtc', 'ViaBTC'],
		['btcpowlab', 'BTC PoW Lab']
	]);

	type SectionKey =
		| 'screen'
		| 'screenRotation'
		| 'currencyRotation'
		| 'display'
		| 'dataSource'
		| 'extra'
		| 'system'
		| 'proxy'
		| 'distributed';
	const SECTIONS_OPEN_KEY = 'settings.sectionsOpen';
	const sectionDefaults: Record<SectionKey, boolean> = {
		screen: true,
		screenRotation: false,
		currencyRotation: false,
		display: false,
		dataSource: false,
		extra: false,
		system: false,
		proxy: false,
		distributed: false
	};

	const loadSectionsOpen = (): Record<SectionKey, boolean> => {
		if (!browser) return { ...sectionDefaults };
		try {
			const raw = localStorage.getItem(SECTIONS_OPEN_KEY);
			if (!raw) return { ...sectionDefaults };
			const parsed = JSON.parse(raw) as Partial<Record<SectionKey, boolean>>;
			const merged = { ...sectionDefaults };
			for (const k of Object.keys(sectionDefaults) as SectionKey[]) {
				if (typeof parsed[k] === 'boolean') merged[k] = parsed[k] as boolean;
			}
			return merged;
		} catch {
			return { ...sectionDefaults };
		}
	};

	const sectionsOpen = $state(loadSectionsOpen());

	$effect(() => {
		if (!browser) return;
		try {
			localStorage.setItem(SECTIONS_OPEN_KEY, JSON.stringify(sectionsOpen));
		} catch {
			// quota / disabled storage — non-fatal, just lose persistence
		}
	});

	const showAll = () => {
		for (const k of Object.keys(sectionsOpen) as SectionKey[]) sectionsOpen[k] = true;
	};
	const hideAll = () => {
		for (const k of Object.keys(sectionsOpen) as SectionKey[]) sectionsOpen[k] = false;
	};

	const handleReset = async (e: Event) => {
		e.preventDefault();
		await settingsStore.load();
	};

	const validationErrors = $derived.by(() => {
		const out = validateSettings(settingsStore.data, {
			invalidNostrPubkey: m['section.settings.invalidNostrPubkey'](),
			invalidNostrRelay: m['section.settings.invalidNostrRelay'](),
			nostrRelayRequired: m['section.settings.nostrRelayRequired']()
		});

		if (screenRotationValidation.debtSelectionRequired) {
			out.push({
				id: 'debt-screen-list',
				section: 'screenRotation',
				message: m['section.settings.debtScreenRequired'](),
				field: 'screens'
			});
		}

		return out;
	});

	const showCurrencyRotation = $derived.by(() => {
		const d = settingsStore.data;
		return Boolean(
			d?.actCurrencies &&
			(d.dataSource === DataSourceType.BTCLOCK_SOURCE ||
				d.dataSource === DataSourceType.CUSTOM_SOURCE ||
				d.dataSource === DataSourceType.THIRD_PARTY_SOURCE ||
				d.dataSource === DataSourceType.NOSTR_SOURCE)
		);
	});

	const focusError = (err: FieldValidationError) => (e: MouseEvent) => {
		e.preventDefault();
		// Pop the section that owns the field open before scrolling — anchors
		// inside a closed CollapseCard scroll to the (now empty) collapsed
		// header, not the input.
		if (err.section in sectionsOpen) sectionsOpen[err.section as SectionKey] = true;
		queueMicrotask(() => {
			const el = document.getElementById(err.id);
			if (!el) return;
			el.scrollIntoView({ behavior: 'smooth', block: 'center' });
			(el as HTMLInputElement).focus?.();
		});
	};

	// Ctrl+S / Cmd+S triggers a save when the form is dirty. The browser's
	// default for Cmd+S is "save page as…" — we always preventDefault while
	// the settings card is mounted so the browser dialog never pops up over
	// the dashboard, even on a clean form.
	const handleKeydown = (e: KeyboardEvent) => {
		const isSaveCombo = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's';
		if (!isSaveCombo) return;
		e.preventDefault();
		if (!settingsStore.isDirty || validationErrors.length > 0) return;
		void handleSubmit(e);
	};

	const handleRebootNow = async () => {
		try {
			const res = await restartClock();
			if (res.ok) {
				toast.success(m['section.settings.rebootingClock']());
				settingsStore.clearPendingReboot();
			} else {
				toast.error(`${res.status}: ${res.statusText}`);
			}
		} catch {
			toast.error(m['section.settings.errorSavingSettings']());
		}
	};

	const handleSubmit = async (e: Event) => {
		e.preventDefault();
		const current = settingsStore.data;
		if (!current) return;
		const {
			gitRev: _gitRev,
			ip: _ip,
			lastBuildTime: _lbt,
			// Read-only flags sent by the device as the "password is stored" indicator.
			// Never PATCH them back — they are computed, not user-editable.
			httpAuthPassSet: _haps,
			otaPassSet: _ops,
			proxyPassSet: _pps,
			// NWC pairing URI is PATCH-only; the firmware emits
			// `nwcUriSet` + `nwcUriMasked` on GET instead. Both are
			// derived from the stored URI, never user-editable, so
			// strip them from the PATCH body alongside the other *Set
			// companions.
			nwcUriSet: _nwcUriSet,
			nwcUriMasked: _nwcUriMasked,
			...rest
		} = current;
		void _gitRev;
		void _ip;
		void _lbt;
		void _haps;
		void _ops;
		void _pps;
		void _nwcUriSet;
		void _nwcUriMasked;

		// 3.4.0 password handling: the GET response carries *Set booleans,
		// not plaintext. Only patch httpAuthPass / otaPass / proxyPass if
		// the user typed a new value. Sending an empty string would clear
		// whatever the device currently has stored, which is almost never
		// what anyone submitting the full form actually wants.
		const patch: Partial<typeof rest> = { ...rest };
		if (!patch.httpAuthPass) delete patch.httpAuthPass;
		if (!patch.otaPass) delete patch.otaPass;
		if (!patch.proxyPass) delete patch.proxyPass;

		// Screen rotation order travels in the `order` field per entry.
		// Stamp the current array index so the firmware can treat the save
		// as a reorder PATCH (it requires the full set, every entry with
		// an `order`) rather than a visibility-only PATCH.
		if (patch.screens) {
			patch.screens = patch.screens.map((s, i) => ({ ...s, order: i }));
		}

		try {
			const res = await settingsStore.save(patch);
			if (res.ok) {
				toast.success(m['section.settings.settingsSaved']());
				return;
			}
			// Firmware shape: { error: "<field>:<reason>" } or "range:<field>".
			// Surface the field name + reason and pop open the section that
			// owns it, so the user lands on the offending input.
			const parsed = parseSettingsError(res.body?.error ?? res.text);
			if (parsed.field) {
				const section = sectionForField[parsed.field];
				if (section) sectionsOpen[section] = true;
				// Also try to scroll to the input if its id matches the field name.
				queueMicrotask(() => {
					const fid = parsed.field as string;
					const scrollId = fid === 'priceSymMode' ? 'price-marker-radiogroup' : fid;
					const el = document.getElementById(scrollId);
					if (el?.scrollIntoView)
						el.scrollIntoView({ behavior: 'smooth', block: 'center' });
				});
				toast.error(`${parsed.field}: ${parsed.reason || res.statusText}`);
			} else {
				toast.error(parsed.reason || `${res.status}: ${res.statusText}`);
			}
		} catch {
			toast.error(m['section.settings.errorSavingSettings']());
		}
	};
</script>

<svelte:window onkeydown={handleKeydown} />

<div class="card bg-base-100 shadow @container" id="settings-card">
	<div class="card-body space-y-4">
		<div class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
			<h2 class="card-title">
				{m['section.settings.title']()}
				{#if settingsStore.isDirty}
					<span
						class="badge badge-warning badge-sm ms-2 align-middle whitespace-nowrap"
						data-testid="settings-dirty-badge"
						role="status"
					>
						{m['section.settings.unsavedChanges']()}
					</span>
				{/if}
			</h2>
			<small class="space-x-1">
				<button type="button" id="showAllBtn" class="link link-primary" onclick={showAll}>
					{m['section.settings.showAll']()}
				</button>
				|
				<button type="button" id="hideAllBtn" class="link link-primary" onclick={hideAll}>
					{m['section.settings.hideAll']()}
				</button>
			</small>
		</div>

		{#if !settingsStore.isReady}
			<div class="flex items-center gap-2">
				<span class="loading loading-spinner" aria-hidden="true"></span>
				<strong role="status">Loading…</strong>
			</div>
		{:else}
			{#if validationErrors.length > 0}
				<div
					role="alert"
					class="alert alert-error alert-sm flex flex-col items-start gap-2"
					data-testid="validation-summary"
				>
					<strong>{m['section.settings.validationSummary']()}</strong>
					<ul class="list-disc ps-5 text-sm">
						{#each validationErrors as err (err.id)}
							<li>
								<a
									href="#{err.id}"
									class="link link-hover"
									onclick={focusError(err)}
									data-testid="validation-link-{err.id}"
								>
									{err.field}: {err.message}
								</a>
							</li>
						{/each}
					</ul>
				</div>
			{/if}
			{#if settingsStore.hasPendingReboot}
				<div
					role="alert"
					class="alert alert-warning alert-sm flex flex-col items-start gap-2 sm:flex-row sm:items-center"
					data-testid="pending-reboot-banner"
				>
					<span class="grow">{m['section.settings.pendingRebootWarning']()}</span>
					<div class="flex gap-2">
						<button
							type="button"
							class="btn btn-xs btn-primary"
							onclick={handleRebootNow}
						>
							{m['section.settings.rebootNow']()}
						</button>
						<button
							type="button"
							class="btn btn-xs btn-ghost"
							onclick={() => settingsStore.clearPendingReboot()}
						>
							{m['button.dismiss']()}
						</button>
					</div>
				</div>
			{/if}
			{#if settingsStore.hasRemoteDrift}
				<div
					role="alert"
					class="alert alert-warning alert-sm flex flex-col items-start gap-2 sm:flex-row sm:items-center"
					data-testid="remote-drift-banner"
				>
					<span class="grow">{m['section.settings.remoteDriftWarning']()}</span>
					<div class="flex gap-2">
						<button
							type="button"
							class="btn btn-xs btn-primary"
							onclick={async () => {
								await settingsStore.load();
							}}
						>
							{m['button.reload']()}
						</button>
						<button
							type="button"
							class="btn btn-xs btn-ghost"
							onclick={() => settingsStore.dismissRemoteDrift()}
						>
							{m['button.dismiss']()}
						</button>
					</div>
				</div>
			{/if}
			<form onsubmit={handleSubmit} class="space-y-4">
				<div class="space-y-4 settings-sections">
					<ScreenSpecificSettings bind:isOpen={sectionsOpen.screen} />
					<ScreenRotationSection bind:isOpen={sectionsOpen.screenRotation} />
					{#if showCurrencyRotation}
						<CurrencyRotationSection bind:isOpen={sectionsOpen.currencyRotation} />
					{/if}
					<DisplaySettings bind:isOpen={sectionsOpen.display} />
					<DataSourceSettings bind:isOpen={sectionsOpen.dataSource} />
					<ExtraFeaturesSettings bind:isOpen={sectionsOpen.extra} {miningPoolMap} />
					<SystemSettings bind:isOpen={sectionsOpen.system} />
					<ProxySettings bind:isOpen={sectionsOpen.proxy} />
					<DistributedDisplaySettings bind:isOpen={sectionsOpen.distributed} />
				</div>

				<!-- Sticky action bar so Save / Reset stay reachable when any
				     section is expanded. `position: sticky` keeps the bar
				     pinned to the bottom of the settings card's scroll
				     viewport; the inner translucent background + shadow
				     lifts it above the form rows it overlaps. -->
				<div
					class="sticky bottom-0 z-10 -mx-6 mt-4 px-6 py-3 bg-base-100/90 backdrop-blur border-t border-base-200"
					data-testid="settings-action-bar"
				>
					<div class="flex items-center gap-2">
						<button
							type="submit"
							class="btn btn-sm btn-primary"
							disabled={!settingsStore.isDirty || validationErrors.length > 0}
						>
							{m['button.save']()}
						</button>
						<button
							type="button"
							class="btn btn-sm"
							onclick={handleReset}
							disabled={!settingsStore.isDirty}
						>
							{m['button.reset']()}
						</button>
					</div>
				</div>
			</form>
		{/if}
	</div>
</div>
