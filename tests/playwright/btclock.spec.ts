import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { initMock, settingsJson, statusJson } from '../shared';

test.beforeEach(initMock);

/** Wait until the client has hydrated AND the initial /api/settings fetch
 *  has completed so any form fields gated on `settingsStore.isReady` are
 *  mounted. Without this, interactions (clicks/fills) can hit the SSR
 *  HTML before Svelte has wired up event handlers and/or before the
 *  CollapseCards have content to show.
 *
 *  We avoid `waitForLoadState('networkidle')` here — Playwright mocks replace
 *  `/events` with a synthetic `EventSource`, but waiting on UI that proves
 *  settings + status are hydrated is more reliable than network heuristics.
 *  Wait for the first interactive widget
 *  rendered by SettingsPanel (the "Show all" collapse-controller) plus
 *  a screen button (rendered via Status → ScreenButtons, proving the
 *  `/api/settings` fetch has succeeded) instead. */
const waitForReady = async (page: Page) => {
	// Generous timeouts throughout: hydration + the initial /api/settings and
	// /api/status fetches can lag on a loaded CI runner, and the default 5 s
	// expect timeout was tight enough to flake on the Block Height button.
	await expect(page.getByRole('button', { name: 'Show all' })).toBeVisible({ timeout: 15_000 });
	// Block Height is always present in the mocked settings fixture.
	await expect(page.getByRole('button', { name: 'Block Height' })).toBeVisible({
		timeout: 15_000
	});
	// The SettingsPanel renders its form (and therefore the Save button)
	// once `settingsStore.isReady === true`. The reactive graph in
	// SettingsPanel has sometimes been observed to lag behind Status by
	// ~1-2 seconds after the mocked settings response resolves.
	await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible({
		timeout: 15_000
	});
};

