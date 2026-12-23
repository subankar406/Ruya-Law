/**
 * Plain-language labels and layout for the /edit panel. The panel builds its
 * form from the JSON in src/content, so new copy keys show up automatically;
 * this file only makes them read well.
 */

export type PageId = 'main';
export type Lang = 'en';

export const PAGES: Array<{ id: PageId; label: string; url: Record<Lang, string> }> = [
	{ id: 'main', label: 'Home page', url: { en: '/' } },
];

export const LANGS: Array<{ id: Lang; label: string }> = [{ id: 'en', label: 'English' }];

export type SectionKind = 'copy' | 'colors' | 'images' | 'firm';

export interface SectionDef {
	id: string;
	label: string;
	group: 'page' | 'shared' | 'look';
	kind: SectionKind;
	hint?: string;
	/** A settings.json list shown under the copy. */
	extra?: { key: string; label: string; hint: string };
	/** Where the section sits on the page: the Navigator scrolls the preview there. */
	anchor?: string;
}

export const GROUPS: Record<SectionDef['group'], string> = {
	page: 'Page sections',
	shared: 'Shared text',
	look: 'Look & details',
};

export const SECTIONS: SectionDef[] = [
	{ id: 'hero', label: 'Hero', group: 'page', kind: 'copy', hint: 'The big heading and photo at the top of the page.', anchor: '#top' },
	{ id: 'approach', label: 'Our approach', group: 'page', kind: 'copy', hint: '“Listen, Understand, Advocate” below the hero.', anchor: '#pillars' },
	{ id: 'about', label: 'About us', group: 'page', kind: 'copy', hint: 'The heading and the “Who We Are” and “Our Mission” cards.', anchor: '#about' },
	{ id: 'lawyer', label: 'About our lawyer', group: 'page', kind: 'copy', hint: 'Rushda’s introduction, biography and photo caption.', anchor: '#rushda' },
	{ id: 'practice', label: 'Practice areas', group: 'page', kind: 'copy', hint: 'The five areas of law, each with a “Read more” text.', anchor: '#practice' },
	{ id: 'testimonials', label: 'Testimonials', group: 'page', kind: 'copy', hint: 'Client reviews in the sliding carousel. Add, remove or reorder them.', anchor: '#testimonials' },
	{ id: 'faq', label: 'FAQ', group: 'page', kind: 'copy', hint: 'Questions and answers. Add, remove or reorder them.', anchor: '#faq' },
	{ id: 'contact', label: 'Contact & inquiry form', group: 'page', kind: 'copy', hint: 'The dark section near the bottom: consultation prices and the inquiry form.', anchor: '#contact' },
	{ id: 'footer', label: 'Footer', group: 'page', kind: 'copy', anchor: 'footer' },

	{ id: 'details', label: 'Address, phone & hours', group: 'shared', kind: 'copy', hint: 'Contact details shown in the footer.', anchor: 'footer' },
	{ id: 'nav', label: 'Menu', group: 'shared', kind: 'copy', hint: 'The name and links in the top bar.', anchor: '#top' },
	{ id: 'meta', label: 'Search & sharing', group: 'shared', kind: 'copy', hint: 'What Google and social networks show for this page.' },

	{ id: 'colors', label: 'Colours', group: 'look', kind: 'colors', hint: 'Brand colours used across the site.' },
	{ id: 'images', label: 'Images', group: 'look', kind: 'images', hint: 'Replace any photo or illustration on the page.' },
	{ id: 'firmLinks', label: 'Links', group: 'look', kind: 'firm', hint: 'Booking, map and social media links.' },
];

/** Paths whose value is never shown (technical keys). */
export const HIDDEN: RegExp[] = [];

/** Lists whose length is tied to the design: items can be edited but not added or removed. */
export const FIXED_LISTS = [
	/^hero\.headingLines$/,
	/^hero\.subheadingLines$/,
	/^approach\.pillars$/,
	/^about\.cards$/,
	/^practice\.items$/,
];

