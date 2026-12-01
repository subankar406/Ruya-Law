/**
 * Editable content. These JSON files are what the /edit panel reads and
 * commits back to GitHub: the page copy (main/en.json) and page-wide
 * settings (main/settings.json: colours, images and firm links).
 */
import en from './main/en.json';
import settings from './main/settings.json';
import { withMarkers } from './stega';

export type Copy = typeof en;
export type Settings = typeof settings;
export type Tone = 'primary' | 'muted';
export type TitlePart = string | { text: string; tone: string };

export { settings };

/** True for the page the /edit panel loads into its preview frame. */
export const isEditPreview = (url: URL) => url.pathname.startsWith('/edit/preview');

let marked: Copy | undefined;

/** Page copy; in the /edit preview every string carries an invisible source marker. */
export function getCopy(url: URL): Copy {
	if (!isEditPreview(url)) return en;
	return (marked ??= withMarkers(en));
}

/** Raw, unmarked copy and settings, embedded in the preview so the editor can map text back to fields. */
export const builtContent = () => JSON.stringify({ copy: en, settings }).replace(/</g, '\\u003c');

/** Brand colours as CSS custom properties, e.g. `navyHover` → `--color-navy-hover`. */
export function colorOverrides(): string {
	const decls = Object.entries(settings.colors)
		.filter(([, value]) => /^#[0-9a-fA-F]{3,8}$/.test(value))
		.map(([name, value]) => `--color-${name.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}: ${value};`);
	return `html:root { ${decls.join(' ')} }`;
}

/** Digits only, for tel: links. */
export const telHref = (phone: string) => `tel:${phone.replace(/[^\d+]/g, '')}`;
