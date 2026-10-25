import { defineEnvVars } from '@sveltejs/kit/env';

export const variables = defineEnvVars({
	PUBLIC_BASE_URL: {
		public: true,
		// Inlined at build time: the device build (CI) sets it to '' and the
		// value never changes after the bundle is flashed to LittleFS.
		static: true,
		description:
			'Base URL of the BTClock HTTP API. Empty (the default) means same-origin requests; set it in .env during development to target a real device, e.g. http://192.168.20.97.',
		schema: (value) => value ?? ''
	}
});
