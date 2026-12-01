/**
 * The live page inside the /edit panel. Loads /edit/preview/<page>/<lang>/
 * (the real site, rendered with invisible source markers, see
 * src/content/stega.ts), maps each piece of text and each photo back to its
 * field, and makes them editable in place.
 */

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type Path = Array<string | number>;

export interface PreviewHost {
  /** Current value in the copy file being edited (page + language). */
  get(path: Path): Json | undefined;
  set(path: Path, value: string): void;
  /** A text or heading was clicked: show its field in the side panel. */
  select(path: Path): void;
  /** A photo was clicked. */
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
      else if (child instanceof HTMLElement && /^(STRONG|B)$/.test(child.tagName)) {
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
  outline: 1.5px dashed transparent;
  outline-offset: 3px;
  border-radius: 2px;
  transition: outline-color .12s;
}
html[data-cms-mode='edit'] [data-cms]:hover,
html[data-cms-mode='edit'] [data-cms-title]:hover,
html[data-cms-mode='edit'] img[data-cms-img]:hover { outline-color: rgba(37,99,235,.75); }
html[data-cms-mode='edit'] [data-cms] { cursor: text; }
html[data-cms-mode='edit'] [data-cms-title], html[data-cms-mode='edit'] img[data-cms-img] { cursor: pointer; }
html[data-cms-mode='edit'] [data-cms]:focus { outline: 2px solid #2563eb; outline-offset: 3px; }
html[data-cms-mode='edit'] [data-cms-active] { outline: 2px solid #2563eb !important; outline-offset: 3px; }
html[data-cms-mode='edit'] .cms-img-wrap { position: relative; }
html[data-cms-mode='edit'] [data-cms-changed] {
  background-color: rgba(255, 196, 0, .28);
  box-shadow: 0 0 0 3px rgba(255, 196, 0, .28);
  border-radius: 2px;
}
html[data-cms-mode='edit'] img[data-cms-changed] { outline: 3px solid rgba(232, 168, 0, .9); outline-offset: -3px; }
html[data-cms-mode='edit'][data-cms-alt] [data-cms-changed] { cursor: alias; background-color: rgba(255, 196, 0, .5); }
html[data-cms-mode='edit'][data-cms-alt] img[data-cms-changed] { filter: brightness(.85); }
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

  /** Highlights the elements showing `path` and scrolls the first into view. */
  reveal(path: Path) {
    if (!this.doc) return;
    this.doc.querySelectorAll('[data-cms-active]').forEach((el) => el.removeAttribute('data-cms-active'));
    const els = this.targets.get(key(path))?.els ?? this.titles.get(key(path))?.els ?? [];
    const visible = els.find((el) => el.getClientRects().length > 0);
    if (!visible) return;
    visible.setAttribute('data-cms-active', '');
    visible.scrollIntoView({ block: 'center', behavior: 'smooth' });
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

    this.mapText(doc);
    this.mapImages(doc);
    this.listen(doc);
    this.setMode(this.mode);
    this.sync();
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
    const pathOf = (el: HTMLElement) => this.targets.get(el.dataset.cms ?? '')?.path;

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

    // In edit mode, clicks edit instead of following links or opening pop-ups.
    doc.addEventListener(
      'click',
      (e) => {
        if (this.mode !== 'edit') return;
        const target = e.target as Element;
        const text = target.closest<HTMLElement>('[data-cms]');
        const title = target.closest<HTMLElement>('[data-cms-title]');
        const img = target.closest<HTMLImageElement>('img[data-cms-img]');
        if (target.closest('a, button, label, summary, [data-modal], [role="button"]') || text || title || img) {
          e.preventDefault();
          e.stopPropagation();
        }
        if (img) this.host.pickImage(img.dataset.cmsImg!);
        else if (text) this.host.select(pathOf(text)!);
        else if (title) this.host.select(this.titles.get(title.dataset.cmsTitle!)!.path);
      },
      true,
    );

    doc.addEventListener('input', (e) => {
      const el = (e.target as Element).closest?.<HTMLElement>('[data-cms]');
      const t = el && this.targets.get(el.dataset.cms!);
      if (!el || !t) return;
      const value = t.html ? cleanHtml(el) : (el.textContent ?? '').replace(/ /g, ' ');
      this.host.set(t.path, value);
      for (const other of t.els) if (other !== el) t.html ? (other.innerHTML = value) : (other.textContent = value);
      this.markChanges();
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
      if (el) this.host.select(pathOf(el)!);
    });
  }
}
