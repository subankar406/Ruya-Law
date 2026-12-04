/**
 * Signed-in editors' GitHub requests, passed on with the server's access key.
 * Only the calls the editor makes are allowed, and only on this repository.
 */
import type { APIRoute } from 'astro';
import { REPO } from '../../../../scripts/editor/github';
import { env, hasSession, json, sameOrigin } from '../../../../server/editor-auth';

export const prerender = false;

const branch = `(?:${REPO.branch}|${REPO.drafts})`;
const ALLOWED: Array<[method: string, path: RegExp]> = [
	['GET', /^$/],
	['GET', /^contents\/[\w./-]+$/],
	['GET', new RegExp(`^git/ref/heads/${branch}$`)],
	['PATCH', new RegExp(`^git/refs/heads/${branch}$`)],
	['POST', /^git\/refs$/],
	['GET', /^git\/commits\/[0-9a-f]{40}$/],
	['POST', /^git\/(?:commits|blobs|trees)$/],
	['GET', new RegExp(`^compare/${REPO.branch}\\.\\.\\.${REPO.drafts}$`)],
	['POST', /^merges$/],
	['GET', /^commits\/[0-9a-f]{40}\/check-runs$/],
];

export const ALL: APIRoute = async ({ request, params, cookies }) => {
	if (!sameOrigin(request)) return json({ message: 'Not allowed.' }, 403);
	if (!(await hasSession(cookies))) return json({ message: 'Your session has ended. Sign in again.' }, 401);

	const path = params.path ?? '';
	// No "..", so a request can't climb out of this repository.
	if (path.split('/').some((part) => part === '..' || part === '.') || !ALLOWED.some(([m, re]) => m === request.method && re.test(path)))
		return json({ message: 'Not allowed.' }, 403);

	const url = new URL(request.url);
	// A ref creation may only create the drafts branch.
	const body = request.method === 'GET' ? undefined : await request.text();
	if (path === 'git/refs' && JSON.parse(body || '{}').ref !== `refs/heads/${REPO.drafts}`) return json({ message: 'Not allowed.' }, 403);
	if (path === 'merges' && JSON.parse(body || '{}').base !== REPO.drafts) return json({ message: 'Not allowed.' }, 403);

	const api = (env.GITHUB_API ?? 'https://api.github.com').replace(/\/$/, '');
	const res = await fetch(`${api}/repos/${REPO.owner}/${REPO.name}${path ? `/${path}` : ''}${url.search}`, {
		method: request.method,
		body,
		headers: {
			Accept: 'application/vnd.github+json',
			Authorization: `Bearer ${env.GITHUB_TOKEN}`,
			'X-GitHub-Api-Version': '2022-11-28',
			'User-Agent': 'ruya-law-editor',
			...(body ? { 'Content-Type': 'application/json' } : {}),
		},
	});
	// GitHub's 401 means the server's key is wrong or expired, not that the editor is signed out.
	const status = res.status === 401 ? 502 : res.status;
	const text = res.status === 401 ? JSON.stringify({ message: 'The site’s GitHub access key has expired or been removed. Ask your developer to replace it.' }) : await res.text();
	return new Response(status === 204 ? null : text, { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
};
