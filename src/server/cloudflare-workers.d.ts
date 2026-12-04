// Just the part of Cloudflare's runtime module the server code uses. (The full
// `wrangler types` output clashes with the browser types the editor scripts use.)
declare module 'cloudflare:workers' {
	export const env: Record<string, unknown>;
}
