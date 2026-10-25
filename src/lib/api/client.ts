/**
 * Typed wrappers for every BTClock HTTP endpoint. Replaces the scattered
 * `fetch(\`${PUBLIC_BASE_URL}/api/...\`)` calls from Control/Status/Settings/
 * FirmwareUpdater/DisplaySettings/ExtraFeaturesSettings.
 *
 * 3.4.0 API realignment:
 *  - State-changing endpoints moved from GET to POST; read-only ones stay GET.
 *  - Settings writes moved from POST /api/json/settings to PATCH /api/settings.
 *  - `lightsSet` moved from PATCH to POST (firmware only registers POST now).
 *  - Firmware no longer returns plaintext passwords; callers must filter
 *    unset/empty password fields out of the PATCH body (see patchSettings).
 */

import { PUBLIC_BASE_URL } from '#lib/config.js';
import { parseSettings, parseStatus } from '#lib/api/schemas.js';
import type { Settings } from '#lib/types/settings.js';
import type { LedStatus, Status } from '#lib/types/status.js';

const url = (path: string) => `${PUBLIC_BASE_URL}${path}`;

const asJson = async <T>(res: Response): Promise<T> => {
	if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
	return (await res.json()) as T;
};

/**
 * Result envelope for state-changing endpoints. The firmware returns a JSON
 * body of `{"error":"<key>:<reason>"}` on validation failures (see
 * `components/settings/settings_api.cpp` in the firmware repo). The envelope
 * exposes that body alongside `ok` and `status` so callers can branch on
 * "device 4xx-rejected the body" vs. "network blip" without re-parsing.
 *
 * `body` is the parsed JSON body when `Content-Type: application/json` is
 * present, otherwise null. `text` carries the raw body in either case (handy
 * for the firmware's pre-3.4.0 plain-text errors and for log messages).
 */
export interface ApiResult<T = unknown> {
	ok: boolean;
	status: number;
	statusText: string;
	body: T | null;
	text: string;
}

const envelope = async <T = unknown>(res: Response): Promise<ApiResult<T>> => {
	const text = await res.text();
	let body: T | null = null;
	const ctype = res.headers.get('content-type') ?? '';
	if (ctype.includes('application/json') && text.length > 0) {
		try {
			body = JSON.parse(text) as T;
		} catch {
			// Server claimed JSON but sent garbage — leave body null, keep text.
		}
	}
	return { ok: res.ok, status: res.status, statusText: res.statusText, body, text };
};

/**
 * Parse the firmware's `<field>:<reason>` error string into structured parts.
 * The firmware uses a couple of shapes:
 *   - `<key>:<reason>`         e.g. `"fontName:unknown"`, `"timerSeconds:bad_type"`
 *   - `range:<key>`            inverted form for numeric out-of-range
 *   - `<scope>:<reason>`       e.g. `"screens:dup_id"`, `"dnd:range"`, `"currency:not_string"`
 *   - bare token               e.g. `"json"`, `"not_object"`, `"bad body"` (no field context)
 * Returns null when no field can be inferred.
 */
export const parseSettingsError = (
	raw: string | undefined | null
): { field: string | null; reason: string; raw: string } => {
	const text = (raw ?? '').trim();
	if (!text) return { field: null, reason: '', raw: text };
	const idx = text.indexOf(':');
	if (idx === -1) return { field: null, reason: text, raw: text };
	const left = text.slice(0, idx);
	const right = text.slice(idx + 1);
	if (left === 'range') return { field: right, reason: 'range', raw: text };
	// Pseudo-fields ("dnd", "screens", "currency") still get returned as `field`
	// because callers want to highlight their section, not just toast.
	return { field: left, reason: right, raw: text };
};

const post = (path: string, body?: unknown): Promise<Response> =>
	fetch(url(path), {
		method: 'POST',
		credentials: 'same-origin',
		headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body)
	});

const postEnv = async (path: string, body?: unknown): Promise<ApiResult> =>
	envelope(await post(path, body));

/* ----- settings ----- */

// Cold-start path runs Valibot validation: any future contract change that
// removes a required field (numScreens, timerSeconds, dataSource, screens,
// dnd) will fail here loudly rather than producing a half-rendered UI later.
// The SSE hot path deliberately skips this — frames arrive too frequently
// to make per-frame validation worth the cost.
export const getSettings = async (): Promise<Settings> => {
	const raw = await asJson<unknown>(
		await fetch(url('/api/settings'), { credentials: 'same-origin' })
	);
	return parseSettings(raw);
};

export interface SettingsErrorBody {
	error?: string;
	// On 200 the firmware sets this to true when the patch touched a
	// boot-only field (the new value is staged in NVS but the live system
	// still runs the old value until reboot). Absent / false on patches
	// that only touched runtime fields.
	rebootRequired?: boolean;
}

export const patchSettings = async (
	body: Partial<Settings>
): Promise<ApiResult<SettingsErrorBody>> =>
	envelope<SettingsErrorBody>(
		await fetch(url('/api/settings'), {
			method: 'PATCH',
			// `Accept: application/json` keeps the firmware's `{error,...}`
			// envelope reaching us as application/json even when an
			// intermediate proxy rewrites the response Content-Type — without
			// it the envelope falls into the text/plain branch and `body`
			// comes back null.
			headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
			credentials: 'same-origin',
			body: JSON.stringify(body)
		})
	);

/* ----- status ----- */

