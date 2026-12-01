/**
 * The /edit panel. Loads the page content JSON from GitHub, renders it as a
 * form, and commits edits (plus any replaced images) back in one commit.
 * Cloudflare rebuilds the site from that commit automatically.
 */
import { GitHub, GitHubError, REPO, type FileChange } from './github';
import { Preview } from './preview';
import {
  COLORS,
  FIXED_LISTS,
  GROUPS,
  HIDDEN,
  IMAGES,
  LANGS,
  PAGES,
  SECTIONS,
  itemLabel,
  labelFor,
  type Lang,
  type PageId,
  type SectionDef,
} from './schema';

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };
type Path = Array<string | number>;
type FileKind = Lang | 'settings';
type FileKey = `${PageId}:${FileKind}`;

interface LoadedFile {
  path: string;
  sha: string;
  original: Json;
  data: Json;
}

interface Upload {
  page: PageId;
  key: string;
  repoPath: string;
  publicPath: string;
  base64: string;
  previewUrl: string;
  previous: string;
}

const TOKEN_KEY = 'ruya-law-editor-token';
const MAX_IMAGE_EDGE = 2400;

/* ---------------------------------------------------------------- state */

let gh: GitHub;
const files = new Map<FileKey, LoadedFile>();
/** Pending image uploads, by `${page}/${imageKey}`. */
const uploads = new Map<string, Upload>();
/** Previews for images saved this session but not yet deployed, by public path. */
const savedPreviews = new Map<string, string>();

let page: PageId = 'main';
let lang: Lang = 'en';
let sectionId = 'hero';
let preview: Preview;
let mode: 'edit' | 'preview' = 'edit';
let saving = false;
let deployRun = 0;
/** Files committed to the drafts branch that aren't live yet. */
let unpublished: string[] = [];

const fileKey = (p: PageId, kind: FileKind): FileKey => `${p}:${kind}`;
const repoPath = (p: PageId, kind: FileKind) => `src/content/${p}/${kind}.json`;
const clone = <T>(v: T): T => structuredClone(v);
const serialize = (v: Json) => JSON.stringify(v, null, 2) + '\n';

function file(key: FileKey): LoadedFile {
  const f = files.get(key);
  if (!f) throw new Error(`Missing ${key}`);
  return f;
}

function getAt(root: Json, path: Path): Json | undefined {
  let node: Json | undefined = root;
  for (const part of path) {
    if (node === null || typeof node !== 'object') return undefined;
    node = (node as Record<string | number, Json>)[part];
  }
  return node;
}

function setAt(root: Json, path: Path, value: Json) {
  const parent = getAt(root, path.slice(0, -1)) as Record<string | number, Json>;
  parent[path[path.length - 1]] = value;
}

function diffCount(a: Json | undefined, b: Json | undefined): number {
  if (Array.isArray(a) && Array.isArray(b)) {
    let n = a.length === b.length ? 0 : 1;
    for (let i = 0; i < Math.min(a.length, b.length); i++) n += diffCount(a[i], b[i]);
    return n;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    let n = 0;
    for (const k of keys) n += diffCount((a as JsonObject)[k], (b as JsonObject)[k]);
    return n;
  }
  return a === b ? 0 : 1;
}

const changesIn = (key: FileKey, path: Path = []) =>
  diffCount(getAt(file(key).original, path), getAt(file(key).data, path));

/* ------------------------------------------------------------------ DOM */

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

type Attrs = Record<string, string | number | boolean | undefined | ((e: Event) => void)>;
type Child = Node | string | null | undefined | false;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue;
    if (typeof value === 'function') el.addEventListener(name.replace(/^on/, ''), value);
    else if (name === 'class') el.className = String(value);
    else if (value === true) el.setAttribute(name, '');
    else el.setAttribute(name, String(value));
  }
  for (const child of children) if (child) el.append(child);
  return el;
}

let uid = 0;
const nextId = () => `f${++uid}`;

