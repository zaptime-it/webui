/**
 * Regression tests for the SSE "lost connection" overlay.
 *
 * An earlier revision derived the overlay state from `isUpdating`, which is
 * only briefly true when a `status` frame arrives, so the overlay would
 * flicker on even while the EventSource was happily streaming. The store now
 * exposes a dedicated `connected` flag that tracks the EventSource lifecycle
 * directly. These tests lock that behaviour in place by intercepting the
 * SSE handler wiring.
 */
import { describe, test, expect, beforeEach, vi } from 'vitest';

type Handlers = {
	onOpen?: () => void;
	onStatus: (data: unknown) => void;
	onDisconnect?: () => void;
};
let capturedHandlers: Handlers | null = null;

vi.mock('#lib/api/sse.js', () => ({
	connectStatusStream: (h: Handlers) => {
		capturedHandlers = h;
		return () => {
			capturedHandlers = null;
		};
	}
}));

vi.mock('#lib/api/client.js', () => ({
	getStatus: vi.fn()
}));

const loadStore = async () => {
	const { statusStore } = await import('./status.svelte');
	return statusStore;
};

describe('statusStore.connected', () => {
	beforeEach(() => {
		capturedHandlers = null;
		vi.resetModules();
	});

	test('starts disconnected', async () => {
		const store = await loadStore();
		expect(store.connected).toBe(false);
	});

	test('flips to connected on SSE open', async () => {
		const store = await loadStore();
		store.connect();
		capturedHandlers?.onOpen?.();
		expect(store.connected).toBe(true);
	});

	test('stays connected while status frames arrive', async () => {
		const store = await loadStore();
		store.connect();
		capturedHandlers?.onOpen?.();
		capturedHandlers?.onStatus({ espFreeHeap: 1, espHeapSize: 2, isUpdating: false });
		expect(store.connected).toBe(true);
		expect(store.isUpdating).toBe(false);
	});

	test('flips to disconnected when the stream drops', async () => {
		const store = await loadStore();
		store.connect();
		capturedHandlers?.onOpen?.();
		expect(store.connected).toBe(true);
		capturedHandlers?.onDisconnect?.();
		expect(store.connected).toBe(false);
	});

	test('explicit disconnect clears the flag', async () => {
		const store = await loadStore();
		store.connect();
		capturedHandlers?.onOpen?.();
		store.disconnect();
		expect(store.connected).toBe(false);
	});

	/**
	 * Regression: clicking "Restart" (or any other momentary disconnect)
	 * used to leave the "Lost connection" overlay stuck on forever. The
	 * flow was: onDisconnect stamps `isFake: true` on the current status
	 * frame → onOpen flips `connected` back to `true` → but nothing ever
	 * clears `isFake`, and the Status overlay gates on
	 * `connected && !isFake`. Lock in that reopening the stream drops
	 * the stale `isFake` marker, both on the `open` event and on the
	 * first subsequent `status` frame.
	 */
	test('reopening the stream clears the stale isFake marker (fixed on onOpen)', async () => {
		const store = await loadStore();
		store.connect();
		capturedHandlers?.onOpen?.();
		capturedHandlers?.onStatus({ espFreeHeap: 1, espHeapSize: 2, isUpdating: false });
		capturedHandlers?.onDisconnect?.();
		expect(store.data?.isFake).toBe(true);
		capturedHandlers?.onOpen?.();
		expect(store.connected).toBe(true);
		expect(store.data?.isFake).toBe(false);
	});

	test('a fresh status frame after disconnect clears isFake even if onOpen is skipped', async () => {
		const store = await loadStore();
		store.connect();
		capturedHandlers?.onOpen?.();
		capturedHandlers?.onStatus({ espFreeHeap: 1, espHeapSize: 2, isUpdating: false });
		capturedHandlers?.onDisconnect?.();
		expect(store.data?.isFake).toBe(true);
		capturedHandlers?.onStatus({ espFreeHeap: 3, espHeapSize: 4, isUpdating: true });
		expect(store.connected).toBe(true);
		expect(store.data?.isFake).toBe(false);
		expect(store.data?.espFreeHeap).toBe(3);
	});

	test('an incoming frame that explicitly declares isFake is still respected', async () => {
		const store = await loadStore();
		store.connect();
		capturedHandlers?.onOpen?.();
		capturedHandlers?.onStatus({ espFreeHeap: 1, espHeapSize: 2, isFake: true });
		expect(store.data?.isFake).toBe(true);
	});
});

