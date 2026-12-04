/** GET → 204 if this browser is signed in to the editor, 401 if not. */
import type { APIRoute } from 'astro';
import { hasSession, json } from '../../../server/editor-auth';

export const prerender = false;

export const GET: APIRoute = async ({ cookies }) =>
	(await hasSession(cookies)) ? new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } }) : json({ message: 'Signed out.' }, 401);