function autosize(el: HTMLTextAreaElement) {
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight + 2}px`;
}

/* --------------------------------------------------------------- fields */

const pathKey = (path: Path) => path.join('.');
const isHidden = (path: Path) => HIDDEN.some((re) => re.test(pathKey(path)));
const isFixed = (path: Path) => FIXED_LISTS.some((re) => re.test(pathKey(path)));
const isTitleParts = (path: Path, value: Json) => path[path.length - 1] === 'title' && Array.isArray(value);

function afterEdit() {
  refreshChrome();
  preview?.sync();
}

/** Re-render the panel after a structural change (add/remove/move), keeping the scroll position. */
function rerender() {
  const panel = $('#panel');
  const top = panel.scrollTop;
  renderPanel();
  panel.scrollTop = top;
  refreshChrome();
  preview?.sync();
}

function textField(key: FileKey, path: Path, label: string, opts: { hideLabel?: boolean } = {}): HTMLElement {
  const value = String(getAt(file(key).data, path) ?? '');
  const id = nextId();
  const long = value.length > 70 || value.includes('<') || /(intro|body|details|featuresLeft|featuresRight)$/.test(pathKey(path.slice(0, -1)));
  const isUrl = /Url$/.test(String(path[path.length - 1]));
  const wrap = h('div', { class: 'f', 'data-path': pathKey(path) });

  const mark = () => wrap.classList.toggle('is-changed', getAt(file(key).original, path) !== getAt(file(key).data, path));

  const input = long
    ? h('textarea', { id, rows: 2, spellcheck: 'true', lang })
    : h('input', { id, type: isUrl ? 'url' : 'text', spellcheck: isUrl ? 'false' : 'true', lang });
  input.value = value;
  input.addEventListener('input', () => {
    setAt(file(key).data, path, input.value);
    if (input instanceof HTMLTextAreaElement) autosize(input);
    mark();
    afterEdit();
  });

  const head = h('div', { class: 'f__head' }, h('label', { for: id, class: opts.hideLabel ? 'sr-only' : undefined }, label));
  if (input instanceof HTMLTextAreaElement) {
    head.append(
      h(
        'button',
        {
          type: 'button',
          class: 'mini',
          title: 'Make the selected words bold',
          onclick: () => {
            const { selectionStart: s, selectionEnd: e } = input;
            if (s === e) return input.focus();
            input.setRangeText(`<strong>${input.value.slice(s, e)}</strong>`, s, e, 'select');
            input.dispatchEvent(new Event('input'));
            input.focus();
          },
        },
        h('b', {}, 'B'),
        ' Bold',
      ),
    );
    requestAnimationFrame(() => autosize(input));
  }

  wrap.append(head, input);
  if (value.includes('<strong>')) wrap.append(h('p', { class: 'f__hint' }, 'Words between <strong> and </strong> appear in bold.'));
  if (/\[[^\]]+\]/.test(value)) wrap.append(h('p', { class: 'f__hint f__hint--warn' }, 'Text in [square brackets] is a placeholder still to be confirmed.'));
  mark();
  return wrap;
}

function numberField(key: FileKey, path: Path, label: string): HTMLElement {
  const id = nextId();
  const wrap = h('div', { class: 'f f--short', 'data-path': pathKey(path) });
  const input = h('input', { id, type: 'number', min: 0, step: 1, inputmode: 'numeric' });
  input.value = String(getAt(file(key).data, path));
  const mark = () => wrap.classList.toggle('is-changed', getAt(file(key).original, path) !== getAt(file(key).data, path));
  input.addEventListener('input', () => {
    if (input.value === '' || Number.isNaN(input.valueAsNumber)) return;
    setAt(file(key).data, path, input.valueAsNumber);
    mark();
    afterEdit();
  });
  wrap.append(h('div', { class: 'f__head' }, h('label', { for: id }, label)), input);
  mark();
  return wrap;
}

/** A heading split into parts, each plain or in the primary/secondary colour. */
function titleField(key: FileKey, path: Path, label: string): HTMLElement {
  const parts = getAt(file(key).data, path) as Json[];
  const colors = (file(fileKey(page, 'settings')).data as JsonObject).colors as Record<string, string>;
  const wrap = h('div', { class: 'f title-ed', 'data-path': pathKey(path) });
  const preview = h('div', { class: 'title-ed__preview', 'aria-hidden': 'true' });

  const mark = () =>
    wrap.classList.toggle('is-changed', JSON.stringify(getAt(file(key).original, path)) !== JSON.stringify(parts));

  const drawPreview = () => {
    preview.replaceChildren(
      ...parts.map((part) =>
        typeof part === 'string'
          ? document.createTextNode(part)
          : h('span', { style: `color:${(part as JsonObject).tone === 'muted' ? colors.soft : colors.navy}` }, String((part as JsonObject).text)),
      ),
    );
  };

  const rows = h('div', { class: 'title-ed__rows' });
  parts.forEach((part, i) => {
    // A plain part that is only a space just separates coloured words: keep it, but don't show an empty row.
    if (typeof part === 'string' && part.length > 0 && !part.trim()) return;
    const text = typeof part === 'string' ? part : String((part as JsonObject).text ?? '');
    const tone = typeof part === 'string' ? 'plain' : String((part as JsonObject).tone);
    const input = h('input', { type: 'text', 'aria-label': `Part ${i + 1} text`, lang });
    input.value = text;
    const select = h(
      'select',
      { 'aria-label': `Part ${i + 1} colour` },
      h('option', { value: 'plain' }, 'Normal text'),
      h('option', { value: 'primary' }, 'Brand colour'),
      h('option', { value: 'muted' }, 'Soft grey'),
    );
    select.value = tone;
    const update = () => {
      parts[i] = select.value === 'plain' ? input.value : { text: input.value, tone: select.value };
      drawPreview();
      mark();
      afterEdit();
    };
    input.addEventListener('input', update);
    select.addEventListener('change', update);
    rows.append(
      h(
        'div',
        { class: 'title-ed__row' },
        input,
        select,
        h('button', {
          type: 'button',
          class: 'icon-btn',
          title: 'Remove this part',
          'aria-label': `Remove part ${i + 1}`,
          disabled: parts.length <= 1,
          onclick: () => {
            parts.splice(i, 1);
            rerender();
          },
        }, '×'),
      ),
    );
  });

  drawPreview();
  wrap.append(
    h('div', { class: 'f__head' }, h('span', { class: 'f__label' }, label)),
    preview,
    rows,
    h('div', { class: 'title-ed__foot' },
      h('button', { type: 'button', class: 'link-btn', onclick: () => { parts.push(''); rerender(); } }, '+ Add a part'),
      h('span', { class: 'f__hint' }, 'Split the heading into parts to colour some words. Keep the spaces between parts.'),
    ),
  );
  mark();
  return wrap;
}

function emptyLike(value: Json): Json {
  if (typeof value === 'string') return '';
  if (typeof value === 'number') return 0;
  if (Array.isArray(value)) return [];
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, emptyLike(v)]));
  return value;
}

function listField(key: FileKey, path: Path, label: string): HTMLElement {
  const list = getAt(file(key).data, path) as Json[];
  const fixed = isFixed(path);
  const noun = itemLabel(pathKey(path));
  const wrap = h('div', { class: 'list' }, h('div', { class: 'list__label' }, label));

  list.forEach((item, i) => {
    const itemPath = [...path, i];
    const title = `${noun} ${i + 1}`;
    if (typeof item === 'string') {
      const row = h('div', { class: 'list__row' }, textField(key, itemPath, title, { hideLabel: true }));
      if (!fixed) row.append(itemTools(list, i));
      wrap.append(row);
      return;
    }
    const peek = itemPreview(key, item, path);
    const card = h(
      'div',
      { class: 'card' },
      h('div', { class: 'card__bar' }, h('span', { class: 'card__title' }, title, peek && h('span', { class: 'card__peek' }, peek)), !fixed && itemTools(list, i)),
    );
    const body = h('div', { class: 'card__body' });
    for (const [k, v] of Object.entries(item as JsonObject)) {
      const node = renderValue(key, [...itemPath, k], v, labelFor(k));
      if (node) body.append(node);
    }
    card.append(body);
    wrap.append(card);
  });

  if (!fixed) {
    wrap.append(
      h('button', {
        type: 'button',
        class: 'add-btn',
        onclick: () => {
          list.push(list.length ? emptyLike(list[list.length - 1]) : '');
          rerender();
          toast('Added. New items appear on the page preview once your changes are pushed live.');
        },
      }, `+ Add ${noun.toLowerCase()}`),
    );
  }
  return wrap;
}

function itemPreview(key: FileKey, item: Json, listPath: Path): string {
  const first = Object.values(item as JsonObject).find((v) => typeof v === 'string' && v.trim());
  return typeof first === 'string' ? first.replace(/<[^>]+>/g, '') : '';
}

function itemTools(list: Json[], i: number): HTMLElement {
  const move = (to: number) => {
    const [item] = list.splice(i, 1);
    list.splice(to, 0, item);
    rerender();
  };
  return h(
    'div',
    { class: 'tools' },
    h('button', { type: 'button', class: 'icon-btn', title: 'Move up', 'aria-label': 'Move up', disabled: i === 0, onclick: () => move(i - 1) }, '↑'),
    h('button', { type: 'button', class: 'icon-btn', title: 'Move down', 'aria-label': 'Move down', disabled: i === list.length - 1, onclick: () => move(i + 1) }, '↓'),
    h('button', {
      type: 'button',
      class: 'icon-btn icon-btn--danger',
      title: 'Remove',
      'aria-label': 'Remove',
      onclick: () => {
        list.splice(i, 1);
        rerender();
      },
    }, '×'),
  );
}

function renderValue(key: FileKey, path: Path, value: Json, label: string, depth = 1): HTMLElement | null {
  if (isHidden(path)) return null;
  if (typeof value === 'string') return textField(key, path, label);
  if (typeof value === 'number') return numberField(key, path, label);
  if (isTitleParts(path, value)) return titleField(key, path, label);
  if (Array.isArray(value)) return listField(key, path, label);
  if (value && typeof value === 'object') {
    const children = Object.entries(value).map(([k, v]) => renderValue(key, [...path, k], v, labelFor(k), depth + 1));
    if (depth === 0) return h('div', { class: 'stack' }, ...children);
    return h('fieldset', { class: 'group' }, h('legend', {}, label), ...children);
  }
  return null;
}

/* ------------------------------------------------------- custom sections */

function renderColors(): HTMLElement {
  const key = fileKey(page, 'settings');
  const colors = (file(key).data as JsonObject).colors as Record<string, string>;
  const original = (file(key).original as JsonObject).colors as Record<string, string>;

  const grid = h('div', { class: 'swatches' });
  for (const c of COLORS) {
    const id = nextId();
    const card = h('div', { class: 'swatch' });
    const picker = h('input', { type: 'color', id, 'aria-label': `${c.name} colour` });
    const hex = h('input', { type: 'text', class: 'swatch__hex', 'aria-label': `${c.name} hex code`, spellcheck: 'false', maxlength: 7 });
    const reset = h('button', { type: 'button', class: 'link-btn' }, 'Use default');
    const sync = () => {
      picker.value = colors[c.key];
      hex.value = colors[c.key];
      card.classList.toggle('is-changed', colors[c.key] !== original[c.key]);
      reset.hidden = colors[c.key].toLowerCase() === c.default;
    };
    const set = (v: string) => {
      colors[c.key] = v.toLowerCase();
      sync();
      afterEdit();
    };
    picker.addEventListener('input', () => set(picker.value));
    hex.addEventListener('input', () => {
      const v = hex.value.trim().replace(/^([^#])/, '#$1');
      if (/^#[0-9a-f]{6}$/i.test(v)) set(v);
    });
    hex.addEventListener('blur', sync);
    reset.addEventListener('click', () => set(c.default));
    card.append(
      h('label', { class: 'swatch__chip', for: id }, picker),
      h('div', { class: 'swatch__info' }, h('strong', {}, c.name), h('small', {}, c.use)),
      h('div', { class: 'swatch__edit' }, hex, reset),
    );
    grid.append(card);
    sync();
  }

  return h(
    'div',
    { class: 'stack' },
    h('p', { class: 'note' }, 'Colours change on the page as you pick them.'),
    grid,
    h('div', {},
      h('button', {
        type: 'button',
        class: 'btn',
        onclick: () => {
          for (const c of COLORS) colors[c.key] = c.default;
          rerender();
        },
      }, 'Restore all brand colours'),
    ),
  );
}

async function prepareImage(input: File): Promise<{ blob: Blob; ext: string }> {
  const ext = (input.name.split('.').pop() ?? 'jpg').toLowerCase();
  if (input.type === 'image/svg+xml' || input.type === 'image/gif') return { blob: input, ext };
  const bitmap = await createImageBitmap(input);
  const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && input.size <= 1_500_000) return { blob: input, ext: ext === 'jpeg' ? 'jpg' : ext };
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const keepAlpha = input.type === 'image/png' || input.type === 'image/webp';
  const type = keepAlpha ? 'image/webp' : 'image/jpeg';
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not process the image'))), type, 0.85),
  );
  return { blob, ext: keepAlpha ? 'webp' : 'jpg' };
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

const IMAGE_TYPES = 'image/jpeg,image/png,image/webp,image/avif';

async function replaceImage(imageKey: string, chosen: File) {
  const images = (file(fileKey(page, 'settings')).data as JsonObject).images as Record<string, string>;
  if (chosen.size > 25_000_000) return toast('That image is too large (over 25 MB). Please pick a smaller one.', 'error');
  try {
    const { blob, ext } = await prepareImage(chosen);
    const name = `${page}-${imageKey}-${Date.now().toString(36)}.${ext}`;
    const prev = uploads.get(`${page}/${imageKey}`);
    if (prev) URL.revokeObjectURL(prev.previewUrl);
    const upload: Upload = {
      page,
      key: imageKey,
      repoPath: `public/images/uploads/${name}`,
      publicPath: `/images/uploads/${name}`,
      base64: await blobToBase64(blob),
      previewUrl: URL.createObjectURL(blob),
      previous: prev?.previous ?? images[imageKey],
    };
    uploads.set(`${page}/${imageKey}`, upload);
    images[imageKey] = upload.publicPath;
    rerender();
  } catch {
    toast('That file could not be read as an image.', 'error');
  }
}

/** Opens the file picker for one photo (from a click on it in the page). */
function pickImage(imageKey: string) {
  const input = h('input', { type: 'file', accept: IMAGE_TYPES });
  input.addEventListener('change', () => {
    const chosen = input.files?.[0];
    if (chosen) void replaceImage(imageKey, chosen);
  });
  input.click();
}

/** Puts a photo back to the last saved version, dropping any new upload. */
function resetImage(imageKey: string) {
  const settings = file(fileKey(page, 'settings'));
  const saved = ((settings.original as JsonObject).images as Record<string, string>)[imageKey];
  if (saved === undefined) return;
  const upload = uploads.get(`${page}/${imageKey}`);
  if (upload) URL.revokeObjectURL(upload.previewUrl);
  uploads.delete(`${page}/${imageKey}`);
  ((settings.data as JsonObject).images as Record<string, string>)[imageKey] = saved;
  rerender();
  toast('Photo reset to the last saved version.');
}

/** Puts a text or heading on the current page back to the last saved version. */
function resetText(path: Path) {
  const f = file(fileKey(page, lang));
  const saved = getAt(f.original, path);
  if (saved === undefined) return;
  setAt(f.data, path, clone(saved));
  rerender();
  toast('Reset to the last saved version.');
}

/** URL the preview should show for a photo: a new upload, a just-saved one, or the file on the site. */
function imageSrc(imageKey: string): string {
  const images = (file(fileKey(page, 'settings')).data as JsonObject).images as Record<string, string>;
  const path = images[imageKey] ?? '';
  return uploads.get(`${page}/${imageKey}`)?.previewUrl ?? savedPreviews.get(path) ?? path;
}

function renderImages(): HTMLElement {
  const key = fileKey(page, 'settings');
  const images = (file(key).data as JsonObject).images as Record<string, string>;
  const grid = h('div', { class: 'images' });

  for (const img of IMAGES) {
    const pending = uploads.get(`${page}/${img.key}`);
    const src = pending?.previewUrl ?? savedPreviews.get(images[img.key]) ?? images[img.key];
    const thumb = h('div', { class: 'img-card__thumb' });
    const pic = h('img', { src, alt: '', loading: 'lazy' });
    pic.addEventListener('error', () => {
      // Photos committed but not pushed yet exist only on the drafts branch.
      const fallback = `https://raw.githubusercontent.com/${REPO.owner}/${REPO.name}/${REPO.drafts}/public${images[img.key]}`;
      if (images[img.key].startsWith('/images/uploads/') && pic.src !== fallback) pic.src = fallback;
      else thumb.replaceChildren(h('span', { class: 'img-card__empty' }, 'No photo yet'));
    });
    thumb.append(pic);

    const fileInput = h('input', { type: 'file', accept: IMAGE_TYPES, class: 'sr-only' });
    fileInput.addEventListener('change', () => {
      const chosen = fileInput.files?.[0];
      if (chosen) void replaceImage(img.key, chosen);
    });

    const card = h(
      'figure',
      { class: `img-card${pending ? ' is-changed' : ''}` },
      thumb,
      h('figcaption', {}, h('strong', {}, img.label), h('small', {}, pending ? 'New photo, not saved yet' : images[img.key].split('/').pop() ?? '')),
      h('div', { class: 'img-card__actions' },
        h('label', { class: 'btn btn--small' }, 'Replace photo', fileInput),
        pending &&
          h('button', {
            type: 'button',
            class: 'link-btn',
            onclick: () => {
              URL.revokeObjectURL(pending.previewUrl);
              images[img.key] = pending.previous;
              uploads.delete(`${page}/${img.key}`);
              rerender();
            },
          }, 'Undo'),
      ),
    );
    grid.append(card);
  }

  return h(
    'div',
    { class: 'stack' },
    h('p', { class: 'note' }, 'Large photos are resized automatically. Use a portrait (tall) photo for the hero and lawyer photo, and a square image for practice areas. Image descriptions are edited in each section’s text.'),
    grid,
  );
}