describe('statusStore optimistic overrides', () => {
	beforeEach(() => {
		capturedHandlers = null;
		vi.resetModules();
	});

	test('applyOptimistic shadows the server-reported timerRunning', async () => {
		const store = await loadStore();
		store.connect();
		capturedHandlers?.onOpen?.();
		capturedHandlers?.onStatus({ timerRunning: false });
		expect(store.timerRunning).toBe(false);
		store.applyOptimistic({ timerRunning: true });
		expect(store.timerRunning).toBe(true);
	});

	test('next SSE frame clears optimistic overlay', async () => {
		const store = await loadStore();
		store.connect();
		capturedHandlers?.onOpen?.();
		capturedHandlers?.onStatus({ timerRunning: false });
		store.applyOptimistic({ timerRunning: true });
		// Server eventually catches up — the frame may or may not match
		// the override. Either way, the overlay should drop and the UI
		// should render server truth from now on.
		capturedHandlers?.onStatus({ timerRunning: false });
		expect(store.timerRunning).toBe(false);
	});

	test('clearOptimistic snaps back to server truth (failed API path)', async () => {
		const store = await loadStore();
		store.connect();
		capturedHandlers?.onOpen?.();
		capturedHandlers?.onStatus({ timerRunning: false, dnd: { active: false, enabled: false } });
		store.applyOptimistic({ timerRunning: true, dndActive: true, dndEnabled: true });
		expect(store.timerRunning).toBe(true);
		expect(store.dndActive).toBe(true);
		store.clearOptimistic();
		expect(store.timerRunning).toBe(false);
		expect(store.dndActive).toBe(false);
		expect(store.dndEnabled).toBe(false);
	});

	test('partial overrides leave the other field reading from server', async () => {
		const store = await loadStore();
		store.connect();
		capturedHandlers?.onOpen?.();
		capturedHandlers?.onStatus({ timerRunning: true, dnd: { active: false, enabled: false } });
		store.applyOptimistic({ dndEnabled: true });
		expect(store.dndEnabled).toBe(true);
		// timerRunning should still report the server value, not undefined.
		expect(store.timerRunning).toBe(true);
	});
});

describe('statusStore.otaInProgress', () => {
	beforeEach(() => {
		capturedHandlers = null;
		vi.resetModules();
	});

	test('flips on beginOtaUpload(), clears on endOtaUpload()', async () => {
		const store = await loadStore();
		expect(store.otaInProgress).toBe(false);
		store.beginOtaUpload();
		expect(store.otaInProgress).toBe(true);
		store.endOtaUpload();
		expect(store.otaInProgress).toBe(false);
	});

	test('SSE reconnect (markConnected via onOpen) clears the flag', async () => {
		const store = await loadStore();
		store.connect();
		store.beginOtaUpload();
		expect(store.otaInProgress).toBe(true);
		capturedHandlers?.onOpen?.();
		expect(store.otaInProgress).toBe(false);
	});

	test('firmware-reported isOTAUpdating also surfaces as otaInProgress', async () => {
		const store = await loadStore();
		store.connect();
		capturedHandlers?.onOpen?.();
		// onOpen just cleared the flag; a status frame with isOTAUpdating=true
		// should still report otaInProgress through the data path.
		capturedHandlers?.onStatus({ isOTAUpdating: true });
		expect(store.otaInProgress).toBe(true);
	});
});

describe('statusStore.rssiPercent', () => {
	beforeEach(() => {
		capturedHandlers = null;
		vi.resetModules();
	});

	const feed = (store: { connect: () => void }, rssi: number) => {
		store.connect();
		capturedHandlers?.onOpen?.();
		capturedHandlers?.onStatus({ rssi });
	};

	test('-50 dBm and stronger maps to 100 %', async () => {
		const store = await loadStore();
		feed(store, -50);
		expect(store.rssiPercent).toBe(100);
		feed(store, -30);
		expect(store.rssiPercent).toBe(100);
	});

	test('-100 dBm and weaker maps to 0 %', async () => {
		const store = await loadStore();
		feed(store, -100);
		expect(store.rssiPercent).toBe(0);
		feed(store, -120);
		expect(store.rssiPercent).toBe(0);
	});

	test('mid-range linearly between floor and ceiling', async () => {
		const store = await loadStore();
		feed(store, -75);
		expect(store.rssiPercent).toBe(50);
		feed(store, -65);
		expect(store.rssiPercent).toBe(70);
	});

	test('missing data falls back to 0 %', async () => {
		const store = await loadStore();
		expect(store.rssiPercent).toBe(0);
	});
});
