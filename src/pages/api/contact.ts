/**
 * POST ← the "Contact Us" inquiry form. Checks the fields, then forwards the
 * inquiry to splitforms (https://splitforms.com/docs), which emails it to the
 * office and, if its auto-reply is turned on, sends the visitor a confirmation.
 *
 * Secret (set with `npx wrangler secret put SPLITFORMS_ACCESS_KEY`, or in
 * .dev.vars locally): the form's access key from the splitforms dashboard.
 * The recipient address and the auto-reply text are set in that dashboard.
 */
import type { APIRoute } from 'astro';
import { env as workerEnv } from 'cloudflare:workers';
import en from '../../content/main/en.json';

const env = workerEnv as unknown as { SPLITFORMS_ACCESS_KEY?: string };

export const prerender = false;

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const LIMITS = { name: 200, email: 200, phone: 50, description: 3000 } as const;

export const POST: APIRoute = async ({ request }) => {
	let data: FormData;
	try {
		data = await request.formData();
	} catch {
		return json({ message: 'Invalid form.' }, 400);
	}
	const get = (key: string) => String(data.get(key) ?? '').trim();

	// Spam trap: people never see this field, so pretend success for bots.
	if (get('website')) return json({ ok: true });

	const inquiry = {
		name: get('name'),
		email: get('email'),
		phone: get('phone'),
		matter: get('matter'),
		description: get('description'),
	};
	const tooLong = (Object.keys(LIMITS) as Array<keyof typeof LIMITS>).some((k) => inquiry[k].length > LIMITS[k]);
	if (
		Object.values(inquiry).some((v) => !v) ||
		tooLong ||
		!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inquiry.email) ||
		!en.contact.form.matterOptions.includes(inquiry.matter) ||
		get('consent') !== 'yes'
	) {
		return json({ message: 'Please complete every field.' }, 422);
	}

	const key = env.SPLITFORMS_ACCESS_KEY;
	if (!key) {
		console.error('contact: SPLITFORMS_ACCESS_KEY is not set');
		return json({ message: 'The form is not set up yet.' }, 503);
	}

	try {
		const res = await fetch('https://splitforms.com/api/submit', {
			method: 'POST',
			headers: { 'content-type': 'application/json', accept: 'application/json' },
			body: JSON.stringify({
				access_key: key,
				subject: `New inquiry: ${inquiry.matter} from ${inquiry.name}`,
				from_name: 'RUYA LAW website',
				replyto: inquiry.email,
				...inquiry,
				consent: 'Agreed to the website disclaimer',
			}),
		});
		const result = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string };
		if (!res.ok || !result.success) {
			console.error('contact: splitforms answered', res.status, result.message);
			return json({ message: 'Could not send the inquiry.' }, 502);
		}
	} catch (err) {
		console.error('contact: splitforms unreachable', err);
		return json({ message: 'Could not send the inquiry.' }, 502);
	}

	return json({ ok: true });
};