/* ---------------------------------------------------------------- panel */

function sectionHasChanges(def: SectionDef, p: PageId = page): boolean {
  const settings = fileKey(p, 'settings');
  switch (def.kind) {
    case 'colors':
      return changesIn(settings, ['colors']) > 0;
    case 'images':
      return changesIn(settings, ['images']) > 0;
    case 'firm':
      return changesIn(settings, ['firm']) > 0;
    default:
      return (
        LANGS.some((l) => changesIn(fileKey(p, l.id), [def.id]) > 0) ||
        (!!def.extra && changesIn(settings, [def.extra.key]) > 0)
      );
  }
}

function renderPanel() {
  const panel = $('#panel');
  panel.replaceChildren();

  const def = SECTIONS.find((s) => s.id === sectionId) ?? SECTIONS[0];
  const bothLangs = def.kind !== 'copy';
  const pageLabel = PAGES.find((p) => p.id === page)!.label;

  panel.append(
    h('header', { class: 'panel__head' },
      h('p', { class: 'panel__crumb' }, `${pageLabel} · ${bothLangs ? 'Both languages' : LANGS.find((l) => l.id === lang)!.label}`),
      h('h1', {}, def.label),
      def.hint && h('p', { class: 'panel__hint' }, def.hint),
    ),
  );

  const settings = fileKey(page, 'settings');
  if (def.kind === 'copy') {
    const copyKey = fileKey(page, lang);
    const value = (file(copyKey).data as JsonObject)[def.id];
    panel.append(renderValue(copyKey, [def.id], value, def.label, 0) ?? '');
    if (def.extra) {
      panel.append(
        h('section', { class: 'extra' },
          h('h2', {}, def.extra.label),
          h('p', { class: 'panel__hint' }, def.extra.hint),
          listField(settings, [def.extra.key], ''),
        ),
      );
    }
  } else if (def.kind === 'colors') {
    panel.append(renderColors());
  } else if (def.kind === 'images') {
    panel.append(renderImages());
  } else {
    panel.append(
      renderValue(settings, ['firm'], (file(settings).data as JsonObject).firm, def.label, 0) ?? '',
      h('p', { class: 'note' }, 'These details appear in the footer and the contact button, and apply to the whole site.'),
    );
  }
}

