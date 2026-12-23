import Lenis from 'lenis';
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { SplitText } from 'gsap/SplitText';

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Inside the /edit preview: keep text still and in place so it can be edited. */
const editPreview = document.documentElement.hasAttribute('data-preview');
const EASE = 'cubic-bezier(.2,.7,.2,1)';

const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector<T>(sel);
const $$ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => [...root.querySelectorAll<T>(sel)];

/* ------------------------------------------------------------------ */
/* Expand / collapse helpers (height + fade, same timing as the design) */
/* ------------------------------------------------------------------ */
function expand(el: HTMLElement) {
	el.hidden = false;
	if (reduceMotion) return;
	const height = el.offsetHeight;
	const marginTop = getComputedStyle(el).marginTop;
	el.style.overflow = 'hidden';
	const a = el.animate(
		[
			{ height: '0px', opacity: 0, marginTop: '0px', transform: 'translateY(-6px)' },
			{ height: `${height}px`, opacity: 1, marginTop, transform: 'none' },
		],
		{ duration: 520, easing: EASE },
	);
	a.onfinish = () => (el.style.overflow = '');
}

function collapse(els: HTMLElement[]): Promise<void> {
	return Promise.all(
		els.map(
			(el) =>
				new Promise<void>((resolve) => {
					if (reduceMotion) {
						el.hidden = true;
						return resolve();
					}
					el.style.overflow = 'hidden';
					const a = el.animate(
						[
							{ height: `${el.offsetHeight}px`, opacity: 1, marginTop: getComputedStyle(el).marginTop },
							{ height: '0px', opacity: 0, marginTop: '0px' },
						],
						{ duration: 380, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' },
					);
					a.onfinish = () => {
						el.hidden = true;
						el.style.overflow = '';
						a.cancel();
						resolve();
					};
				}),
		),
	).then(() => undefined);
}

function setToggle(btn: HTMLElement, open: boolean) {
	btn.setAttribute('aria-expanded', String(open));
	const label = $('[data-btn-label]', btn);
	const icon = $('[data-btn-icon]', btn);
	if (label) label.textContent = (open ? btn.dataset.labelLess : btn.dataset.labelMore) ?? '';
	if (icon) icon.textContent = open ? '−' : '+';
}

/* ---------------- Mobile menu ---------------- */
function initMenu() {
	const btn = $('[data-menu-toggle]');
	const menu = $('[data-menu]');
	if (!btn || !menu) return;
	const set = (open: boolean) => {
		btn.setAttribute('aria-expanded', String(open));
		menu.classList.toggle('is-open', open);
	};
	btn.addEventListener('click', () => set(btn.getAttribute('aria-expanded') !== 'true'));
	$$('[data-menu-close]').forEach((a) => a.addEventListener('click', () => set(false)));
	window.matchMedia('(min-width: 1000px)').addEventListener('change', (e) => e.matches && set(false));
}

/* ---------------- Lawyer bio ---------------- */
function initBio() {
	const btn = $('[data-bio-toggle]');
	if (!btn) return;
	const extras = $$('[data-bio-extra]');
	let open = false;
	btn.addEventListener('click', async () => {
		if (open) {
			await collapse(extras);
			open = false;
		} else {
			open = true;
			extras.forEach(expand);
		}
		setToggle(btn, open);
	});
}

/* ---------------- Practice areas (each card opens on its own) ---------------- */
function initPractice() {
	$$('[data-area]').forEach((item) => {
		const btn = $('[data-area-toggle]', item)!;
		const body = $('[data-area-body]', item)!;
		let open = false;
		btn.addEventListener('click', async () => {
			if (open) {
				await collapse([body]);
				open = false;
			} else {
				open = true;
				expand(body);
			}
			setToggle(btn, open);
		});
	});
}

/* ---------------- FAQ accordion ---------------- */
function initFaq() {
	$$('[data-faq]').forEach((item) => {
		const btn = $('[data-faq-toggle]', item)!;
		const panel = btn.nextElementSibling as HTMLElement;
		btn.addEventListener('click', () => {
			const open = !item.classList.contains('is-open');
			item.classList.toggle('is-open', open);
			btn.setAttribute('aria-expanded', String(open));
			panel.setAttribute('aria-hidden', String(!open));
		});
	});
}

/* ---------------- Contact form ---------------- */
function initContactForm() {
	const form = $<HTMLFormElement>('[data-contact-form]');
	if (!form) return;
	const submit = $<HTMLButtonElement>('[data-contact-submit]', form)!;
	const label = $('[data-btn-label]', submit)!;
	const error = $('[data-contact-error]', form)!;
	const success = $('[data-contact-success]')!;
	const idle = label.textContent ?? '';

	form.addEventListener('submit', async (e) => {
		e.preventDefault();
		error.hidden = true;
		if (!form.checkValidity()) {
			form.classList.add('was-validated');
			form.reportValidity();
			return;
		}
		submit.disabled = true;
		label.textContent = submit.dataset.sending ?? idle;
		try {
			const res = await fetch(form.action, { method: 'POST', body: new FormData(form) });
			if (!res.ok) throw new Error(String(res.status));
			form.hidden = true;
			success.hidden = false;
			success.focus({ preventScroll: true });
			success.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
		} catch {
			error.hidden = false;
		} finally {
			submit.disabled = false;
			label.textContent = idle;
		}
	});
}

/* ---------------- Testimonials carousel ---------------- */
function initCarousel() {
	const viewport = $('[data-carousel]');
	const track = $('[data-track]');
	if (!viewport || !track) return;
	const cards = $$('[data-card]', track);
	const dots = $$('[data-dot]');
	const n = dots.length;
	const DURATION = 5000;

	let k = n; // start on the first quote of the middle copy
	let startedAt = performance.now();
	let jumpTimer = 0;

	const render = () => {
		track.style.setProperty('--k', String(k));
		cards.forEach((c, j) => {
			const on = j === k;
			c.classList.toggle('is-active', on);
			c.setAttribute('aria-hidden', String(!on));
		});
		dots.forEach((d, i) => $('.dot', d)!.classList.toggle('is-active', i === k % n));
	};

	const step = (next: number) => {
		clearTimeout(jumpTimer);
		startedAt = performance.now();
		k = next;
		track.classList.remove('no-anim');
		render();
		// Once the slide settles, silently jump back into the middle copy.
		if (k >= 2 * n || k < n) {
			jumpTimer = window.setTimeout(() => {
				k = k >= 2 * n ? k - n : k + n;
				track.classList.add('no-anim');
				render();
				requestAnimationFrame(() => requestAnimationFrame(() => track.classList.remove('no-anim')));
			}, 1050);
		}
	};

	const bars = dots.map((d) => $('[data-dot-bar]', d)!);
	const tick = (now: number) => {
		if (editPreview) startedAt = now; // no autoplay while editing
		const p = Math.min(1, (now - startedAt) / DURATION);
		const current = k % n;
		bars.forEach((b, i) => (b.style.width = `${i === current ? p * 100 : 0}%`));
		if (p >= 1) step(k + 1);
		requestAnimationFrame(tick);
	};
	requestAnimationFrame(tick);

	let downX: number | null = null;
	let dragged = false;
	viewport.addEventListener('pointerdown', (e) => {
		downX = e.clientX;
		dragged = false;
	});
	viewport.addEventListener('pointerup', (e) => {
		if (downX == null) return;
		const d = e.clientX - downX;
		downX = null;
		if (Math.abs(d) > 5) dragged = true;
		if (d < -60) step(k + 1);
		else if (d > 60) step(k - 1);
	});
	cards.forEach((c, j) =>
		c.addEventListener('click', () => {
			if (!dragged && j !== k) step(j);
		}),
	);
	dots.forEach((d, i) => d.addEventListener('click', () => step(n + i)));
}

/* ---------------- Footer wordmark: fit ink width to the container ---------------- */
function initFit() {
	const el = $('[data-fit]');
	if (!el) return;
	const ctx = document.createElement('canvas').getContext('2d');
	if (!ctx) return;
	const fit = () => {
		const parent = el.parentElement!;
		const ps = getComputedStyle(parent);
		const W = parent.clientWidth - parseFloat(ps.paddingLeft) - parseFloat(ps.paddingRight);
		ctx.font = '500 100px Archivo';
		(ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = '-4.5px';
		const m = ctx.measureText(el.textContent!.trim());
		const ink = m.actualBoundingBoxLeft + m.actualBoundingBoxRight;
		const fs = (W * 100) / ink;
		el.style.fontSize = `${fs}px`;
		el.style.marginLeft = `${(m.actualBoundingBoxLeft * fs) / 100}px`;
	};
	document.fonts.ready.then(fit);
	fit();
	window.addEventListener('resize', fit);
}

/* ---------------- Motion (skipped for reduced motion) ---------------- */
function initMotion() {
	gsap.registerPlugin(ScrollTrigger, SplitText);

	const lenis = new Lenis({ autoRaf: true, lerp: 0.09, anchors: { offset: -90 } });
	lenis.on('scroll', ScrollTrigger.update);

	// Hero headline words
	$$('[data-words] > span').forEach((s, i) => {
		s.animate(
			[
				{ opacity: 0, transform: 'translateY(40%)', filter: 'blur(8px)' },
				{ opacity: 1, transform: 'none', filter: 'blur(0)' },
			],
			{ duration: 1000, delay: 120 + i * 160, easing: EASE, fill: 'backwards' },
		);
	});

	// Split-text reveals on headings and intro paragraphs
	document.fonts.ready.then(() => {
		const heads = $$('section:not(#top) h2, #about h3');
		const paras = [...new Set($$('section:not(#top) h2 + p, #about p, #faq p:not([data-faq-a])'))];

		// SplitText turns every <br> into a hard line break, even one CSS hides on small screens
		// (Title's .br-wide), and it keeps re-splitting from the markup it first saw. So each heading
		// is rebuilt from its original markup, minus the hidden breaks, whenever the 640px breakpoint
		// is crossed; below it the text wraps (and balances) naturally within its width.
		const small = window.matchMedia('(max-width: 639px)');
		heads.forEach((el) => {
			const original = el.innerHTML;
			let split: SplitText | undefined;
			let tween: gsap.core.Tween | undefined;
			let revealed = false;
			const build = () => {
				tween?.scrollTrigger?.kill();
				tween?.kill();
				split?.revert();
				el.innerHTML = original;
				$$('br', el).forEach((br) => getComputedStyle(br).display === 'none' && br.remove());
				split = SplitText.create(el, {
					type: 'lines,words',
					mask: 'lines',
					autoSplit: true,
					onSplit: (s) => {
						if (revealed) return;
						tween = gsap.from(s.words, {
							yPercent: 110,
							duration: 1,
							ease: 'power4.out',
							stagger: 0.035,
							scrollTrigger: { trigger: el, start: 'top 88%', once: true },
							onComplete: () => {
								revealed = true;
							},
						});
						return tween;
					},
				});
			};
			build();
			small.addEventListener('change', build);
		});
		paras.forEach((el) =>
			SplitText.create(el, {
				type: 'lines',
				mask: 'lines',
				autoSplit: true,
				onSplit: (s) =>
					gsap.from(s.lines, {
						yPercent: 100,
						opacity: 0,
						duration: 0.9,
						ease: 'power3.out',
						stagger: 0.08,
						delay: 0.3,
						scrollTrigger: { trigger: el, start: 'top 90%', once: true },
					}),
			}),
		);
	});

	// Scroll reveals
	const els = $$('[data-reveal]');
	els.forEach((el) => {
		if (el.dataset.reveal === 'img') el.style.clipPath = 'inset(12% 8% 12% 8% round 24px)';
		else el.style.opacity = '0';
	});
	const io = new IntersectionObserver(
		(entries) =>
			entries
				.filter((e) => e.isIntersecting)
				.forEach((e, bi) => {
					const el = e.target as HTMLElement;
					io.unobserve(el);
					const delay = bi * 110;
					if (el.dataset.reveal === 'img') {
						const a = el.animate(
							[{ clipPath: 'inset(12% 8% 12% 8% round 24px)' }, { clipPath: 'inset(0% 0% 0% 0% round 24px)' }],
							{ duration: 1200, delay, easing: EASE, fill: 'forwards' },
						);
						a.onfinish = () => {
							el.style.clipPath = '';
							a.cancel();
						};
						$('img', el)?.animate([{ transform: 'scale(1.15)' }, { transform: 'scale(1)' }], { duration: 1500, easing: EASE });
					} else {
						const a = el.animate([{ opacity: 0, transform: 'translateY(32px)' }, { opacity: 1, transform: 'none' }], {
							duration: 900,
							delay,
							easing: EASE,
							fill: 'forwards',
						});
						a.onfinish = () => {
							el.style.opacity = '1';
							a.cancel();
						};
					}
				}),
		{ threshold: 0.12, rootMargin: '0px 0px -40px 0px' },
	);
	els.forEach((el) => io.observe(el));

	// Hero shrinks / lifts on scroll; photo drifts (parallax). Desktop only: on smaller screens
	// the lift leaves an empty gap under the hero, so it stays put there.
	const hero = $('[data-hero]');
	const px = $('[data-parallax]');
	const desktop = window.matchMedia('(min-width: 1000px)');
	const onScroll = () => {
		if (!desktop.matches) {
			if (hero) hero.style.transform = '';
			if (px) px.style.transform = '';
			return;
		}
		const y = window.scrollY;
		if (hero) {
			const H = hero.offsetHeight || 800;
			const p = Math.max(0, Math.min(1, y / H));
			const s = 1 - (100 / (hero.offsetWidth || 1400)) * p;
			hero.style.transform = `translate3d(0,${-140 * p}px,0) scale(${s})`;
		}
		if (px) px.style.transform = `translateY(${Math.min(y, 900) * 0.1}px) scale(1.12)`;
	};
	desktop.addEventListener('change', onScroll);
	window.addEventListener('scroll', onScroll, { passive: true });
	onScroll();
}

initMenu();
initBio();
initPractice();
initFaq();
initContactForm();
initCarousel();
initFit();
if (!reduceMotion && !editPreview) initMotion();
