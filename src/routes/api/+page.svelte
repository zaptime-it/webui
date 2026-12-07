<script lang="ts">
	import './swagger-dark.css';

	const loadSwagger = () => {
		const w = window as unknown as {
			SwaggerUIBundle?: (opts: unknown) => unknown;
			SwaggerUIStandalonePreset?: unknown;
			ui?: unknown;
		};
		if (!w.SwaggerUIBundle) return false;
		w.ui = w.SwaggerUIBundle({
			url: '/openapi.json',
			dom_id: '#swagger-ui-container',
			presets: [
				(w.SwaggerUIBundle as unknown as { presets: { apis: unknown } }).presets.apis,
				w.SwaggerUIStandalonePreset
			]
		});
		return true;
	};

	$effect(() => {
		if (typeof window === 'undefined') return;
		if (loadSwagger()) return;
		const interval = setInterval(() => {
			if (loadSwagger()) clearInterval(interval);
		}, 50);
		return () => clearInterval(interval);
	});
</script>

<svelte:head>
	<title>API playground</title>
	<script
		src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.36.0/swagger-ui-bundle.js"
		integrity="sha512-/FvO40UAfzmcuWyOkdzqrrej8SGuAZBvWdc1tJgXoqxxeYn+FbwJXj5FnRjXDo1A9WqrdqjmYXri22ZMf0/UnA=="
		crossorigin="anonymous"
		referrerpolicy="no-referrer"
	></script>
	<script
		src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.36.0/swagger-ui-standalone-preset.js"
		integrity="sha512-GcGxRSY6/1NYeeHn+KLM5jzUNziYb4jZCTR40DpbByKvyTBJKbrEy7ff8p+w/85jsl0iV1pnmZO5E8xI3e1tUQ=="
		crossorigin="anonymous"
		referrerpolicy="no-referrer"
	></script>
	<link
		rel="stylesheet"
		href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.36.0/swagger-ui.css"
		integrity="sha512-n/a4hpxB1BFVpVzatvtdYNnkP7z4senSzAIXEyRlhnozlDX6k1Ta36O9AB0ats1v8XZrJf/kOvi1mlmdkO667Q=="
		crossorigin="anonymous"
		referrerpolicy="no-referrer"
	/>
</svelte:head>

<div id="swagger-ui-container"></div>