function renderSectionSelect() {
  const select = $<HTMLSelectElement>('#section');
  select.replaceChildren(
    ...Object.entries(GROUPS).map(([group, label]) =>
      h('optgroup', { label }, ...SECTIONS.filter((s) => s.group === group).map((s) => h('option', { value: s.id }, s.label))),
    ),
  );
  select.value = sectionId;
}

function showSection(id: string) {
  if (id === sectionId) return;
  sectionId = id;
  $<HTMLSelectElement>('#section').value = id;
  renderPanel();
  refreshChrome();
  $('#panel').scrollTop = 0;
}

/** Something on the page was clicked: open its section and point at its field. */
function focusField(path: Path) {
  const section = String(path[0]);
  if (SECTIONS.some((s) => s.id === section)) showSection(section);
  const field = document.querySelector<HTMLElement>(`#panel [data-path="${CSS.escape(pathKey(path))}"]`);
  if (!field) return;
  document.querySelectorAll('.f.is-focus').forEach((el) => el.classList.remove('is-focus'));
  field.classList.add('is-focus');
  field.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

function previewUrl() {
  return `/edit/preview/${page}/${lang}/`;
}

/* --------------------------------------------------------------- chrome */

function totalChanges(): number {
  let n = 0;
  for (const f of files.values()) n += diffCount(f.original, f.data);
  return n;
}

function pageHasChanges(p: PageId): boolean {
  return ([...LANGS.map((l) => l.id), 'settings'] as FileKind[]).some((k) => changesIn(fileKey(p, k)) > 0);
}

function refreshChrome() {
  const n = totalChanges();
  const waiting = unpublished.length > 0;
  $<HTMLButtonElement>('#save').disabled = saving || (n === 0 && !waiting);
  $<HTMLButtonElement>('#do-commit').disabled = saving || n === 0;
  $<HTMLButtonElement>('#do-push').disabled = saving || (n === 0 && !waiting);
  $('#do-push-label').textContent = n > 0 ? 'Commit & push live' : 'Push live';
  $('#do-push-hint').textContent =
    n > 0
      ? 'Save your changes and publish them to the live site.'
      : waiting
        ? 'Publish your committed changes to the live site.'
        : 'Nothing waiting to go live.';
  $<HTMLButtonElement>('#discard').hidden = n === 0 || saving;
  if (!saving) {
    const unsaved = `${n} unsaved change${n === 1 ? '' : 's'}`;
    if (n && waiting) setStatus(`${unsaved} · committed changes not live yet`, 'dirty');
    else if (n) setStatus(unsaved, 'dirty');
    else if (waiting) setStatus('Committed, not live yet', 'pending');
    else setStatus('Everything is live', 'idle');
  }

  for (const option of $<HTMLSelectElement>('#page').options) {
    const p = PAGES.find((x) => x.id === option.value)!;
    option.textContent = p.label + (pageHasChanges(p.id) ? '  •' : '');
  }
  for (const option of $<HTMLSelectElement>('#section').options) {
    const def = SECTIONS.find((s) => s.id === option.value)!;
    option.textContent = def.label + (sectionHasChanges(def) ? '  •' : '');
  }

  const langSwitch = $('#lang');
  langSwitch.querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === lang)));

  const view = $<HTMLAnchorElement>('#view');
  view.href = PAGES.find((p) => p.id === page)!.url[lang];
}

