import adapter from '@sveltejs/adapter-static';
import type { Config } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

// SvelteKit options, shared by vite.config.ts (dev/prod) and
// vite.config.test.ts (the Playwright build) so both emit the same bundle.
// SvelteKit 3 no longer reads svelte.config.js; these go to `sveltekit()`.
export const kitConfig: Config = {
	preprocess: vitePreprocess(),
	adapter: adapter({
		pages: 'dist',
		assets: 'dist',
		fallback: 'bundle.html',
		precompress: false,
		strict: true
	}),
	appDir: 'build',
	// `bundleStrategy: 'single'` is a deliberate constraint imposed by the
	// firmware: control_server.cpp serves a single bundle.js + index.html
	// pair from /lfs/www/, with no router-level chunk loading. Switching
	// to 'split' would require firmware changes to serve arbitrary chunk
	// files plus a corresponding gzip_build.py update. Per-route lazy
	// loading (e.g. dynamic `import('./Converter.svelte')`) gets inlined
	// into the same bundle — the parse cost is paid once on first load.
	// Components are still only *evaluated* when their route mounts, so
	// the runtime cost of /convert is correctly deferred (Converter's
	// WebSocket connect() runs in onMount only).
	output: {
		bundleStrategy: 'single'
	},
	// SvelteKit 3 polls build/version.json hourly by default. Nothing reads
	// `updated.current`, and each poll is a request to the device's small
	// HTTP server, so keep SvelteKit 2's no-polling behaviour. (The
	// focus/visibility checks SvelteKit 3 added can't be switched off.)
	version: {
		pollInterval: 0
	}
};