export const getStatus = async (): Promise<Status> => {
	const raw = await asJson<unknown>(
		await fetch(url('/api/status'), { credentials: 'same-origin' })
	);
	return parseStatus(raw) as Status;
};

/* ----- distributed display ----- */

// One entry from GET /api/dist/scan (mDNS browse of _btclock._tcp). All
// fields are best-effort — a peer that omits a TXT record just leaves the
// matching field undefined.
export interface DistScanPeer {
	host?: string;
	ip?: string;
	port?: number;
	instance?: string;
	board?: string;
	panels?: string;
	rev?: string;
}

// Browse the LAN for other BTClocks so the distributed-display peer list
// can be filled without typing hostnames. The firmware runs a ~2s mDNS
// PTR query, so this promise takes a moment to resolve.
export const scanDistPeers = async (): Promise<DistScanPeer[]> => {
	const raw = await asJson<{ peers?: DistScanPeer[] }>(
		await fetch(url('/api/dist/scan'), { credentials: 'same-origin' })
	);
	return raw.peers ?? [];
};

/* ----- show actions ----- */
// POST actions now send parameters in JSON body (vs query strings).

export const showText = (text: string): Promise<ApiResult> =>
	postEnv('/api/show/text', { t: text });

export const showScreen = (id: number): Promise<ApiResult> =>
	postEnv('/api/show/screen', { s: id });

export const showCurrency = (code: string): Promise<ApiResult> =>
	postEnv('/api/show/currency', { c: code });

/* ----- LEDs ----- */

export const lightsSet = async (leds: Pick<LedStatus, 'hex'>[]): Promise<ApiResult> =>
	envelope(
		await fetch(url('/api/lights/set'), {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			credentials: 'same-origin',
			body: JSON.stringify(leds)
		})
	);

export const lightsOff = (): Promise<ApiResult> => postEnv('/api/lights/off');

/* ----- frontlight ----- */

export const frontlightOn = (): Promise<ApiResult> => postEnv('/api/frontlight/on');
export const frontlightOff = (): Promise<ApiResult> => postEnv('/api/frontlight/off');
export const frontlightFlash = (): Promise<ApiResult> => postEnv('/api/frontlight/flash');
export const frontlightBrightness = (value: number): Promise<ApiResult> =>
	postEnv('/api/frontlight/brightness', { b: value });

/* ----- system ----- */

export const restartClock = (): Promise<ApiResult> => postEnv('/api/restart');
export const forceFullRefresh = (): Promise<ApiResult> => postEnv('/api/full_refresh');

/* ----- timer + DnD ----- */

export const pauseTimer = (): Promise<ApiResult> => postEnv('/api/action/pause');
export const timerRestart = (): Promise<ApiResult> => postEnv('/api/action/timer_restart');
export const dndEnable = (): Promise<ApiResult> => postEnv('/api/dnd/enable');
export const dndDisable = (): Promise<ApiResult> => postEnv('/api/dnd/disable');

/* ----- firmware ----- */

export interface FirmwareAutoUpdateResponse {
	msg: string;
}

export const firmwareAutoUpdate = async (): Promise<{
	ok: boolean;
	payload: FirmwareAutoUpdateResponse;
}> => {
	const res = await post('/api/firmware/auto_update');
	const payload = (await res.json()) as FirmwareAutoUpdateResponse;
	return { ok: res.ok, payload };
};

export type UploadProgressHandler = (progress: number) => void;

const xhrUpload = (endpoint: string, file: File, onProgress?: UploadProgressHandler) =>
	new Promise<void>((resolve, reject) => {
		const xhr = new XMLHttpRequest();
		xhr.open('POST', endpoint);
		// The /upload/{firmware,webui} handlers stream the raw request body
		// straight to flash — they do NOT parse multipart/form-data. A
		// FormData envelope (a) inflates Content-Length past the partition
		// size (storage images are sized to the exact partition, so the
		// multipart overhead trips the 413 size gate) and (b) would write the
		// `--boundary` preamble into flash, corrupting the image. Send the
		// file as a raw octet-stream so Content-Length == the image size and
		// the bytes land verbatim.
		xhr.setRequestHeader('Content-Type', 'application/octet-stream');
		xhr.upload.onprogress = (e: ProgressEvent) => {
			if (e.lengthComputable && onProgress) {
				onProgress(Math.round((e.loaded * 100) / e.total));
			}
		};
		xhr.onload = () => {
			if (xhr.status === 200 && xhr.responseText !== 'FAIL') resolve();
			else reject(new Error(`Upload failed: ${xhr.status} ${xhr.responseText}`));
		};
		xhr.onerror = () => reject(new Error('Upload network error'));
		xhr.send(file);
	});

export const uploadFirmware = (file: File, onProgress?: UploadProgressHandler) =>
	xhrUpload(url('/upload/firmware'), file, onProgress);

export const uploadWebUi = (file: File, onProgress?: UploadProgressHandler) =>
	xhrUpload(url('/upload/webui'), file, onProgress);

export const eventsUrl = (): string => url('/events');

export const previewWsUrl = (): string => {
	const path = url('/api/preview/ws');
	if (path.startsWith('https://')) return `wss://${path.slice('https://'.length)}`;
	if (path.startsWith('http://')) return `ws://${path.slice('http://'.length)}`;
	if (typeof window !== 'undefined') {
		const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
		return `${proto}//${window.location.host}${path}`;
	}
	return path;
};