function setStatus(text: string, tone: 'idle' | 'dirty' | 'pending' | 'busy' | 'ok' | 'error') {
  const el = $('#status');
  el.textContent = text;
  el.dataset.tone = tone;
}

function setDeploy(content: Array<Node | string> | string, tone: 'busy' | 'pending' | 'ok' | 'error' | 'hidden') {
  const el = $('#deploy');
  el.hidden = tone === 'hidden';
  el.dataset.tone = tone;
  el.replaceChildren(...(typeof content === 'string' ? [content] : content));
}

let toastTimer = 0;
function toast(text: string, tone: 'ok' | 'error' = 'ok') {
  const el = $('#toast');
  el.textContent = text;
  el.dataset.tone = tone;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), tone === 'error' ? 9000 : 4000);
}

/* ----------------------------------------------------------------- save */

const SETTINGS_LABELS: Record<string, string> = {
  colors: 'colours',
  images: 'images',
  firm: 'firm details',
};

function commitMessage(): string {
  const parts: string[] = [];
  for (const p of PAGES) {
    const bits: string[] = [];
    for (const l of LANGS) {
      const f = file(fileKey(p.id, l.id));
      const changed = Object.keys(f.data as JsonObject).filter((k) => changesIn(fileKey(p.id, l.id), [k]) > 0);
      if (changed.length) bits.push(`${l.label} ${changed.map((k) => SECTIONS.find((s) => s.id === k)?.label ?? k).join(', ')}`);
    }
    const s = fileKey(p.id, 'settings');
    const changed = Object.keys(file(s).data as JsonObject).filter((k) => changesIn(s, [k]) > 0);
    if (changed.length) bits.push(changed.map((k) => SETTINGS_LABELS[k] ?? k).join(', '));
    if (bits.length) parts.push(`${p.label}: ${bits.join('; ')}`);
  }
  return `Edit content from /edit\n\n${parts.join('\n')}`;
}

