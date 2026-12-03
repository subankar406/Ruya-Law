/**
 * The live page inside the /edit panel. Loads /edit/preview/<page>/<lang>/
 * (the real site, rendered with invisible source markers, see
 * src/content/stega.ts), maps each piece of text and each photo back to its
 * field, and makes them editable in place.
 */

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type Path = Array<string | number>;

/** What can be selected on the page. */
export type Selection = { kind: 'text'; path: Path } | { kind: 'title'; path: Path } | { kind: 'image'; key: string };

/** A selected element, as the inspector shows it. */
export interface Inspect {
  sel: Selection;
  /** Brand colours the element is drawn with, by role (e.g. Text, Background). */
  colors: Array<{ role: string; key: string }>;
  /** settings.firm key of the link the element sits in, if it is one of those links. */
  link?: string;
}

export const selKey = (sel: Selection) => (sel.kind === 'image' ? `img:${sel.key}` : `${sel.kind}:${sel.path.join('.')}`);

export interface PreviewHost {
  /** Current value in the copy file being edited (page + language). */
  get(path: Path): Json | undefined;
  set(path: Path, value: string): void;
  /** An element was clicked (or focused): show it in the inspector. */
  select(info: Inspect): void;
  /** A click on the page outside any editable element. */
  deselect(): void;
  /** Short name for an element, shown in its tag on the page. */
  label(sel: Selection): string;
  /** A photo was double-clicked: open the file picker for it. */
  pickImage(key: string): void;
  /** Whether a text/heading or photo differs from the last saved version. */
  changed(path: Path): boolean;
  imageChanged(key: string): boolean;
  /** Puts a text/heading or photo back to the last saved version. */
  reset(path: Path): void;
  resetImage(key: string): void;
  colors(): Record<string, string>;
  /** Image key → URL to show (a new upload's preview, or its path). */
  imageSrc(key: string): string;
}

const MARKER = /⁤([​‌‍⁠]+)⁣/g;
const DIGIT: Record<string, number> = { '​': 0, '‌': 1, '‍': 2, '⁠': 3 };

function decode(digits: string): Path {
  let path = '';
  for (let i = 0; i < digits.length; i += 4) {
    let code = 0;
    for (let j = 0; j < 4; j++) code = code * 4 + DIGIT[digits[i + j]];
    path += String.fromCharCode(code);
  }
  return path.split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p));
}

const key = (path: Path) => path.join('.');

/** The part of an element actually on screen: its box cut down by every ancestor that clips it. */
function visibleRect(el: HTMLElement): DOMRect {
  const view = el.ownerDocument.defaultView!;
  let { left, top, right, bottom } = el.getBoundingClientRect();
  for (let n = el.parentElement; n && n !== el.ownerDocument.body; n = n.parentElement) {
    const cs = view.getComputedStyle(n);
    if (cs.overflowX === 'visible' && cs.overflowY === 'visible' && cs.clipPath === 'none') continue;
    const r = n.getBoundingClientRect();
    left = Math.max(left, r.left);
    top = Math.max(top, r.top);
    right = Math.min(right, r.right);
    bottom = Math.min(bottom, r.bottom);
  }
  return new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
}
const isHtml = (v: string) => /[<&]/.test(v);
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

function getAt(root: Json | undefined, path: Path): Json | undefined {
  let node = root;
  for (const p of path) {
    if (node === null || typeof node !== 'object') return undefined;
    node = (node as Record<string | number, Json>)[p];
  }
  return node;
}

