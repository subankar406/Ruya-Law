/**
 * The /edit panel. Loads the page content JSON from GitHub, renders it as a
 * form, and commits edits (plus any replaced images) back in one commit.
 * Cloudflare rebuilds the site from that commit automatically.
 */
import { GitHub, GitHubError, REPO, type FileChange } from './github';
import { Preview, selKey, type Inspect, type Selection } from './preview';
import { customSelect, type CustomSelect } from './select';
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

/** Where older versions kept a GitHub access key in the browser; cleared on load. */
const OLD_TOKEN_KEY = 'ruya-law-editor-token';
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
/** The element selected on the page; the side panel shows its inspector instead of a section form. */
let selection: Inspect | null = null;
let pageSelect: CustomSelect;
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
  // In a section form, point at the element on the page while its field is being edited.
  input.addEventListener('focus', () => {
    if (!selection && key === fileKey(page, lang)) preview?.setSelected({ kind: 'text', path }, true);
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
  const sample = h('div', { class: 'title-ed__preview', 'aria-hidden': 'true' });

  const mark = () =>
    wrap.classList.toggle('is-changed', JSON.stringify(getAt(file(key).original, path)) !== JSON.stringify(parts));

  const drawPreview = () => {
    sample.replaceChildren(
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
    const update = () => {
      parts[i] = select.value === 'plain' ? input.value : { text: input.value, tone: select.value };
      drawPreview();
      mark();
      afterEdit();
    };
    const select = customSelect({
      label: `Part ${i + 1} colour`,
      value: tone,
      options: [
        { value: 'plain', label: 'Normal', swatch: colors.ink },
        { value: 'primary', label: 'Brand', swatch: colors.navy },
        { value: 'muted', label: 'Soft grey', swatch: colors.soft },
      ],
      onChange: update,
    });
    input.addEventListener('input', update);
    input.addEventListener('focus', () => {
      if (!selection) preview?.setSelected({ kind: 'title', path }, true);
    });
    rows.append(
      h(
        'div',
        { class: 'title-ed__row' },
        input,
        select.el,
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
    sample,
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

/** One brand colour: chip with a picker, name, where it's used, hex code and reset. */
function colorRow(c: (typeof COLORS)[number], role?: string): HTMLElement {
  const key = fileKey(page, 'settings');
  const colors = (file(key).data as JsonObject).colors as Record<string, string>;
  const original = (file(key).original as JsonObject).colors as Record<string, string>;
  const id = nextId();
  const card = h('div', { class: 'swatch' });
  const picker = h('input', { type: 'color', id, 'aria-label': `${c.name} colour` });
  const hex = h('input', { type: 'text', class: 'swatch__hex', 'aria-label': `${c.name} hex code`, spellcheck: 'false', maxlength: 7 });
  const reset = h('button', { type: 'button', class: 'link-btn', title: `Back to the default (${c.default})` }, 'Default');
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
    h('div', { class: 'swatch__info' }, role && h('span', { class: 'swatch__role' }, role), h('strong', {}, c.name), h('small', {}, c.use)),
    h('div', { class: 'swatch__edit' }, hex, reset),
  );
  sync();
  return card;
}

function renderColors(): HTMLElement {
  const colors = (file(fileKey(page, 'settings')).data as JsonObject).colors as Record<string, string>;
  return h(
    'div',
    { class: 'stack' },
    h('p', { class: 'note' }, 'Colours change on the page as you pick them. Tip: click anything on the page to see just the colours it uses.'),
    h('div', { class: 'swatches' }, ...COLORS.map((c) => colorRow(c))),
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

/** A photo: thumbnail (drop a file on it), name, Replace and Undo. */
function imageCard(img: (typeof IMAGES)[number], opts: { large?: boolean } = {}): HTMLElement {
  const images = (file(fileKey(page, 'settings')).data as JsonObject).images as Record<string, string>;
  const pending = uploads.get(`${page}/${img.key}`);
  const thumb = h('div', { class: 'img-card__thumb', title: 'Drop a new photo here' });
  const pic = h('img', { src: imageSrc(img.key), alt: '', loading: 'lazy' });
  pic.addEventListener('error', () => {
    // Photos committed but not pushed yet exist only on the drafts branch.
    const fallback = `https://raw.githubusercontent.com/${REPO.owner}/${REPO.name}/${REPO.drafts}/public${images[img.key]}`;
    if (images[img.key].startsWith('/images/uploads/') && pic.src !== fallback) pic.src = fallback;
    else thumb.replaceChildren(h('span', { class: 'img-card__empty' }, 'No photo yet'));
  });
  thumb.append(pic);
  thumb.addEventListener('dragover', (e) => {
    e.preventDefault();
    thumb.classList.add('is-drop');
  });
  thumb.addEventListener('dragleave', () => thumb.classList.remove('is-drop'));
  thumb.addEventListener('drop', (e) => {
    e.preventDefault();
    thumb.classList.remove('is-drop');
    const chosen = e.dataTransfer?.files?.[0];
    if (chosen && chosen.type.startsWith('image/')) void replaceImage(img.key, chosen);
  });

  const fileInput = h('input', { type: 'file', accept: IMAGE_TYPES, class: 'sr-only' });
  fileInput.addEventListener('change', () => {
    const chosen = fileInput.files?.[0];
    if (chosen) void replaceImage(img.key, chosen);
  });

  return h(
    'figure',
    { class: `img-card${opts.large ? ' img-card--large' : ''}${pending ? ' is-changed' : ''}` },
    thumb,
    h('figcaption', {},
      !opts.large && h('strong', {}, img.label),
      h('small', {}, pending ? 'New photo, not saved yet' : images[img.key].split('/').pop() ?? ''),
    ),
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
}

function renderImages(): HTMLElement {
  return h(
    'div',
    { class: 'stack' },
    h('p', { class: 'note' }, 'Large photos are resized automatically. Use a portrait (tall) photo for the hero and lawyer photo, and a square image for practice areas. Tip: click a photo on the page to select it, or double-click it to replace it.'),
    h('div', { class: 'images' }, ...IMAGES.map((img) => imageCard(img))),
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
  panel.classList.toggle('is-inspector', !!selection);
  if (selection) {
    panel.append(renderInspector(selection));
    return;
  }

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

/* ------------------------------------------------------------ inspector */

/** The section an element belongs to (a photo: the section it appears in). */
function sectionOf(sel: Selection): string {
  if (sel.kind !== 'image') return String(sel.path[0]);
  const alt = IMAGES.find((i) => i.key === sel.key)?.alt;
  return alt ? alt.split('.')[0] : sel.key.startsWith('practice') ? 'practice' : 'images';
}

/** Short name for an element: its tag on the page and the inspector title. */
function selLabel(sel: Selection): string {
  if (sel.kind === 'image') return IMAGES.find((i) => i.key === sel.key)?.label ?? 'Photo';
  if (sel.kind === 'title') return 'Heading';
  const last = sel.path[sel.path.length - 1];
  if (typeof last !== 'number') return labelFor(String(last));
  const list = sel.path.slice(0, -1);
  return `${labelFor(String(list[list.length - 1]))} · ${itemLabel(pathKey(list))} ${last + 1}`;
}

const KIND_ICON: Record<Selection['kind'], string> = { text: 'T', title: 'H', image: '▣' };

function renderInspector(info: Inspect): HTMLElement {
  const sel = info.sel;
  const copyKey = fileKey(page, lang);
  const settingsKey = fileKey(page, 'settings');
  const section = SECTIONS.find((s) => s.id === sectionOf(sel));

  // Breadcrumb: section › list item (e.g. FAQ › Question 3).
  const crumbs = [section?.label ?? 'Page'];
  let itemPath: Path | null = null;
  const selPath: Path = sel.kind === 'image' ? [] : sel.path;
  if (sel.kind !== 'image') {
    const i = sel.path.findIndex((p, j) => typeof p === 'number' && j < sel.path.length - 1);
    if (i > 0) {
      itemPath = sel.path.slice(0, i + 1);
      crumbs.push(`${itemLabel(pathKey(sel.path.slice(0, i)))} ${(sel.path[i] as number) + 1}`);
    }
  }

  const group = (title: string, ...children: Child[]) =>
    h('section', { class: 'insp__group' }, h('h2', { class: 'insp__label' }, title), ...children);

  const out = h(
    'div',
    { class: 'insp' },
    h('header', { class: 'insp__head' },
      h('span', { class: `insp__icon insp__icon--${sel.kind}`, 'aria-hidden': 'true' }, KIND_ICON[sel.kind]),
      h('div', { class: 'insp__titles' }, h('p', { class: 'insp__crumb' }, crumbs.join(' › ')), h('h1', {}, selLabel(sel))),
      h('button', { type: 'button', class: 'icon-btn insp__close', title: 'Deselect (Esc)', 'aria-label': 'Deselect', onclick: clearSelection }, '×'),
    ),
  );

  // Content
  if (sel.kind === 'text') out.append(group('Content', textField(copyKey, sel.path, 'Text')));
  else if (sel.kind === 'title') out.append(group('Content', titleField(copyKey, sel.path, 'Heading')));
  else {
    const def = IMAGES.find((i) => i.key === sel.key)!;
    out.append(
      group('Image',
        imageCard(def, { large: true }),
        h('p', { class: 'f__hint' }, `${def.shape}. Large photos are resized automatically. Drop a file on the preview, or double-click the photo on the page.`),
        def.alt && textField(copyKey, def.alt.split('.'), 'Description (read by screen readers)'),
      ),
    );
  }

  // Colours this element is drawn with
  const rows = info.colors
    .map(({ role, key }) => {
      const c = COLORS.find((x) => x.key === key);
      return c && colorRow(c, role);
    })
    .filter(Boolean) as HTMLElement[];
  if (rows.length)
    out.append(group('Colours', h('div', { class: 'swatches' }, ...rows), h('p', { class: 'f__hint' }, 'These are brand colours: a change applies everywhere the colour is used.')));
  else if (sel.kind !== 'image')
    out.append(group('Colours', h('p', { class: 'f__hint' }, 'This element’s colour is part of the design, not a brand colour. '), h('button', { type: 'button', class: 'link-btn', onclick: () => openSection('colors') }, 'See all brand colours →')));

  // Link
  if (info.link) {
    const value = ((file(settingsKey).data as JsonObject).firm as JsonObject)[info.link];
    out.append(group('Link', renderValue(settingsKey, ['firm', info.link], value, labelFor(info.link)), h('p', { class: 'f__hint' }, 'Where this goes when clicked. Applies to the whole site.')));
  }

  // The rest of the same list item (e.g. the answer, when a question is selected)
  if (itemPath) {
    const item = getAt(file(copyKey).data, itemPath) as JsonObject;
    const others = Object.entries(item)
      .filter(([k]) => k !== selPath[itemPath!.length])
      .map(([k, v]) => renderValue(copyKey, [...itemPath!, k], v, labelFor(k)));
    if (others.some(Boolean)) out.append(group(`More in ${crumbs[crumbs.length - 1]}`, ...others));
  }

  if (section)
    out.append(
      h('div', { class: 'insp__foot' },
        h('button', { type: 'button', class: 'btn btn--small', onclick: () => openSection(section.id) }, `Edit all of “${section.label}”`),
      ),
    );
  return out;
}

function clearSelection() {
  if (!selection) return;
  selection = null;
  preview?.setSelected(null);
  renderPanel();
  refreshChrome();
}

/** Show a section's form in the side panel (from the Navigator), scrolling the page to it. */
function openSection(id: string) {
  selection = null;
  preview?.setSelected(null);
  sectionId = id;
  renderPanel();
  refreshChrome();
  $('#panel').scrollTop = 0;
  const anchor = SECTIONS.find((s) => s.id === id)?.anchor;
  if (anchor) preview?.scrollTo(anchor);
}

/** Left column: every section, grouped, with a dot on the ones with unsaved changes. */
function renderNav() {
  const nav = $('#nav');
  const focused = (document.activeElement as HTMLElement | null)?.dataset.section;
  nav.replaceChildren(
    ...Object.entries(GROUPS).map(([group, label]) =>
      h('div', { class: 'navi__group' },
        h('p', { class: 'navi__label' }, label),
        ...SECTIONS.filter((s) => s.group === group).map((s) => {
          const changed = sectionHasChanges(s);
          return h('button', {
            type: 'button',
            class: `navi__item${s.id === sectionId ? ' is-current' : ''}`,
            'data-section': s.id,
            'aria-current': s.id === sectionId && !selection ? 'true' : undefined,
            onclick: () => openSection(s.id),
          },
            h('span', { class: `navi__icon navi__icon--${s.kind}`, 'aria-hidden': 'true' }),
            h('span', { class: 'navi__text' }, s.label),
            changed && h('span', { class: 'navi__dot', title: 'Unsaved changes' }),
          );
        }),
      ),
    ),
  );
  if (focused) nav.querySelector<HTMLElement>(`[data-section="${focused}"]`)?.focus();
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

  pageSelect.setOptions(PAGES.map((p) => ({ value: p.id, label: p.label, badge: pageHasChanges(p.id) ? '•' : undefined })));
  renderNav();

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
  if (err instanceof GitHubError && err.status === 401) return 'Your session has ended. Reload the page and sign in again (unsaved edits will be lost).';
  if (err instanceof GitHubError && (err.status === 403 || err.status === 404))
    return `The site’s GitHub access key can’t write to the site. Ask your developer to give it “Contents: Read and write” permission on the ${REPO.name} repository.`;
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

/** Signs in with the shared editor password; the server sets a session cookie. */
async function signIn(password: string, remember: boolean): Promise<void> {
  let res: Response;
  try {
    res = await fetch('/api/edit/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password, remember }),
    });
  } catch {
    throw new ConnectError('Couldn’t reach the site. Check your internet connection and try again.');
  }
  if (res.ok) return;
  let message = 'Couldn’t sign in. Try again.';
  try {
    message = (await res.json()).message ?? message;
  } catch {
    /* keep the default */
  }
  throw new ConnectError(message);
}

async function hasSession(): Promise<boolean> {
  try {
    return (await fetch('/api/edit/session', { credentials: 'same-origin', cache: 'no-store' })).ok;
  } catch {
    return false;
  }
}

function forgetOldToken() {
  try {
    localStorage.removeItem(OLD_TOKEN_KEY);
    sessionStorage.removeItem(OLD_TOKEN_KEY);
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

async function connect(): Promise<void> {
  const client = new GitHub();
  const repo = `${REPO.owner}/${REPO.name}`;
  const cantSee = `The site’s GitHub access key can’t see the ${repo} repository. Ask your developer to check it.`;
  await step(() => client.checkAccess(), { 403: cantSee, 404: cantSee });
  // Edit on the drafts branch, so committed-but-not-pushed changes carry over between visits.
  await step(() => client.syncDrafts(), {
    403: `The site’s GitHub access key can read ${repo} but can’t save to it. Ask your developer to set its Contents permission to “Read and write”.`,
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
    if (err.status === 401) return 'Your session has ended. Sign in again.';
    if (err.status === 403 || err.status === 404) return `The site’s GitHub access key can’t see the ${REPO.owner}/${REPO.name} repository. Ask your developer to check it.`;
    return err.message;
  }
  return 'Couldn’t reach the site. Check your internet connection and try again.';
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
    select: (info) => {
      const same = selection && selKey(selection.sel) === selKey(info.sel);
      selection = info;
      if (same) return;
      const section = sectionOf(info.sel);
      if (SECTIONS.some((s) => s.id === section)) sectionId = section;
      renderPanel();
      refreshChrome();
      $('#panel').scrollTop = 0;
    },
    deselect: () => {
      if (!selection) return;
      selection = null;
      renderPanel();
      refreshChrome();
    },
    label: selLabel,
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
  renderPanel();
  refreshChrome();
}

function init() {
  if (/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) $('#reset-key').textContent = '⌥ Option';
  pageSelect = customSelect({
    label: 'Page',
    value: page,
    options: PAGES.map((p) => ({ value: p.id, label: p.label })),
    onChange: (v) => {
      page = v as PageId;
      selection = null;
      renderPanel();
      refreshChrome();
      preview.load(previewUrl());
    },
  });
  const pageWrap = $('#page-wrap');
  pageWrap.append(pageSelect.el);

  // One page and one language: hide the switchers instead of showing a single option.
  pageWrap.hidden = PAGES.length < 2;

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
    void fetch('/api/edit/logout', { method: 'POST', credentials: 'same-origin' }).finally(() => location.reload());
  });

  document.addEventListener('keydown', (e) => {
    // Escape outside a field (and not closing a dropdown) deselects the element.
    if (e.key === 'Escape' && !e.defaultPrevented && selection && !(e.target as Element).closest('input, textarea, .save')) {
      clearSelection();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void runSave('commit');
    }
  });
  window.addEventListener('beforeunload', (e) => {
    if (files.size && totalChanges() > 0) e.preventDefault();
  });

  const form = $<HTMLFormElement>('#connect-form');
  const passwordInput = $<HTMLInputElement>('#password');
  const pwToggle = $<HTMLButtonElement>('#pw-toggle');
  pwToggle.addEventListener('click', () => {
    const show = passwordInput.type === 'password';
    passwordInput.type = show ? 'text' : 'password';
    pwToggle.setAttribute('aria-pressed', String(show));
    pwToggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    // Keep typing where it was.
    const end = passwordInput.value.length;
    passwordInput.focus();
    passwordInput.setSelectionRange(end, end);
  });
  const error = $('#connect-error');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const password = $<HTMLInputElement>('#password').value;
    if (!password) return;
    const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    button.disabled = true;
    button.textContent = 'Connecting…';
    error.hidden = true;
    try {
      await signIn(password, $<HTMLInputElement>('#remember').checked);
      await connect();
      startEditor();
    } catch (err) {
      error.textContent = connectError(err);
      error.hidden = false;
    } finally {
      button.disabled = false;
      button.textContent = 'Open the editor';
    }
  });

  forgetOldToken();
  // Already signed in on this device: open the editor straight away.
  $('#connect').hidden = true;
  $('#loading').hidden = false;
  hasSession()
    .then(async (signedIn) => {
      if (!signedIn) {
        $('#connect').hidden = false;
        $<HTMLInputElement>('#password').focus();
        return;
      }
      await connect();
      startEditor();
    })
    .catch((err) => {
      $('#connect').hidden = false;
      error.textContent = connectError(err);
      error.hidden = false;
    })
    .finally(() => ($('#loading').hidden = true));
}

init();
