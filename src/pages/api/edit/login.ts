/** POST { password, remember } → signs the editor in with a session cookie. */
import type { APIRoute } from 'astro';
import { checkPassword, env, json, missingSecrets, sameOrigin, startSession } from '../../../server/editor-auth';

export const prerender = false;

export const POST: APIRoute = async ({ request, cookies }) => {
	if (!sameOrigin(request)) return json({ message: 'Not allowed.' }, 403);
	const missing = missingSecrets();
	if (missing.length) return json({ message: `The editor isn’t set up on the server yet (missing ${missing.join(', ')}). Ask your developer.` }, 503);

	// At most 5 attempts a minute from one address, so the password can't be guessed by trying many.
	const ip = request.headers.get('CF-Connecting-IP') ?? 'local';
	if (env.LOGIN_LIMITER && !(await env.LOGIN_LIMITER.limit({ key: ip })).success)
		return json({ message: 'Too many attempts. Wait a minute and try again.' }, 429);

	let body: { password?: unknown; remember?: unknown };
	try {
		body = await request.json();
	} catch {
		return json({ message: 'Bad request.' }, 400);
	}
	if (typeof body.password !== 'string' || !(await checkPassword(body.password)))
		return json({ message: 'That password isn’t right. Check it and try again.' }, 401);

	await startSession(cookies, body.remember === true);
	return new Response(null, { status: 204 });
};
