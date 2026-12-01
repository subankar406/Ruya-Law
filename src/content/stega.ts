/**
 * Invisible source markers for the /edit visual editor.
 *
 * When the page is rendered for the editor preview (/edit/preview/...), every
 * copy string is prefixed with its JSON path encoded in zero-width
 * characters. The editor finds those markers in the preview's DOM, so a click
 * on any text knows exactly which field it came from. Normal pages never
 * contain markers.
 */

export const MARK_START = '⁤';
export const MARK_END = '⁣';
const DIGITS = ['​', '‌', '‍', '⁠'];

function encode(path: string): string {
	let out = MARK_START;
	for (const ch of path) {
		const code = ch.charCodeAt(0);
		for (let shift = 6; shift >= 0; shift -= 2) out += DIGITS[(code >> shift) & 3];
	}
	return out + MARK_END;
}

/** A deep copy of `value` with every non-blank string prefixed by its path marker. */
export function withMarkers<T>(value: T, path: string[] = []): T {
	if (typeof value === 'string') return (value.trim() ? encode(path.join('.')) + value : value) as T;
	if (Array.isArray(value)) return value.map((v, i) => withMarkers(v, [...path, String(i)])) as T;
	if (value && typeof value === 'object')
		return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withMarkers(v, [...path, k])])) as T;
	return value;
}