function saveError(err: unknown): string {
  if (err instanceof GitHubError && (err.status === 403 || err.status === 404))
    return `Your access key can’t write to the site. It needs “Contents: Read and write” permission on the ${REPO.name} repository.`;
  return err instanceof Error ? err.message : 'Something went wrong.';
}

async function refreshUnpublished() {
  try {
    unpublished = await gh.unpublishedFiles();
  } catch {
    /* keep the last known state */
  }
}

/** Commit: saves edits and new photos to the drafts branch on GitHub. Nothing goes live. */
async function commitChanges(): Promise<boolean> {
  const changes: FileChange[] = [];
  const expected: Record<string, string> = {};
  const changedKeys: FileKey[] = [];
  for (const [key, f] of files) {
    if (diffCount(f.original, f.data) === 0) continue;
    changes.push({ path: f.path, text: serialize(f.data) });
    expected[f.path] = f.sha;
    changedKeys.push(key);
  }
  const usedUploads = [...uploads.values()].filter((u) => {
    const images = (file(fileKey(u.page, 'settings')).data as JsonObject).images as Record<string, string>;
    return images[u.key] === u.publicPath;
  });
  for (const u of usedUploads) changes.push({ path: u.repoPath, base64: u.base64 });

  setStatus('Committing to GitHub…', 'busy');
  const result = await gh.commit(changes, commitMessage(), expected);
  await Promise.all(
    changedKeys.map(async (key) => {
      const f = file(key);
      const fresh = await gh.readFile(f.path, result.sha);
      f.sha = fresh.sha;
      f.original = clone(f.data);
    }),
  );
  for (const u of usedUploads) savedPreviews.set(u.publicPath, u.previewUrl);
  uploads.clear();
  await refreshUnpublished();
  return true;
}