test('index page has expected columns control, status, settings', async ({ page }) => {
	await page.goto('/');
	await expect(page.getByRole('heading', { name: 'Control' })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Status' })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
	await expect(page.getByTestId('fw-too-old-banner')).toHaveCount(0);
});

test('firmware-too-old banner renders when gitRev is below MIN_FIRMWARE', async ({ page }) => {
	const original = settingsJson.gitRev;
	// Any 4.0.0-rc.* is older than the 4.0.0 floor (semver prerelease).
	settingsJson.gitRev = '4.0.0-rc.12';
	try {
		await page.goto('/');
		await expect(page.getByTestId('fw-too-old-banner')).toBeVisible();
	} finally {
		settingsJson.gitRev = original;
	}
});

/** Regression test: a partial settings fixture (missing e.g. `flMaxBrightness`,
 *  `nostrRelay`, `wpTimeout`, etc.) must not crash any SettingsPanel section
 *  with `https://svelte.dev/e/props_invalid_value`. Previously, the Field
 *  primitives used `$bindable(0)` / `$bindable('')` fallbacks which Svelte 5
 *  rejects when the parent binds an `undefined` value — surfacing only in the
 *  production build, not in dev. Guard that here by asserting:
 *    1. No `pageerror` fires during initial render + "Show all".
 *    2. All five settings section headings render (Screens, Currencies,
 *       Displays and LEDs, Data source, Extra features, System), which
 *       requires every Field/NumberField/SelectField/SwitchField to mount. */
test('settings panel renders with a partial settings fixture (no runtime binding errors)', async ({
	page
}) => {
	const runtimeErrors: string[] = [];
	page.on('pageerror', (err) => runtimeErrors.push(err.message));

	await page.goto('/');
	await waitForReady(page);
	await page.getByRole('button', { name: 'Show all' }).click();

	for (const section of [
		'Screen specific',
		'Displays and LEDs',
		'Data source',
		'Extra features',
		'System'
	]) {
		await expect(page.getByRole('button', { name: section, exact: true })).toBeVisible();
	}

	expect(
		runtimeErrors,
		`Unexpected runtime errors during SettingsPanel render:\n${runtimeErrors.join('\n')}`
	).toEqual([]);
});

/** Regression test: the timezone `<select>` used to hydrate from a runtime
 *  `fetch('/zones.json')` in `onMount`, which silently did nothing when the
 *  asset wasn't served (e.g. on the LittleFS deploy target) and left the
 *  dropdown empty. The list is now imported synchronously from
 *  `$lib/timezones.json` and baked into the JS bundle, so the `<select>` must
 *  always contain the full IANA list (>= 400 entries). */
test('timezone selector is populated with the full IANA list', async ({ page }) => {
	await page.goto('/');
	await waitForReady(page);
	await page.getByRole('button', { name: 'System', exact: true }).click();

	const tz = page.locator('#timezone');
	await expect(tz).toBeVisible();
	expect(await tz.locator('option').count()).toBeGreaterThanOrEqual(400);
	// Spot-check a handful of well-known zones must be present.
	for (const zone of ['Europe/Amsterdam', 'America/New_York', 'Asia/Tokyo', 'Pacific/Auckland']) {
		await expect(tz.locator(`option[value="${zone}"]`)).toHaveCount(1);
	}
});

/** Regression: the pool-wide hashrate switch is gated on a hardcoded list of
 *  pool ids, which once said 'satoshiradio' instead of the firmware id
 *  'satoshi_radio' — Satoshi Radio users never saw the switch. Drive the real
 *  dropdown for every pool the firmware honours `poolGlobalStats` for, plus a
 *  few that must not show it. */
test('pool-wide hashrate switch follows the selected pool', async ({ page }) => {
	const original = settingsJson.miningPoolStats;
	settingsJson.miningPoolStats = true;
	try {
		await page.goto('/');
		await waitForReady(page);
		await page.getByRole('button', { name: 'Extra features', exact: true }).click();

		const pool = page.locator('#miningPoolName');
		const toggle = page.locator('#poolGlobalStats');
		for (const id of ['noderunners', 'satoshi_radio', 'public_pool', 'blitzpool']) {
			await pool.selectOption(id);
			await expect(toggle, `switch shown for ${id}`).toBeVisible();
		}
		for (const id of ['ocean', 'braiins', 'ckpool']) {
			await pool.selectOption(id);
			await expect(toggle, `switch hidden for ${id}`).toHaveCount(0);
		}
	} finally {
		settingsJson.miningPoolStats = original;
	}
});

test('index page has working language selector', async ({ page }) => {
	// v2 replaced the Bootstrap-style `#nav-language-dropdown` with a
	// state-driven `LanguageMenu` (`src/lib/ui/LanguageMenu.svelte`).
	// Trigger: a button with `aria-haspopup="listbox"`.
	// Options: buttons with `role="option"` inside a `role="listbox"`.
	//
	// Note that v2 renders each option via `Intl.DisplayNames` **in the
	// current locale**, so the initial option text is in English
	// ("Dutch", "Spanish"). After switching to Dutch the same option for
	// Spanish becomes "Spaans", hence the locale-specific names below.
	await page.goto('/');
	await waitForReady(page);

	const trigger = page.locator('[aria-haspopup="listbox"]');
	await expect(trigger).toBeVisible();

	await trigger.click();
	await expect(page.getByRole('listbox')).toBeVisible();
	await page.getByRole('option', { name: /Dutch/i }).click();
	await expect(page.getByRole('heading', { name: 'Instellingen' })).toBeVisible();

	await trigger.click();
	await expect(page.getByRole('listbox')).toBeVisible();
	// From a Dutch UI, "Spanish" is displayed as "Spaans".
	await page.getByRole('option', { name: /Spaans/i }).click();
	await expect(page.getByRole('heading', { name: 'Configuración' })).toBeVisible();
});

test('api page auto-loads the OpenAPI docs', async ({ page }) => {
	// Serve Swagger UI from node_modules, not jsdelivr: fetching the 1.5 MB
	// bundle live under a 5 s expect timeout failed twice on a slow CI
	// runner. The page loads it with SRI, so the devDependency must be the
	// exact version in the CDN URL.
	const pageSource = readFileSync('src/routes/api/+page.svelte', 'utf8');
	const cdnVersion = pageSource.match(/swagger-ui-dist@([\d.]+)\//)?.[1];
	const localVersion = (
		JSON.parse(readFileSync('node_modules/swagger-ui-dist/package.json', 'utf8')) as {
			version: string;
		}
	).version;
	expect(localVersion, 'pin the swagger-ui-dist devDependency to the CDN version').toBe(
		cdnVersion
	);
	await page.route(`https://cdn.jsdelivr.net/npm/swagger-ui-dist@${cdnVersion}/*`, (route) =>
		route.fulfill({
			path: `node_modules/swagger-ui-dist/${new URL(route.request().url()).pathname.split('/').pop()}`,
			// The tags are crossorigin="anonymous"; SRI needs a CORS response.
			headers: { 'Access-Control-Allow-Origin': '*' }
		})
	);
	await page.goto('/api');
	await expect(page.locator('#swagger-ui-container .information-container')).toBeVisible();
	await expect(page.getByText('BTClock API')).toBeVisible();
});

test('time values can not be zero or negative', async ({ page }) => {
	await page.goto('/');
	await waitForReady(page);
	// v2's SettingsPanel has a single "Show all" button that expands
	// every CollapseCard so the number fields below become interactive.
	await page.getByRole('button', { name: 'Show all' }).click();

	// Assert against the standardized `ValidityState.rangeUnderflow` flag rather
	// than `validationMessage`: the human-readable message is browser-specific
	// ("Value must be greater than…" in Chromium vs "Please select a value that
	// is no less than 1." in Firefox), but `rangeUnderflow` is the spec'd signal
	// for "value below the `min` attribute" and is identical across browsers.
	for (const field of ['#timePerScreen', '#fullRefreshMin', '#minSecPriceUpd']) {
		await expect(page.locator(field)).toBeVisible();
		for (const val of ['42', '210']) {
			await page.fill(field, val);
			const resultValue = await page.$eval(field, (input: HTMLInputElement) => input.value);
			expect(resultValue).toBe(val);
			await page.getByRole('button', { name: 'Save', exact: true }).click();
			const rangeUnderflow = await page.$eval(
				field,
				(input: HTMLInputElement) => input.validity.rangeUnderflow
			);
			expect(rangeUnderflow).toBe(false);
		}

		for (const val of ['-10', '0']) {
			await page.fill(field, val);
			const resultValue = await page.$eval(field, (input: HTMLInputElement) => input.value);
			expect(resultValue).toBe(val);
			await page.getByRole('button', { name: 'Save', exact: true }).click();
			const rangeUnderflow = await page.$eval(
				field,
				(input: HTMLInputElement) => input.validity.rangeUnderflow
			);
			expect(rangeUnderflow).toBe(true);
		}
	}
});

test('npub values will be converted to hex pubkeys', async ({ page }) => {
	await page.goto('/');
	await waitForReady(page);
	await page.getByRole('button', { name: 'Show all' }).click();

	// Default fixture seeds one demo chip. Remove it first so the npub
	// we're about to type doesn't get rejected as a duplicate (the demo
	// chip's hex matches the npub's decoded hex, that's the whole point
	// of testing npub→hex conversion against a known answer).
	const removeFirstChip = page.locator('#nostrZapPubkeys-0 button[aria-label="Remove pubkey"]');
	if (await removeFirstChip.isVisible()) {
		await removeFirstChip.click();
	}

	const input = page.locator('#nostrZapPubkeys-input');
	const addBtn = page.locator('[data-testid="nostrZapPubkeys-add"]');
	await expect(input).toBeVisible();

	const npub = 'npub1k5f85zx0xdskyayqpfpc0zq6n7vwqjuuxugkayk72fgynp34cs3qfcvqg2';
	const hex = 'b5127a08cf33616274800a4387881a9f98e04b9c37116e92de5250498635c422';

	await input.fill(npub);
	await addBtn.click();

	// Chip's full pubkey lives in the inner `<span title>` so the chip
	// can show a truncated form without losing the canonical value.
	const chipTitle = await page.locator('#nostrZapPubkeys-0 span').first().getAttribute('title');
	expect(chipTitle).toBe(hex);

	// Visible (truncated) chip text: first 8 chars + ellipsis + last 4.
	await expect(page.locator('#nostrZapPubkeys-0 span').first()).toContainText(
		`${hex.slice(0, 8)}…${hex.slice(-4)}`
	);
});

test('empty nostr relay list is rejected when zap notify is enabled', async ({ page }) => {
	await page.goto('/');
	await waitForReady(page);
	await page.getByRole('button', { name: 'Show all' }).click();

	// Default fixture seeds one chip in the canonical (Extra Features)
	// chip list. Remove it to drive the chip list empty, then assert the
	// form-level validation summary surfaces nostrRelays as required —
	// the chip list has no native `required` to lean on, so the Save
	// path's pre-flight catches the empty list instead.
	const removeBtn = page.locator('#nostrRelays-0 button[aria-label="Remove relay"]');
	await expect(removeBtn).toBeVisible();
	await removeBtn.click();

	await expect(page.getByTestId('validation-summary')).toBeVisible();
	await expect(page.getByTestId('validation-link-nostrRelays-input')).toContainText(
		'At least one Nostr relay is required'
	);
});

test('screens should be able to change', async ({ page }) => {
	await page.goto('/');
	await expect(page.getByRole('button', { name: 'Sats per Dollar' })).toBeVisible();
	// 3.4.0 moved from `GET /api/show/screen/{id}` path params to POST.
	// The current API sends the selected screen id in the JSON body.
	const responsePromise = page.waitForRequest(
		(req) => req.url().includes('/api/show/screen') && req.method() === 'POST'
	);

	await page.getByRole('button', { name: 'Sats per Dollar' }).click();
	const response = await responsePromise;
	expect(response.url()).toContain('api/show/screen');
	expect(response.postDataJSON()).toEqual({ s: 10 });
});

test('parse all types of EPD content correctly', async ({ page }) => {
	statusJson.data[2] = '123';

	await page.route('**/events', (route) => {
		const newStatus = statusJson;
		newStatus.data = ['BLOCK/HEIGHT', '8', '123', '0', '8', '1', '5'];

		route.fulfill({
			status: 200,
			contentType: 'text/event-stream',
			json: `${JSON.stringify(newStatus)}\n\n`
		});
	});

	await page.goto('/');

	await expect(page.getByRole('heading', { name: 'Status' })).toBeVisible();
	await page.waitForSelector('#timerStatusText:has-text("running")');
	await page.waitForSelector('.preview-stage canvas');

	expect(statusJson.data[0]).toContain('/');
	await expect(page.locator('.preview-stage canvas')).toBeVisible();
	expect(statusJson.data[1]).toHaveLength(1);
	expect(statusJson.data[2]).toHaveLength(3);
});

test('GET /api/settings includes availableFonts rows with id and hasBtcSymbol', async ({
	page
}) => {
	const resPromise = page.waitForResponse(
		(res) => res.url().includes('/api/settings') && res.request().method() === 'GET'
	);
	await page.goto('/');
	const res = await resPromise;
	expect(res.ok()).toBe(true);
	const body = (await res.json()) as {
		availableFonts?: Array<{ id?: unknown; hasBtcSymbol?: unknown }>;
	};
	expect(Array.isArray(body.availableFonts)).toBe(true);
	expect(body.availableFonts!.length).toBeGreaterThan(0);
	for (const row of body.availableFonts!) {
		expect(row).toEqual(
			expect.objectContaining({
				id: expect.any(String),
				hasBtcSymbol: expect.any(Boolean)
			})
		);
	}
});

test('₿ price marker radio is disabled when active font has hasBtcSymbol false', async ({
	page
}) => {
	await page.goto('/');
	await waitForReady(page);

	const rg = page.getByTestId('price-marker-radiogroup');
	await expect(rg).toBeVisible();
	const btcRadio = rg.locator('input[name="priceMarker"]').nth(2);
	await expect(btcRadio).toBeDisabled();
});

test('₿ price marker enables after selecting a font with hasBtcSymbol true', async ({ page }) => {
	await page.goto('/');
	await waitForReady(page);
	await page.getByRole('button', { name: 'Show all' }).click();

	await page.locator('#fontName').selectOption('oswald');

	const rg = page.getByTestId('price-marker-radiogroup');
	const btcRadio = rg.locator('input[name="priceMarker"]').nth(2);
	await expect(btcRadio).toBeEnabled();
	await rg
		.locator('label')
		.filter({ has: page.locator('.btc-marker') })
		.click();
	await expect(btcRadio).toBeChecked();
});

test('persisted ₿ price marker is coerced off when the active font lacks hasBtcSymbol', async ({
	page
}) => {
	const prevMode = settingsJson.priceSymMode;
	const prevFont = settingsJson.fontName;
	settingsJson.priceSymMode = 2;
	settingsJson.fontName = 'antonio';
	try {
		await page.goto('/');
		await waitForReady(page);

		const rg = page.getByTestId('price-marker-radiogroup');
		const noneRadio = rg.locator('input[name="priceMarker"]').nth(0);
		const btcRadio = rg.locator('input[name="priceMarker"]').nth(2);
		await expect(noneRadio).toBeChecked();
		await expect(btcRadio).toBeDisabled();
	} finally {
		settingsJson.priceSymMode = prevMode;
		settingsJson.fontName = prevFont;
	}
});

test('schema-mismatch banner renders when /api/settings violates the Valibot shape', async ({
	page
}) => {
	// Re-route /api/settings to a payload missing required fields (no `dnd`,
	// no `screens`) — Valibot's parseSettings rejects this and the settings
	// store sets hasSchemaMismatch. The banner steers the user to re-flash
	// instead of leaving the UI stuck on an indefinite "Loading…".
	await page.route('*/**/api/settings', async (route) => {
		if (route.request().method() === 'PATCH') {
			await route.fulfill({ status: 200, headers: { 'Content-Type': 'application/json' } });
			return;
		}
		await route.fulfill({ json: { numScreens: 7 } });
	});

	await page.goto('/');
	const banner = page.getByTestId('schema-mismatch-banner');
	await expect(banner).toBeVisible();
	await expect(banner.getByRole('link', { name: 'Open web flasher' })).toHaveAttribute(
		'href',
		'https://web-flasher-v4.btclock.dev/'
	);
});

test('should work with more than 7 screens', async ({ page }) => {
	statusJson.data[2] = '1';
	statusJson.numScreens = 9;
	settingsJson.numScreens = 9;
	statusJson.data.splice(1, 0, ' ', ' ');

	await page.goto('/');

	await expect(page.getByRole('heading', { name: 'Status' })).toBeVisible();
	await page.waitForSelector('#timerStatusText:has-text("running")');
	await expect(page.locator('.preview-stage canvas')).toBeVisible();

	await expect(page.locator('#customText')).toHaveAttribute(
		'maxlength',
		statusJson.numScreens.toString()
	);
});

/** Route /api/settings so GET returns the fixture and PATCH returns a
 *  scripted firmware response. Mirrors the real firmware: a validation
 *  failure is `400 {"error":"<field>:<reason>"}` (application/json) and a
 *  boot-only change is `200 {"rebootRequired":true}`. */
const routeSettingsPatch = async (page: Page, patchResponse: { status: number; body?: object }) => {
	await page.route('*/**/api/settings', async (route) => {
		if (route.request().method() === 'PATCH') {
			await route.fulfill({
				status: patchResponse.status,
				contentType: 'application/json',
				body: JSON.stringify(patchResponse.body ?? {})
			});
			return;
		}
		await route.fulfill({ json: settingsJson });
	});
};

/** Dirty one always-valid number field so the Save button (disabled while
 *  pristine) becomes clickable. Requires "Show all" to have expanded the
 *  cards first. */
const makeFormDirty = async (page: Page) => {
	await page.getByRole('button', { name: 'Show all' }).click();
	await page.fill('#fullRefreshMin', '45');
};

test('PATCH 400 surfaces the firmware <field>:<reason> error to the user', async ({ page }) => {
	// The whole reason parseSettingsError + the JSON error envelope exist:
	// the firmware rejected the body and the UI must name the offending field
	// rather than swallow it. Existing e2e only ever sees a 200 PATCH.
	await routeSettingsPatch(page, { status: 400, body: { error: 'fontName:unknown' } });

	await page.goto('/');
	await waitForReady(page);
	await makeFormDirty(page);
	await page.getByRole('button', { name: 'Save', exact: true }).click();

	// Toast title is `${field}: ${reason}`.
	await expect(page.getByText('fontName: unknown')).toBeVisible();
	// The display section that owns fontName is opened, so its select mounts.
	await expect(page.locator('#fontName')).toBeVisible();
});

test('PATCH 400 with the inverted range:<field> form is parsed correctly', async ({ page }) => {
	// Numeric out-of-range uses the inverted shape `range:<field>`;
	// parseSettingsError must split it into field=fullRefreshMin, reason=range.
	await routeSettingsPatch(page, { status: 400, body: { error: 'range:fullRefreshMin' } });

	await page.goto('/');
	await waitForReady(page);
	await makeFormDirty(page);
	await page.getByRole('button', { name: 'Save', exact: true }).click();

	await expect(page.getByText('fullRefreshMin: range')).toBeVisible();
});

test('PATCH 200 {rebootRequired:true} shows the pending-reboot banner', async ({ page }) => {
	await routeSettingsPatch(page, { status: 200, body: { rebootRequired: true } });

	await page.goto('/');
	await waitForReady(page);
	await makeFormDirty(page);
	await page.getByRole('button', { name: 'Save', exact: true }).click();

	const banner = page.getByTestId('pending-reboot-banner');
	await expect(banner).toBeVisible();

	// Dismiss clears it without rebooting.
	await banner.getByRole('button', { name: /dismiss/i }).click();
	await expect(banner).toBeHidden();
});

test('the DND toggle posts to the /api/dnd state-change endpoint', async ({ page }) => {
	await page.goto('/');
	await waitForReady(page);

	const dndRequest = page.waitForRequest(
		(req) => /\/api\/dnd\/(enable|disable)$/.test(req.url()) && req.method() === 'POST'
	);
	await page.locator('#dndStatusText').click();
	const req = await dndRequest;
	expect(req.method()).toBe('POST');
});

/**
 * End-to-end regression guard for the firmware/WebUI uploaders. The device's
 * `/upload/{firmware,webui}` handlers stream the raw request body straight to
 * flash — they do NOT parse multipart/form-data. A FormData envelope would
 *   (a) inflate Content-Length past the partition size (storage images are
 *       sized to the exact partition, tripping a 413 size gate), and
 *   (b) write the `--boundary` preamble into flash, corrupting the image.
 * So the uploader must POST the file as a raw octet-stream. These tests drive
 * the real file-input → button flow and assert the captured request shape:
 * method, Content-Type, and — crucially — that the body is the verbatim file
 * bytes, NOT a multipart wrapper.
 */
for (const variant of [
	{
		label: 'firmware',
		endpoint: 'upload/firmware',
		inputId: '#firmwareFile',
		button: 'Update firmware',
		fileName: 'btclock_rev_a_2_13.bin',
		// First byte mimics the ESP app image magic (0xE9); esp_ota_write
		// rejects anything else, which is exactly what a multipart preamble
		// (leading `--`) would produce on the device.
		bytes: [0xe9, 0x06, 0x02, 0x21, 0xde, 0xad, 0xbe, 0xef]
	},
	{
		label: 'webui',
		endpoint: 'upload/webui',
		inputId: '#webuiFile',
		button: 'Update WebUI',
		fileName: 'littlefs_rev_a.bin',
		bytes: [0x6c, 0x69, 0x74, 0x74, 0x6c, 0x65, 0x66, 0x73]
	}
]) {
	test(`${variant.label} upload POSTs the raw .bin as an octet-stream (no multipart envelope)`, async ({
		page
	}) => {
		const fileBytes = Buffer.from(variant.bytes);
		let captured: {
			method: string;
			contentType: string | undefined;
			body: Buffer | null;
		} | null = null;

		await page.route(`*/**/${variant.endpoint}`, async (route) => {
			const req = route.request();
			captured = {
				method: req.method(),
				contentType: req.headers()['content-type'],
				body: req.postDataBuffer()
			};
			await route.fulfill({ status: 200, body: 'OK' });
		});

		await page.goto('/');
		await waitForReady(page);

		await page.setInputFiles(variant.inputId, {
			name: variant.fileName,
			mimeType: 'application/octet-stream',
			buffer: fileBytes
		});
		await page.getByRole('button', { name: variant.button }).click();

		// The success alert only renders after the XHR resolves 200, which
		// proves the request was sent and the handler ran.
		await expect(page.locator('.firmwareUploadStatusAlert.alert-success')).toBeVisible();

		expect(captured).not.toBeNull();
		expect(captured!.method).toBe('POST');
		// The critical assertion: a raw octet-stream body, never multipart.
		expect(captured!.contentType).toBe('application/octet-stream');
		expect(captured!.contentType).not.toContain('multipart');
		// The body is the verbatim file — no boundary, no Content-Disposition
		// preamble. Byte-exact equality is what catches an accidental FormData.
		expect(captured!.body).not.toBeNull();
		expect(Buffer.from(captured!.body!)).toEqual(fileBytes);
	});
}