const LABELS: Record<string, string> = {
	title: 'Heading',
	description: 'Description',
	brand: 'Firm name',
	about: '“About Us” link',
	practice: '“Practice Areas” link',
	lawyer: '“About Our Lawyer” link',
	contact: '“Contact Us” link',
	menuLabel: 'Menu button label (read by screen readers)',
	headingLines: 'Heading',
	subheadingLines: 'Text under the heading',
	primaryButton: 'First button',
	secondaryButton: 'Second button',
	imageAlt: 'Image description (read by screen readers)',
	label: 'Label',
	text: 'Text',
	pillars: 'Big words',
	lede: 'Intro paragraph',
	cards: 'Cards',
	body: 'Text',
	bio: 'Biography',
	more: '“Read more” button',
	less: '“Read less” button',
	name: 'Name',
	role: 'Job title',
	languages: 'Languages line',
	tagline: 'Tagline',
	items: 'Items',
	dotLabel: 'Dot button label (read by screen readers)',
	q: 'Question',
	a: 'Answer',
	button: 'Button',
	addressLine1: 'Address, first line',
	addressLine2: 'Address, second line',
	phone: 'Phone',
	fax: 'Fax',
	email: 'Email',
	hoursLine1: 'Opening hours',
	hoursLine2: 'Opening hours, second line',
	navigateTitle: '“Navigate” heading',
	contactTitle: '“Contact” heading',
	links: 'Links',
	faxPrefix: 'Text before the fax number',
	disclaimer: 'Disclaimer',
	copyright: 'Copyright line',
	corporateName: 'Corporation name (leave empty to hide)',
	pricing: 'Consultation prices',
	price: 'Price',
	form: 'Inquiry form',
	matter: 'Area of law field',
	matterPlaceholder: 'Area of law, empty choice',
	matterOptions: 'Areas of law to choose from',
	descriptionHelp: 'Hint inside the description box',
	consent: 'Agreement checkbox',
	submit: 'Send button',
	sending: 'Send button while sending',
	success: 'Message after sending',
	error: 'Message if sending fails',
	bookingUrl: 'Booking link (not currently shown)',
	mapsUrl: 'Google Maps link',
	instagramUrl: 'Instagram link',
	facebookUrl: 'Facebook link',
};

/** Label for a single entry in a list, by the list's path. */
const ITEM_LABELS: Array<[RegExp, string]> = [
	[/^faq\.items$/, 'Question'],
	[/^contact\.pricing$/, 'Price'],
	[/matterOptions$/, 'Option'],
	[/^testimonials\.items$/, 'Review'],
	[/^practice\.items$/, 'Practice area'],
	[/^about\.cards$/, 'Card'],
	[/^approach\.pillars$/, 'Word'],
	[/Lines$/, 'Line'],
	[/bio$/, 'Paragraph'],
];

export function labelFor(key: string): string {
	if (LABELS[key]) return LABELS[key];
	const words = key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
	return words.charAt(0).toUpperCase() + words.slice(1);
}

export function itemLabel(listPath: string): string {
	return ITEM_LABELS.find(([re]) => re.test(listPath))?.[1] ?? 'Item';
}

export const COLORS: Array<{ key: string; name: string; use: string; default: string }> = [
	{ key: 'navy', name: 'Primary', use: 'Hero, dark sections, buttons and highlighted words', default: '#1c2d4c' },
	{ key: 'navyHover', name: 'Primary, lighter', use: 'Links on hover', default: '#2c4270' },
	{ key: 'ink', name: 'Headings', use: 'Large headings and names', default: '#111111' },
	{ key: 'body', name: 'Text', use: 'Paragraphs and descriptions', default: '#3c4558' },
	{ key: 'soft', name: 'Soft grey', use: 'Greyed-out words in headings', default: '#8a93a3' },
	{ key: 'mist', name: 'Light panel', use: '“Who We Are” card, reviews, FAQ icons', default: '#eef1f6' },
	{ key: 'chip', name: 'Light button', use: '“Read more” buttons', default: '#f1f3f7' },
	{ key: 'line', name: 'Divider lines', use: 'Lines between list items', default: '#dfe4ee' },
	{ key: 'onNavy', name: 'Text on dark', use: 'Hero and Mission card text', default: '#dbe2ee' },
	{ key: 'onNavySoft', name: 'Text on dark, softer', use: 'Contact banner text, footer link hover', default: '#c9d2e2' },
	{ key: 'onNavyMuted', name: 'Small text on dark', use: 'Footer headings and disclaimer', default: '#aab6cb' },
	{ key: 'wordmark', name: 'Footer wordmark', use: 'The large “RUYA LAW” at the bottom', default: '#2a3e63' },
];

/** `alt`: the copy field holding the photo's description (read by screen readers), if it has one. */
export const IMAGES: Array<{ key: string; label: string; alt?: string; shape: string }> = [
	{ key: 'hero', label: 'Hero photo', alt: 'hero.imageAlt', shape: 'Portrait (tall) photo' },
	{ key: 'portrait', label: 'Lawyer photo', alt: 'lawyer.imageAlt', shape: 'Portrait (tall) photo' },
	{ shape: 'Square image', key: 'practiceImmigration', label: 'Practice area: Immigration' },
	{ shape: 'Square image', key: 'practiceRealEstate', label: 'Practice area: Real estate' },
	{ shape: 'Square image', key: 'practiceInjury', label: 'Practice area: Personal injury' },
	{ shape: 'Square image', key: 'practiceWills', label: 'Practice area: Wills & estates' },
	{ shape: 'Square image', key: 'practiceBusiness', label: 'Practice area: Business' },
];