async function runSave(action: 'commit' | 'push') {
  closeSaveMenu();
  if (saving) return;
  const n = totalChanges();
  if (action === 'commit' && n === 0) return;
  if (action === 'push' && n === 0 && !unpublished.length) return;
  saving = true;
  refreshChrome();
  try {
    if (n > 0) await commitChanges();
    if (action === 'commit') {
      saving = false;
      renderPanel();
      refreshChrome();
      setDeploy(['Committed to GitHub. Not live yet: choose ', h('strong', {}, 'Push live'), ' when you’re ready.'], 'pending');
      toast('Committed. Your changes are saved on GitHub, but not live yet.');
      return;
    }
    setStatus('Pushing to the live site…', 'busy');
    const pushedAt = Date.now();
    const sha = await gh.publish();
    unpublished = [];
    saving = false;
    renderPanel();
    refreshChrome();
    toast('Pushed. The live site is now updating.');
    void trackDeploy(sha, pushedAt);
  } catch (err) {
    saving = false;
    await refreshUnpublished();
    renderPanel();
    refreshChrome();
    setStatus(action === 'commit' ? 'Not committed' : 'Not pushed', 'error');
    toast(`${action === 'commit' ? 'Not committed' : 'Not pushed'}. ${saveError(err)}`, 'error');
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function trackDeploy(sha: string, pushedAt: number) {
  const run = ++deployRun;
  const commitUrl = `https://github.com/${REPO.owner}/${REPO.name}/commit/${sha}`;
  const liveUrl = PAGES.find((p) => p.id === page)!.url[lang];
  setDeploy([h('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Going live… the site is rebuilding (about a minute).'], 'busy');

  while (Date.now() - pushedAt < 10 * 60_000) {
    await sleep(6000);
    if (run !== deployRun) return;
    let state: Awaited<ReturnType<GitHub['deployState']>> = 'unknown';
    try {
      state = await gh.deployState(sha, pushedAt);
    } catch {
      /* keep polling */
    }
    if (run !== deployRun) return;
    if (state === 'success') {
      setDeploy(['Live. Your changes are on the site. ', h('a', { href: liveUrl, target: '_blank', rel: 'noopener' }, 'View page ↗')], 'ok');
      return;
    }
    if (state === 'failure') {
      setDeploy(
        ['The site build failed, so the live site hasn’t changed yet. Your edits are saved on GitHub. ', h('a', { href: commitUrl, target: '_blank', rel: 'noopener' }, 'Details ↗')],
        'error',
      );
      return;
    }
    if (state === 'unknown' && Date.now() - pushedAt > 120_000) {
      setDeploy(['Pushed. The site usually updates within a few minutes. ', h('a', { href: liveUrl, target: '_blank', rel: 'noopener' }, 'View page ↗')], 'ok');
      return;
    }
  }
  setDeploy('Pushed. Going live is taking longer than usual; check the site again in a few minutes.', 'ok');
}

/* ------------------------------------------------------------ save menu */

function openSaveMenu() {
  $('#save-menu').hidden = false;
  $('#save').setAttribute('aria-expanded', 'true');
  $<HTMLButtonElement>('#save-menu button:not(:disabled)')?.focus();
}

function closeSaveMenu() {
  $('#save-menu').hidden = true;
  $('#save').setAttribute('aria-expanded', 'false');
}

function discard() {
  if (!confirm('Discard all unsaved changes on both pages?')) return;
  for (const f of files.values()) f.data = clone(f.original);
  for (const u of uploads.values()) URL.revokeObjectURL(u.previewUrl);
  uploads.clear();
  rerender();
}

/* -------------------------------------------------------------- connect */

function storedToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function storeToken(token: string, remember: boolean) {
  try {
    (remember ? localStorage : sessionStorage).setItem(TOKEN_KEY, token);
  } catch {
    /* storage unavailable: the key lasts for this visit only */
  }
}

function forgetToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

/** A sign-in failure with a message that names the step that went wrong. */
class ConnectError extends Error {}

/** Runs one sign-in step, turning GitHub's 403/404 into a message specific to that step. */
async function step<T>(run: () => Promise<T>, messages: { 403?: string; 404?: string }): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof GitHubError && err.status !== 401) {
      const message = messages[err.status as 403 | 404];
      if (message) throw new ConnectError(message);
    }
    throw err;
  }
}

async function connect(token: string): Promise<void> {
  const client = new GitHub(token);
  const repo = `${REPO.owner}/${REPO.name}`;
  const cantSee = `That key can’t see the ${repo} repository. When creating it, choose “Only select repositories” and pick ${REPO.name}.`;
  await step(() => client.checkAccess(), { 403: cantSee, 404: cantSee });
  // Edit on the drafts branch, so committed-but-not-pushed changes carry over between visits.
  await step(() => client.syncDrafts(), {
    403: `That key can read ${repo} but can’t save to it. Under Repository permissions, set Contents to “Read and write”.`,
    404: `The site isn’t set up for editing yet: the “${REPO.branch}” branch doesn’t exist in ${repo}. Ask your developer to push the site to “${REPO.branch}”.`,
  });
  const [loaded, waiting] = await Promise.all([
    Promise.all(
      PAGES.flatMap((p) =>
        ([...LANGS.map((l) => l.id), 'settings'] as FileKind[]).map(async (kind) => {
          const path = repoPath(p.id, kind);
          const remote = await step(() => client.readFile(path, REPO.drafts), {
            404: `The site isn’t set up for editing yet: ${path} is missing from ${repo}. Ask your developer to push the content files.`,
          });
          return [fileKey(p.id, kind), remote] as const;
        }),
      ),
    ),
    client.unpublishedFiles(),
  ]);
  unpublished = waiting;
  for (const [key, remote] of loaded) {
    const data = JSON.parse(remote.text) as Json;
    files.set(key, { path: remote.path, sha: remote.sha, original: data, data: clone(data) });
  }
  gh = client;
}

