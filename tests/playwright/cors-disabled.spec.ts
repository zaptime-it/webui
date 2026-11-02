import { expect, test, type Page } from '@playwright/test';
import { initMock, settingsJson } from '../shared';

test.beforeEach(initMock);

/** Serve `/api/settings` with the shared fixture plus `extra` merged in,
 *  overriding the route `initMock` installed, and record PATCH bodies. */
const mockSettings = async (page: Page, extra: Record<string, unknown>, patches: string[] = []) => {
	await page.route('*/**/api/settings', async (route) => {
		if (route.request().method() === 'PATCH') {
			patches.push(route.request().postData() ?? '');
			await route.fulfill({ status: 200, headers: { 'Content-Type': 'application/json' } });
			return;
		}
		await route.fulfill({ json: { ...settingsJson, ...extra } });
	});
};

/** Hydrated + settings fetched: the Save button only mounts once
 *  `settingsStore.isReady`. */
const waitForReady = async (page: Page) => {
	await expect(page.getByRole('button', { name: 'Show all' })).toBeVisible({ timeout: 15_000 });
	await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible({
		timeout: 15_000
	});
};

test.describe('corsDisabled capability gate', () => {
	test('firmware without corsDisabled: switch hidden, form pristine, PATCH untouched', async ({
		page
	}) => {
		// The shared fixture predates corsDisabled, like a pre-feature device.
		const patches: string[] = [];
		await mockSettings(page, {}, patches);
		await page.goto('/');
		await waitForReady(page);
		await page.getByRole('button', { name: 'Show all' }).click();

		await expect(page.locator('#corsDisabled')).toHaveCount(0);
		// Regression: an unconditional bind:checked seeded corsDisabled=false
		// into the store on mount and flipped isDirty before any user input.
		await expect(page.getByTestId('settings-dirty-badge')).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();

		await page.locator('#hostnamePrefix').fill('gate-test');
		await page.getByRole('button', { name: 'Save', exact: true }).click();
		await expect.poll(() => patches.length).toBe(1);
		const body = JSON.parse(patches[0]) as Record<string, unknown>;
		expect('corsDisabled' in body).toBe(false);
	});

	test('firmware with corsDisabled: switch shows the device value and PATCHes it', async ({
		page
	}) => {
		const patches: string[] = [];
		await mockSettings(page, { corsDisabled: false }, patches);
		await page.goto('/');
		await waitForReady(page);
		await page.getByRole('button', { name: 'Show all' }).click();

		const toggle = page.locator('#corsDisabled');
		await expect(toggle).not.toBeChecked();
		await expect(page.getByTestId('settings-dirty-badge')).toHaveCount(0);

		await toggle.check();
		await page.getByRole('button', { name: 'Save', exact: true }).click();
		await expect.poll(() => patches.length).toBe(1);
		const body = JSON.parse(patches[0]) as Record<string, unknown>;
		expect(body.corsDisabled).toBe(true);
	});
});