/** Only bold survives in-place editing; everything else becomes plain text. */
function cleanHtml(el: HTMLElement): string {
  const out: string[] = [];
  const esc = (t: string) => t.replace(/ /g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const walk = (node: Node) => {
    node.childNodes.forEach((child) => {
      if (child.nodeType === Node.TEXT_NODE) out.push(esc(child.textContent ?? ''));
      // Elements from the preview frame belong to its window, so `instanceof HTMLElement` is always false here.
      else if (child.nodeType === Node.ELEMENT_NODE && /^(STRONG|B)$/.test((child as Element).tagName)) {
        out.push('<strong>');
        walk(child);
        out.push('</strong>');
      } else walk(child);
    });
  };
  walk(el);
  return out.join('').replace(/<\/strong><strong>/g, '');
}

const STYLE = `
html[data-cms-mode='edit'] [data-cms],
html[data-cms-mode='edit'] [data-cms-title],
html[data-cms-mode='edit'] img[data-cms-img] {
  outline: 1px solid transparent;
  outline-offset: 2px;
  transition: outline-color .12s;
}
html[data-cms-mode='edit'] [data-cms-hover] { outline-color: rgba(20, 110, 245, .9); }
html[data-cms-mode='edit'] [data-cms] { cursor: text; }
html[data-cms-mode='edit'] [data-cms-title], html[data-cms-mode='edit'] img[data-cms-img] { cursor: default; }
html[data-cms-mode='edit'] [data-cms]:focus { outline: 2px solid #146ef5; outline-offset: 2px; }
html[data-cms-mode='edit'] [data-cms-active] { outline: 2px solid #146ef5 !important; outline-offset: 2px; }
/* Photos are often cropped by their frame: they get an overlay box (.cms-box) sized to the visible part instead. */
html[data-cms-mode='edit'] img[data-cms-active], html[data-cms-mode='edit'] img[data-cms-hover] { outline-color: transparent !important; }
.cms-box {
  position: fixed;
  z-index: 2147483646;
  display: none;
  border: 2px solid #146ef5;
  pointer-events: none;
}
.cms-box[data-on] { display: block; }
.cms-box--hover { border-width: 1px; border-color: rgba(20, 110, 245, .9); }
html[data-cms-mode='preview'] .cms-box { display: none !important; }
html[data-cms-mode='edit'] [data-cms-changed] {
  background-color: rgba(255, 196, 0, .28);
  box-shadow: 0 0 0 3px rgba(255, 196, 0, .28);
  border-radius: 2px;
}
html[data-cms-mode='edit'] img[data-cms-changed] { box-shadow: inset 0 0 0 3px rgba(232, 168, 0, .9); }
html[data-cms-mode='edit'][data-cms-alt] [data-cms-changed] { cursor: alias; background-color: rgba(255, 196, 0, .5); }
html[data-cms-mode='edit'][data-cms-alt] img[data-cms-changed] { filter: brightness(.85); }

/* Element name tags (Webflow-style), drawn outside the zoomed <body>. */
.cms-tag {
  position: fixed;
  z-index: 2147483647;
  display: none;
  align-items: center;
  gap: 5px;
  max-width: 280px;
  padding: 2px 7px 3px;
  border-radius: 3px 3px 3px 0;
  background: #146ef5;
  color: #fff;
  font: 600 11px/1.4 'Inter', system-ui, sans-serif;
  letter-spacing: .01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
}
.cms-tag[data-on] { display: block; }
.cms-tag--hover { background: rgba(20, 110, 245, .82); }
html[data-cms-mode='preview'] .cms-tag { display: none !important; }
`;

export class Preview {
  private doc: Document | null = null;
  private built: { copy: Json; settings: Json } | null = null;
  /** Field path → every element showing it (some text appears twice, e.g. rolling links). */
  private targets = new Map<string, { path: Path; els: HTMLElement[]; html: boolean }>();
  private titles = new Map<string, { path: Path; els: HTMLElement[] }>();
  private images: Array<{ key: string; el: HTMLImageElement }> = [];
  private mode: 'edit' | 'preview' = 'edit';
  private onLoaded: (() => void) | null = null;
  private selected: Selection | null = null;
  private hovered: HTMLElement | null = null;
  private tagSel: HTMLElement | null = null;
  private tagHover: HTMLElement | null = null;
  private boxSel: HTMLElement | null = null;
  private boxHover: HTMLElement | null = null;
  private tagFrame = 0;

  constructor(
    private readonly frame: HTMLIFrameElement,
    private readonly host: PreviewHost,
  ) {
    frame.addEventListener('load', () => this.attach());
  }

  load(url: string, onLoaded?: () => void) {
    this.onLoaded = onLoaded ?? null;
    this.doc = null;
    this.frame.src = url;
  }

  setMode(mode: 'edit' | 'preview') {
    this.mode = mode;
    if (!this.doc) return;
    this.doc.documentElement.dataset.cmsMode = mode;
    for (const t of this.targets.values())
      for (const el of t.els) {
        if (mode === 'edit' && !el.closest('button')) {
          try {
            el.contentEditable = t.html ? 'true' : 'plaintext-only';
          } catch {
            el.contentEditable = 'true'; // browsers without plaintext-only
          }
        } else el.removeAttribute('contenteditable');
      }
  }

  /** The element on the page showing a selection (the first visible one). */
  private elementFor(sel: Selection): HTMLElement | undefined {
    const els =
      sel.kind === 'image'
        ? this.images.filter((i) => i.key === sel.key).map((i) => i.el as HTMLElement)
        : ((sel.kind === 'text' ? this.targets : this.titles).get(key(sel.path))?.els ?? []);
    return els.find((el) => el.getClientRects().length > 0) ?? els[0];
  }

  /** Outlines the selected element (or clears the selection), optionally scrolling it into view. */
  setSelected(sel: Selection | null, scroll = false) {
    this.selected = sel;
    if (!this.doc) return;
    this.doc.querySelectorAll('[data-cms-active]').forEach((el) => el.removeAttribute('data-cms-active'));
    const el = sel && this.elementFor(sel);
    if (el) {
      el.setAttribute('data-cms-active', '');
      if (scroll) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    this.placeTags();
  }

  /** Scrolls the page to a section (a CSS selector such as #about). */
  scrollTo(selector: string) {
    const el = this.doc?.querySelector(selector);
    el?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  /** Keeps the name tags pinned to their elements (after scrolling, typing, resizing). */
  private placeTags() {
    cancelAnimationFrame(this.tagFrame);
    this.tagFrame = requestAnimationFrame(() => {
      const put = (tag: HTMLElement | null, box: HTMLElement | null, el: HTMLElement | null | undefined, text: string) => {
        if (!tag || !box) return;
        box.removeAttribute('data-on');
        const isImg = el?.tagName === 'IMG'; // not `instanceof`: the element lives in the frame's window
        const r = el && (isImg ? visibleRect(el) : el.getBoundingClientRect());
        if (!el || !r || (r.width === 0 && r.height === 0)) return tag.removeAttribute('data-on');
        if (isImg) {
          Object.assign(box.style, { top: `${r.top}px`, left: `${r.left}px`, width: `${r.width}px`, height: `${r.height}px` });
          box.setAttribute('data-on', '');
        }
        tag.textContent = text;
        tag.setAttribute('data-on', '');
        const h = tag.offsetHeight;
        const top = r.top - h - 3 < 0 ? Math.max(r.top, 0) : r.top - h - 3;
        tag.style.top = `${top}px`;
        tag.style.left = `${Math.max(0, r.left - 2)}px`;
      };
      const selEl = this.selected ? this.elementFor(this.selected) : null;
      put(this.tagSel, this.boxSel, selEl, this.selected ? this.host.label(this.selected) : '');
      const hoverSel = this.hovered && this.hovered !== selEl ? this.selectionOf(this.hovered) : null;
      put(this.tagHover, this.boxHover, hoverSel ? this.hovered : null, hoverSel ? this.host.label(hoverSel) : '');
    });
  }

  /** The selection an element on the page stands for, if any. */
  private selectionOf(el: HTMLElement): Selection | null {
    if (el.dataset.cmsImg) return { kind: 'image', key: el.dataset.cmsImg };
    if (el.dataset.cms) {
      const t = this.targets.get(el.dataset.cms);
      return t ? { kind: 'text', path: t.path } : null;
    }
    if (el.dataset.cmsTitle) {
      const t = this.titles.get(el.dataset.cmsTitle);
      return t ? { kind: 'title', path: t.path } : null;
    }
    return null;
  }

  /** The brand colours an element is drawn with, and the firm link it sits in. */
  private inspect(el: HTMLElement, sel: Selection): Inspect {
    const view = el.ownerDocument.defaultView!;
    const rgb = (c: string) => {
      const m = c.match(/rgba?\(([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+))?/);
      return m ? { hex: '#' + [m[1], m[2], m[3]].map((n) => Math.round(+n).toString(16).padStart(2, '0')).join(''), a: m[4] === undefined ? 1 : +m[4] } : null;
    };
    const byHex = new Map<string, string>();
    for (const [k, v] of Object.entries(this.host.colors())) if (!byHex.has(v.toLowerCase())) byHex.set(v.toLowerCase(), k);

    const colors: Inspect['colors'] = [];
    const add = (role: string, css: string) => {
      const c = rgb(css);
      const k = c && c.a > 0.5 ? byHex.get(c.hex) : undefined;
      if (k && !colors.some((x) => x.key === k)) colors.push({ role, key: k });
    };
    if (sel.kind !== 'image') {
      add('Text', view.getComputedStyle(el).color);
      el.querySelectorAll<HTMLElement>('.tone-primary').forEach((s) => add('Highlighted words', view.getComputedStyle(s).color));
      el.querySelectorAll<HTMLElement>('.tone-muted').forEach((s) => add('Soft words', view.getComputedStyle(s).color));
    }
    for (let n: HTMLElement | null = sel.kind === 'image' ? null : el; n && n !== el.ownerDocument.documentElement; n = n.parentElement) {
      const c = rgb(view.getComputedStyle(n).backgroundColor);
      if (c && c.a > 0.5) {
        add('Background', view.getComputedStyle(n).backgroundColor);
        break;
      }
    }

    let link: string | undefined;
    const href = el.closest('a')?.getAttribute('href');
    const firm = (getAt(this.built?.settings, ['firm']) ?? {}) as Record<string, string>;
    if (href) link = Object.keys(firm).find((k) => firm[k] === href && href !== '#');
    return { sel, colors, link };
  }

  private choose(el: HTMLElement) {
    const sel = this.selectionOf(el);
    if (!sel) return;
    this.setSelected(sel);
    this.host.select(this.inspect(el, sel));
  }

  /** Brings every mapped element up to date with the current content. */
  sync() {
    const doc = this.doc;
    if (!doc) return;
    const active = doc.activeElement;

    for (const t of this.targets.values()) {
      const value = this.host.get(t.path);
      if (typeof value !== 'string') continue;
      for (const el of t.els) {
        if (el === active) continue;
        if (t.html) {
          if (el.innerHTML !== value) el.innerHTML = value;
        } else if (el.textContent !== value) el.textContent = value;
      }
    }

    for (const t of this.titles.values()) {
      const parts = this.host.get(t.path);
      if (!Array.isArray(parts)) continue;
      const signature = JSON.stringify(parts);
      for (const el of t.els) {
        if (el.dataset.cmsSig === signature) continue;
        el.dataset.cmsSig = signature;
        el.replaceChildren(
          ...parts.map((part) => {
            if (typeof part === 'string') return doc.createTextNode(part);
            const p = part as { text?: string; tone?: string };
            const span = doc.createElement('span');
            span.className = `tone-${p.tone}`;
            span.textContent = String(p.text ?? '');
            return span;
          }),
        );
      }
    }

    const colors = this.host.colors();
    for (const [name, value] of Object.entries(colors))
      doc.documentElement.style.setProperty(`--color-${name.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}`, value);
    this.placeTags();

    for (const { key: k, el } of this.images) {
      const src = this.host.imageSrc(k);
      if (el.getAttribute('src') !== src) {
        el.removeAttribute('srcset');
        el.src = src;
      }
    }
    this.markChanges();
  }

  /** Tints everything that differs from the last saved version. */
  private markChanges() {
    const mark = (el: HTMLElement, on: boolean) => el.toggleAttribute('data-cms-changed', on);
    for (const t of this.targets.values()) {
      const on = this.host.changed(t.path);
      t.els.forEach((el) => mark(el, on));
    }
    for (const t of this.titles.values()) {
      const on = this.host.changed(t.path);
      t.els.forEach((el) => mark(el, on));
    }
    for (const { key: k, el } of this.images) mark(el, this.host.imageChanged(k));
  }

  private attach() {
    let doc: Document | null = null;
    try {
      doc = this.frame.contentDocument;
    } catch {
      return;
    }
    if (!doc?.body) return;
    const builtEl = doc.getElementById('cms-built');
    if (!builtEl) return;
    this.doc = doc;
    this.built = JSON.parse(builtEl.textContent ?? '{}');
    this.targets.clear();
    this.titles.clear();
    this.images = [];

    const style = doc.createElement('style');
    style.textContent = STYLE;
    doc.head.append(style);

    this.tagSel = doc.createElement('div');
    this.tagSel.className = 'cms-tag';
    this.tagHover = doc.createElement('div');
    this.tagHover.className = 'cms-tag cms-tag--hover';
    // On <html>, not <body>: the site zooms <body> on very wide screens, which would misplace fixed tags.
    this.boxSel = doc.createElement('div');
    this.boxSel.className = 'cms-box';
    this.boxHover = doc.createElement('div');
    this.boxHover.className = 'cms-box cms-box--hover';
    doc.documentElement.append(this.boxHover, this.boxSel, this.tagHover, this.tagSel);
    this.hovered = null;

    this.mapText(doc);
    this.mapImages(doc);
    this.listen(doc);
    this.setMode(this.mode);
    this.sync();
    this.setSelected(this.selected);
    this.onLoaded?.();
  }

  private mapText(doc: Document) {
    const found: Array<{ node: Text; offset: number; path: Path }> = [];
    const walker = doc.createTreeWalker(doc.documentElement, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);

    // Strip markers from text, remembering where each one was.
    for (const node of nodes) {
      if (!node.data.includes('⁤')) continue;
      if (node.parentElement?.closest('head, script, style')) {
        node.data = node.data.replace(MARKER, '');
        continue;
      }
      let clean = '';
      let last = 0;
      const marks: Array<{ offset: number; path: Path }> = [];
      for (const m of node.data.matchAll(MARKER)) {
        clean += node.data.slice(last, m.index);
        marks.push({ offset: clean.length, path: decode(m[1]) });
        last = m.index! + m[0].length;
      }
      clean += node.data.slice(last);
      node.data = clean;
      for (const mark of marks) found.push({ node, ...mark });
    }

    // Strip markers from attributes (alt text, labels, titles…). Those are edited in the side panel.
    doc.querySelectorAll('*').forEach((el) => {
      for (const attr of Array.from(el.attributes))
        if (attr.value.includes('⁤')) el.setAttribute(attr.name, attr.value.replace(MARKER, ''));
    });

    // Later marks first (they were collected in document order), so wrapping one value in a span
    // never shifts the offsets of the earlier values in the same text node.
    for (const { node, offset, path } of found.reverse()) {
      const isTitlePart = path.some((p, i) => p === 'title' && typeof path[i + 1] === 'number' && i >= path.length - 3);
      if (isTitlePart) {
        const heading = node.parentElement?.closest<HTMLElement>('h1, h2, h3');
        const titlePath = path.slice(0, path.lastIndexOf('title') + 1);
        if (heading) this.addTitle(titlePath, heading);
        continue;
      }
      const built = getAt(this.built?.copy, path);
      if (typeof built !== 'string') continue;

      if (!isHtml(built) && node.data.slice(offset, offset + built.length) === built) {
        // Wrap exactly this value's text in its own span.
        const range = doc.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + built.length);
        const span = doc.createElement('span');
        span.dataset.cms = key(path);
        range.surroundContents(span);
        this.addTarget(path, span, false);
        continue;
      }

      // HTML (bold) values, or text split up by the component: use the smallest element holding exactly this text.
      const want = squash(new DOMParser().parseFromString(built, 'text/html').body.textContent ?? '');
      let el = node.parentElement;
      while (el && el !== doc.body && squash(el.textContent ?? '') !== want) el = el.parentElement;
      if (el && el !== doc.body) {
        el.dataset.cms = key(path);
        this.addTarget(path, el, isHtml(built));
      }
    }
  }

  private addTarget(path: Path, el: HTMLElement, html: boolean) {
    const t = this.targets.get(key(path)) ?? { path, els: [], html };
    t.els.push(el);
    this.targets.set(key(path), t);
  }

  private addTitle(path: Path, el: HTMLElement) {
    const t = this.titles.get(key(path)) ?? { path, els: [] };
    if (!t.els.includes(el)) t.els.push(el);
    el.dataset.cmsTitle = key(path);
    this.titles.set(key(path), t);
  }

  private mapImages(doc: Document) {
    const srcToKey = new Map<string, string>();
    const builtImages = (getAt(this.built?.settings, ['images']) ?? {}) as Record<string, string>;
    for (const [k, src] of Object.entries(builtImages)) srcToKey.set(src, k);
    doc.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
      const k = srcToKey.get(img.getAttribute('src') ?? '');
      if (!k) return;
      img.dataset.cmsImg = k;
      this.images.push({ key: k, el: img });
    });
  }

  private listen(doc: Document) {

    /** The edited text, heading or photo under an Option/Alt-click, if any. */
    const resettable = (e: MouseEvent) => {
      if (this.mode !== 'edit' || !e.altKey) return null;
      const el = (e.target as Element).closest<HTMLElement>('[data-cms-changed]');
      return el && (el.matches('[data-cms], [data-cms-title], img[data-cms-img]') ? el : null);
    };

    // Option/Alt-click on an edited piece puts it back to the last saved version.
    // Mousedown is stopped too, so the click doesn't first place a caret in the text.
    doc.addEventListener(
      'mousedown',
      (e) => {
        if (!resettable(e)) return;
        e.preventDefault();
        e.stopPropagation();
      },
      true,
    );
    doc.addEventListener(
      'click',
      (e) => {
        const el = resettable(e);
        if (!el) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (el.contains(doc.activeElement)) (doc.activeElement as HTMLElement).blur();
        if (el.dataset.cmsImg) this.host.resetImage(el.dataset.cmsImg);
        else if (el.dataset.cms) this.host.reset(this.targets.get(el.dataset.cms)!.path);
        else this.host.reset(this.titles.get(el.dataset.cmsTitle!)!.path);
      },
      true,
    );

    // While Option/Alt is held, make the edited pieces stand out.
    const setAlt = (on: boolean) => doc.documentElement.toggleAttribute('data-cms-alt', on);
    doc.addEventListener('keydown', (e) => e.key === 'Alt' && setAlt(true), true);
    doc.addEventListener('keyup', (e) => e.key === 'Alt' && setAlt(false), true);
    doc.addEventListener('mousemove', (e) => setAlt(e.altKey), { passive: true });
    doc.defaultView?.addEventListener('blur', () => setAlt(false));

    // A click in a paragraph's padding or between its lines lands on the paragraph, not the span holding
    // its text: when the block shows exactly one field and nothing else, treat it as that field.
    // Only within the text's own box, so empty space beside a short line (e.g. over the hero photo) isn't caught.
    const fieldInside = (target: Element, e: MouseEvent) => {
      const inner = target.querySelector?.<HTMLElement>('[data-cms], [data-cms-title]');
      if (!inner || squash(target.textContent ?? '') !== squash(inner.textContent ?? '')) return null;
      const r = inner.getBoundingClientRect();
      const pad = 6;
      const inside = e.clientX >= r.left - pad && e.clientX <= r.right + pad && e.clientY >= r.top - pad && e.clientY <= r.bottom + pad;
      return inside ? inner : null;
    };

    // Photos often sit under a shade or caption layer: look through those for the photo underneath.
    const photoUnder = (e: MouseEvent) =>
      (doc.elementsFromPoint(e.clientX, e.clientY).find((el) => el.matches('img[data-cms-img]')) as HTMLImageElement | undefined) ?? null;

    // In edit mode, clicks edit instead of following links or opening pop-ups.
    doc.addEventListener(
      'click',
      (e) => {
        if (this.mode !== 'edit') return;
        const target = e.target as Element;
        const inner = target.closest('[data-cms], [data-cms-title]') ? null : fieldInside(target, e);
        const text = target.closest<HTMLElement>('[data-cms]') ?? (inner?.dataset.cms ? inner : null);
        const title = target.closest<HTMLElement>('[data-cms-title]') ?? (inner?.dataset.cmsTitle ? inner : null);
        const img = target.closest<HTMLImageElement>('img[data-cms-img]') ?? (text || title ? null : photoUnder(e));
        if (target.closest('a, button, label, summary, [data-modal], [role="button"]') || text || title || img) {
          e.preventDefault();
          e.stopPropagation();
        }
        const picked = img ?? text ?? title;
        if (picked) this.choose(picked);
        else if (this.selected) {
          this.setSelected(null);
          this.host.deselect();
        }
      },
      true,
    );

    // Double-click a photo to replace it straight away.
    doc.addEventListener(
      'dblclick',
      (e) => {
        if (this.mode !== 'edit') return;
        const target = e.target as Element;
        if (target.closest('[data-cms], [data-cms-title]')) return;
        const img = target.closest<HTMLImageElement>('img[data-cms-img]') ?? photoUnder(e);
        if (!img) return;
        e.preventDefault();
        this.host.pickImage(img.dataset.cmsImg!);
      },
      true,
    );

    // Hover: outline the element under the pointer and show its name.
    const hoverable = '[data-cms], [data-cms-title], img[data-cms-img]';
    doc.addEventListener(
      'mouseover',
      (e) => {
        if (this.mode !== 'edit') return;
        const target = e.target as Element;
        const el = target.closest<HTMLElement>(hoverable) ?? fieldInside(target, e) ?? photoUnder(e);
        if (el === this.hovered) return;
        this.hovered?.removeAttribute('data-cms-hover');
        this.hovered = el;
        el?.setAttribute('data-cms-hover', '');
        this.placeTags();
      },
      { passive: true },
    );
    doc.documentElement.addEventListener('mouseleave', () => {
      this.hovered?.removeAttribute('data-cms-hover');
      this.hovered = null;
      this.placeTags();
    });
    doc.addEventListener('scroll', () => this.placeTags(), { passive: true, capture: true });
    doc.defaultView?.addEventListener('resize', () => this.placeTags());

    // Escape (outside a text being typed in) clears the selection.
    doc.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || (e.target as Element).closest?.('[data-cms]') || !this.selected) return;
      this.setSelected(null);
      this.host.deselect();
    });

    doc.addEventListener('input', (e) => {
      const el = (e.target as Element).closest?.<HTMLElement>('[data-cms]');
      const t = el && this.targets.get(el.dataset.cms!);
      if (!el || !t) return;
      const value = t.html ? cleanHtml(el) : (el.textContent ?? '').replace(/ /g, ' ');
      this.host.set(t.path, value);
      for (const other of t.els) if (other !== el) t.html ? (other.innerHTML = value) : (other.textContent = value);
      this.markChanges();
      this.placeTags();
    });

    doc.addEventListener('keydown', (e) => {
      const el = (e.target as Element).closest?.<HTMLElement>('[data-cms]');
      if (!el) return;
      const t = this.targets.get(el.dataset.cms!);
      if (e.key === 'Escape' || (e.key === 'Enter' && !t?.html)) {
        e.preventDefault();
        el.blur();
      }
      // Keep the site's own key handlers (carousels, menus) out of the way while typing.
      e.stopPropagation();
    }, true);

    doc.addEventListener('paste', (e) => {
      const el = (e.target as Element).closest?.<HTMLElement>('[data-cms]');
      if (!el) return;
      e.preventDefault();
      const text = e.clipboardData?.getData('text/plain') ?? '';
      doc.execCommand('insertText', false, text.replace(/\s*\n\s*/g, ' '));
    });

    doc.addEventListener('focusin', (e) => {
      const el = (e.target as Element).closest?.<HTMLElement>('[data-cms]');
      if (el && this.mode === 'edit') this.choose(el);
    });
  }
}
