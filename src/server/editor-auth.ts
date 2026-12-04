/**
 * Password sign-in for the /edit panel (server side only).
 *
 * Editors type one shared password. The server checks it and sets a signed,
 * HttpOnly session cookie; the GitHub access key never leaves the server.
 *
 * Cloudflare secrets (set with `npx wrangler secret put <NAME>`; locally in `.dev.vars`):
 * - EDITOR_PASSWORD  the password editors type
 * - SESSION_SECRET   a long random string that signs the session cookie
 * - GITHUB_TOKEN     fine-grained access key: Contents read & write on this repo only
 */
import { env as workerEnv } from 'cloudflare:workers';
import type { AstroCookies } from 'astro';

export interface EditorEnv {
	EDITOR_PASSWORD?: string;
	SESSION_SECRET?: string;
	GITHUB_TOKEN?: string;
	/** Override for tests: where GitHub API requests go. */
	GITHUB_API?: string;
	LOGIN_LIMITER?: { limit(opts: { key: string }): Promise<{ success: boolean }> };
}

export const env = workerEnv as unknown as EditorEnv;

export const COOKIE = 'ruya_edit';
/** "Remember me" keeps editors signed in for 30 days; otherwise until the browser closes (and at most 12 hours). */
const REMEMBER_SECONDS = 30 * 24 * 60 * 60;
const SESSION_SECONDS = 12 * 60 * 60;

const encoder = new TextEncoder();

async function hmac(secret: string, data: string): Promise<string> {
	const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(data));
	return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Compares two strings in constant time (by comparing their HMACs). */
async function same(a: string, b: string, secret: string): Promise<boolean> {
	const [x, y] = await Promise.all([hmac(secret, a), hmac(secret, b)]);
	let diff = x.length ^ y.length;
	for (let i = 0; i < Math.min(x.length, y.length); i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
	return diff === 0;
}

/** Which secrets are missing, for a clear error instead of a silent failure. */
export function missingSecrets(): string[] {
	return (['EDITOR_PASSWORD', 'SESSION_SECRET', 'GITHUB_TOKEN'] as const).filter((k) => !env[k]);
}

export function checkPassword(password: string): Promise<boolean> {
	return same(password, env.EDITOR_PASSWORD!, env.SESSION_SECRET!);
}

/** Sets the session cookie. Changing EDITOR_PASSWORD or SESSION_SECRET signs everyone out. */
export async function startSession(cookies: AstroCookies, remember: boolean): Promise<void> {
	const expires = Math.floor(Date.now() / 1000) + (remember ? REMEMBER_SECONDS : SESSION_SECONDS);
	const sig = await hmac(env.SESSION_SECRET!, `${expires}.${env.EDITOR_PASSWORD}`);
	cookies.set(COOKIE, `${expires}.${sig}`, {
		httpOnly: true,
		secure: true,
		sameSite: 'strict',
		path: '/',
		...(remember ? { maxAge: REMEMBER_SECONDS } : {}),
	});
}

export function endSession(cookies: AstroCookies): void {
	cookies.delete(COOKIE, { path: '/' });
}

export async function hasSession(cookies: AstroCookies): Promise<boolean> {
	if (missingSecrets().length) return false;
	const value = cookies.get(COOKIE)?.value ?? '';
	const [expires, sig] = value.split('.');
	if (!expires || !sig || Number(expires) * 1000 < Date.now()) return false;
	return same(sig, await hmac(env.SESSION_SECRET!, `${expires}.${env.EDITOR_PASSWORD}`), env.SESSION_SECRET!);
}

/** Blocks requests from other sites (the cookie is SameSite=Strict too; this is a second check). */
export function sameOrigin(request: Request): boolean {
	const origin = request.headers.get('Origin');
	return !origin || origin === new URL(request.url).origin;
}

export const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