function connectError(err: unknown): string {
  if (err instanceof ConnectError) return err.message;
  if (err instanceof GitHubError) {
    if (err.status === 401) return 'That access key didn’t work. Check you copied all of it, and that it hasn’t expired.';
    if (err.status === 403 || err.status === 404)
      return `That key can’t see the ${REPO.owner}/${REPO.name} repository. When creating it, choose “Only select repositories” and pick ${REPO.name}.`;
    return err.message;
  }
  return 'Couldn’t reach GitHub. Check your internet connection and try again.';
}

function startEditor() {
  $('#connect').hidden = true;
  $('#editor').hidden = false;
  preview = new Preview($<HTMLIFrameElement>('#preview'), {
    get: (path) => getAt(file(fileKey(page, lang)).data, path),
    set: (path, value) => {
      setAt(file(fileKey(page, lang)).data, path, value);
      // Keep the side panel's field in step with typing on the page.
      const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        `#panel [data-path="${CSS.escape(pathKey(path))}"] :is(input, textarea)`,
      );
      if (field && field.value !== value) {
        field.value = value;
        field.closest('.f')?.classList.toggle('is-changed', getAt(file(fileKey(page, lang)).original, path) !== value);
      }
      refreshChrome();
    },
    select: (path) => focusField(path),
    pickImage,
    changed: (path) => {
      const f = file(fileKey(page, lang));
      return JSON.stringify(getAt(f.original, path)) !== JSON.stringify(getAt(f.data, path));
    },
    imageChanged: (imageKey) => {
      const f = file(fileKey(page, 'settings'));
      const images = (x: Json) => ((x as JsonObject).images as Record<string, string>)[imageKey];
      return images(f.original) !== images(f.data);
    },
    reset: resetText,
    resetImage,
    colors: () => (file(fileKey(page, 'settings')).data as JsonObject).colors as Record<string, string>,
    imageSrc,
  });
  preview.load(previewUrl());
  renderSectionSelect();
  renderPanel();
  refreshChrome();
}

function init() {
  if (/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) $('#reset-key').textContent = '⌥ Option';
  const pageSelect = $<HTMLSelectElement>('#page');
  for (const p of PAGES) pageSelect.append(h('option', { value: p.id }, p.label));
  pageSelect.addEventListener('change', () => {
    page = pageSelect.value as PageId;
    renderPanel();
    refreshChrome();
    preview.load(previewUrl());
  });

  // One page and one language: hide the switchers instead of showing a single option.
  pageSelect.closest('label')!.hidden = PAGES.length < 2;

  const langSwitch = $('#lang');
  langSwitch.hidden = LANGS.length < 2;
  for (const l of LANGS) {
    langSwitch.append(
      h('button', {
        type: 'button',
        'data-lang': l.id,
        onclick: () => {
          if (lang === l.id) return;
          lang = l.id;
          renderPanel();
          refreshChrome();
          preview.load(previewUrl());
        },
      }, l.label),
    );
  }

  $<HTMLSelectElement>('#section').addEventListener('change', (e) => showSection((e.target as HTMLSelectElement).value));

  const modeSwitch = $('#mode');
  modeSwitch.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('button[data-mode]');
    if (!btn) return;
    mode = btn.dataset.mode as typeof mode;
    modeSwitch.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
    preview.setMode(mode);
  });

  const deviceSwitch = $('#device');
  deviceSwitch.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('button[data-device]');
    if (!btn) return;
    $('#stage').dataset.device = btn.dataset.device;
    deviceSwitch.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
  });

  const saveButton = $('#save');
  saveButton.addEventListener('click', () => ($('#save-menu').hidden ? openSaveMenu() : closeSaveMenu()));
  $('#do-commit').addEventListener('click', () => runSave('commit'));
  $('#do-push').addEventListener('click', () => runSave('push'));
  document.addEventListener('click', (e) => {
    if (!(e.target as Element).closest('.save')) closeSaveMenu();
  });
  $('#save-menu').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeSaveMenu();
      saveButton.focus();
    }
  });
  $('#discard').addEventListener('click', discard);
  $('#signout').addEventListener('click', () => {
    if (totalChanges() && !confirm('You have unsaved changes. Sign out anyway?')) return;
    forgetToken();
    location.reload();
  });

  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void runSave('commit');
    }
  });
  window.addEventListener('beforeunload', (e) => {
    if (files.size && totalChanges() > 0) e.preventDefault();
  });

  const form = $<HTMLFormElement>('#connect-form');
  const error = $('#connect-error');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const token = $<HTMLInputElement>('#token').value.trim();
    if (!token) return;
    const button = form.querySelector('button')!;
    button.disabled = true;
    button.textContent = 'Connecting…';
    error.hidden = true;
    try {
      await connect(token);
      storeToken(token, $<HTMLInputElement>('#remember').checked);
      startEditor();
    } catch (err) {
      error.textContent = connectError(err);
      error.hidden = false;
    } finally {
      button.disabled = false;
      button.textContent = 'Open the editor';
    }
  });

  const saved = storedToken();
  if (saved) {
    $('#connect').hidden = true;
    $('#loading').hidden = false;
    connect(saved)
      .then(startEditor)
      .catch((err) => {
        forgetToken();
        $('#connect').hidden = false;
        error.textContent = connectError(err);
        error.hidden = false;
      })
      .finally(() => ($('#loading').hidden = true));
  }
}

init();
