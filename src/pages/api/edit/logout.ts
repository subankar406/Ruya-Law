/** POST → signs the editor out. */
import type { APIRoute } from 'astro';
import { endSession, json, sameOrigin } from '../../../server/editor-auth';

export const prerender = false;

export const POST: APIRoute = ({ request, cookies }) => {
	if (!sameOrigin(request)) return json({ message: 'Not allowed.' }, 403);
	endSession(cookies);
	return new Response(null, { status: 204 });
};
