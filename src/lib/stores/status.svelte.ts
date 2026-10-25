/**
 * Rune-based status store. Owns the SSE connection lifecycle and exposes
 * derived fields (free-memory percent, wifi bar colour) so the UI doesn't
 * reimplement them in each component.
 */

import { browser } from '$app/env';
import { getStatus } from '#lib/api/client.js';
import { connectStatusStream } from '#lib/api/sse.js';
import type { Status, StatusState } from '#lib/types/status.js';

// RSSI → percent linear mapping. -100 dBm reads as 0 % (link near death),
// -50 dBm reads as 100 % (excellent). Anything stronger than -50 dBm
// clamps at 100 %, anything weaker than -100 dBm clamps at 0 %.
const RSSI_FLOOR_DBM = -100;
const RSSI_CEILING_DBM = -50;
const rssiToPercent = (rssi: number): number => {
	const span = RSSI_CEILING_DBM - RSSI_FLOOR_DBM; // 50 dBm
	const pct = ((rssi - RSSI_FLOOR_DBM) / span) * 100;
	return Math.min(Math.max(pct, 0), 100);
};

// Optimistic overlay for control actions. The user clicks Pause / DND, we
// flip the local view immediately, fire the API call, and reconcile when
// the next SSE frame arrives. If the API call fails we snap back. Without
// this, slow WiFi makes every click feel broken because the button doesn't
// react until the firmware re-broadcasts.
type OptimisticOverrides = {
	timerRunning?: boolean;
	dndActive?: boolean;
	dndEnabled?: boolean;
};

const state = $state<{
	value: StatusState;
	isUpdating: boolean;
	connected: boolean;
	// True from the moment UploadForm streams a binary until the device
	// either re-broadcasts a status frame (firmware's auto-clear) or the
	// caller invokes `endOtaUpload()`. Used by the disconnect overlay so
	// the user sees "Updating firmware…" instead of "Trying to reconnect".
	otaInProgress: boolean;
	optimistic: OptimisticOverrides;
}>({
	value: { status: 'loading' },
	isUpdating: false,
	connected: false,
	otaInProgress: false,
	optimistic: {}
});

const mergeStatus = (incoming: Partial<Status>) => {
	if (state.value.status === 'ready') {
		const merged = { ...state.value.data, ...incoming } as Status;
		// A server-pushed status frame is by definition live, so drop any
		// stale `isFake` flag left by a previous `markDisconnected()` unless
		// the incoming frame opts in explicitly. Without this, a reconnect
		// would never clear the "Lost connection" overlay because the
		// firmware doesn't echo `isFake: false` back on every frame.
		if (!('isFake' in incoming)) merged.isFake = false;
		state.value = { status: 'ready', data: merged };
	} else {
		state.value = { status: 'ready', data: incoming as Status };
	}
	// A fresh frame is the authoritative truth — drop any optimistic
	// overlay that's still hanging around. Either the firmware reflects
	// our request (overlay matched, removing it is a no-op) or it doesn't
	// (overlay snaps back to server truth, also correct).
	state.optimistic = {};
};

const markConnected = () => {
	state.connected = true;
	// SSE re-opened — assume the OTA window has closed. The firmware is
	// the authoritative source via `status.isOTAUpdating`, but a clean
	// reconnect is also a reliable post-OTA signal because the device
	// only stops accepting new HTTP after the upload finalises.
	state.otaInProgress = false;
	// Clear the stale `isFake` marker from the previous disconnect so the
	// overlay disappears as soon as the stream reopens, even before the
	// first `status` frame arrives.
	if (state.value.status === 'ready' && state.value.data.isFake) {
		state.value = {
			status: 'ready',
			data: { ...state.value.data, isFake: false }
		};
	}
};

const markDisconnected = () => {
	if (state.value.status !== 'ready') return;
	state.value = {
		status: 'ready',
		data: { ...state.value.data, isFake: true }
	};
};

let disposer: (() => void) | null = null;

export const statusStore = {
	get state(): StatusState {
		return state.value;
	},
	get data(): Status | null {
		return state.value.status === 'ready' ? state.value.data : null;
	},
	get isUpdating(): boolean {
		return state.isUpdating;
	},
	get connected(): boolean {
		return state.connected;
	},
	/**
	 * timerRunning, taking optimistic overrides into account. UI components
	 * should read this instead of `data.timerRunning` so a clicked button
	 * flips immediately while the SSE frame is in flight.
	 */
	get timerRunning(): boolean | undefined {
		return state.optimistic.timerRunning ?? this.data?.timerRunning;
	},
	get dndActive(): boolean | undefined {
		return state.optimistic.dndActive ?? this.data?.dnd?.active;
	},
	get dndEnabled(): boolean | undefined {
		return state.optimistic.dndEnabled ?? this.data?.dnd?.enabled;
	},
	/**
	 * Apply an optimistic override before firing an API call. Pass the
	 * subset of fields you intend to change. Cleared automatically by the
	 * next SSE frame; pass `null` for a field to clear it manually (the
	 * snap-back path on API failure).
	 */
	applyOptimistic(patch: OptimisticOverrides): void {
		state.optimistic = { ...state.optimistic, ...patch };
	},
	clearOptimistic(): void {
		state.optimistic = {};
	},
	/**
	 * True while either the firmware reports `isOTAUpdating` or the local
	 * UploadForm has a transfer in flight. The Status overlay swaps its
	 * "Trying to reconnect…" copy for "Updating firmware…" when this is
	 * true, so users don't think the device crashed mid-update.
	 */
	get otaInProgress(): boolean {
		return state.otaInProgress || (this.data?.isOTAUpdating ?? false);
	},
	get memoryFreePercent(): number {
		const d = this.data;
		if (!d || !d.espHeapSize) return 0;
		return Math.floor((d.espFreeHeap / d.espHeapSize) * 100);
	},
	get rssiPercent(): number {
		return rssiToPercent(this.data?.rssi ?? RSSI_FLOOR_DBM);
	},
	get wifiStrengthColor(): string {
		const p = this.rssiPercent;
		if (p >= 70) return 'success';
		if (p >= 40) return 'warning';
		return 'error';
	},
	async load(): Promise<void> {
		try {
			const data = await getStatus();
			state.value = { status: 'ready', data };
		} catch (err) {
			state.value = { status: 'error', error: (err as Error).message };
		}
	},
	connect() {
		if (!browser || disposer) return;
		disposer = connectStatusStream({
			onOpen: () => {
				markConnected();
			},
			onStatus: (raw) => {
				const s = raw as Partial<Status> & { isUpdating?: boolean };
				state.isUpdating = Boolean(s.isUpdating);
				markConnected();
				mergeStatus(s);
			},
			onDisconnect: () => {
				state.connected = false;
				markDisconnected();
			}
		});
	},
	disconnect() {
		disposer?.();
		disposer = null;
		state.connected = false;
	},
	/**
	 * UploadForm calls `beginOtaUpload()` immediately before sending the
	 * binary and `endOtaUpload()` on failure (success path is implicit —
	 * the device reboots and `markConnected()` clears the flag). Using a
	 * locally-set flag means the overlay updates the moment the upload
	 * begins, before the firmware has any chance to reply.
	 */
	beginOtaUpload() {
		state.otaInProgress = true;
	},
	endOtaUpload() {
		state.otaInProgress = false;
	}
};
