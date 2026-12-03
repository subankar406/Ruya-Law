/**
 * A styled dropdown that replaces the native <select> in the /edit panel.
 *
 * A button shows the current choice; its list opens in a floating popover
 * attached to <body>, so it is never clipped by scrolling panels. Keyboard:
 * Enter/Space/↓ open, ↑/↓ move, Enter picks, Escape closes, typing jumps to
 * the first option starting with that letter.
 */

export interface SelectOption {
  value: string;
  label: string;
  /** Options with the same group are listed under that heading. */
  group?: string;
  /** A colour dot shown before the label. */
  swatch?: string;
  /** Small text after the label (e.g. a "changed" dot). */
  badge?: string;
}

export interface CustomSelect {
  el: HTMLElement;
  value: string;
  /** Replace the options (keeps the value if it still exists). */
  setOptions(options: SelectOption[]): void;
}

let open: { close: () => void } | null = null;

export function customSelect(opts: {
  options: SelectOption[];
  value: string;
  label: string;
  onChange: (value: string) => void;
  class?: string;
}): CustomSelect {
  let options = opts.options;
  let value = opts.value;
  const listId = `cs-${Math.random().toString(36).slice(2, 8)}`;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = `cs${opts.class ? ` ${opts.class}` : ''}`;
  button.setAttribute('aria-haspopup', 'listbox');
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-label', opts.label);

  const swatch = (color?: string) => {
    if (!color) return null;
    const dot = document.createElement('span');
    dot.className = 'cs__swatch';
    dot.style.background = color;
    return dot;
  };

  const drawButton = () => {
    const current = options.find((o) => o.value === value) ?? options[0];
    const text = document.createElement('span');
    text.className = 'cs__value';
    text.textContent = current?.label ?? '';
    const chevron = document.createElement('span');
    chevron.className = 'cs__chevron';
    chevron.setAttribute('aria-hidden', 'true');
    button.replaceChildren(...[swatch(current?.swatch), text, current?.badge ? badgeEl(current.badge) : null, chevron].filter(Boolean) as Node[]);
  };

  const badgeEl = (text: string) => {
    const b = document.createElement('span');
    b.className = 'cs__badge';
    b.textContent = text;
    return b;
  };

  const close = (refocus = false) => {
    document.getElementById(listId)?.remove();
    button.setAttribute('aria-expanded', 'false');
    button.removeAttribute('aria-activedescendant');
    if (open?.close === closeRef) open = null;
    window.removeEventListener('resize', onDismiss);
    document.removeEventListener('scroll', onScroll, true);
    document.removeEventListener('pointerdown', onOutside, true);
    if (refocus) button.focus();
  };
  const closeRef = () => close();
  const onDismiss = () => close();
  const onScroll = (e: Event) => {
    if (!(e.target instanceof Node && document.getElementById(listId)?.contains(e.target))) close();
  };
  const onOutside = (e: PointerEvent) => {
    const list = document.getElementById(listId);
    if (!button.contains(e.target as Node) && !list?.contains(e.target as Node)) close();
  };

  const pick = (v: string) => {
    close(true);
    if (v === value) return;
    value = v;
    drawButton();
    opts.onChange(v);
  };

  const openList = () => {
    open?.close();
    const list = document.createElement('div');
    list.id = listId;
    list.className = 'cs-list';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', opts.label);

    let lastGroup: string | undefined;
    options.forEach((o, i) => {
      if (o.group && o.group !== lastGroup) {
        const g = document.createElement('div');
        g.className = 'cs-list__group';
        g.textContent = o.group;
        list.append(g);
      }
      lastGroup = o.group;
      const item = document.createElement('div');
      item.id = `${listId}-${i}`;
      item.className = 'cs-list__item';
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(o.value === value));
      item.dataset.value = o.value;
      const label = document.createElement('span');
      label.className = 'cs-list__label';
      label.textContent = o.label;
      const check = document.createElement('span');
      check.className = 'cs-list__check';
      check.setAttribute('aria-hidden', 'true');
      item.append(...[swatch(o.swatch), label, o.badge ? badgeEl(o.badge) : null, check].filter(Boolean) as Node[]);
      item.addEventListener('pointerdown', (e) => e.preventDefault());
      item.addEventListener('click', () => pick(o.value));
      item.addEventListener('pointermove', () => setActive(i));
      list.append(item);
    });

    document.body.append(list);
    const r = button.getBoundingClientRect();
    const width = Math.max(r.width, 180);
    list.style.minWidth = `${width}px`;
    const below = window.innerHeight - r.bottom - 8;
    const above = r.top - 8;
    const h = Math.min(list.scrollHeight, 320);
    if (below < h && above > below) {
      list.style.bottom = `${window.innerHeight - r.top + 4}px`;
      list.style.maxHeight = `${Math.min(320, above)}px`;
    } else {
      list.style.top = `${r.bottom + 4}px`;
      list.style.maxHeight = `${Math.min(320, below)}px`;
    }
    list.style.left = `${Math.min(r.left, window.innerWidth - width - 8)}px`;

    button.setAttribute('aria-expanded', 'true');
    button.setAttribute('aria-controls', listId);
    open = { close: closeRef };
    window.addEventListener('resize', onDismiss);
    document.addEventListener('scroll', onScroll, true);
    document.addEventListener('pointerdown', onOutside, true);
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
  };

  let active = 0;
  const setActive = (i: number) => {
    active = Math.max(0, Math.min(options.length - 1, i));
    const list = document.getElementById(listId);
    if (!list) return;
    list.querySelectorAll('.cs-list__item').forEach((el, j) => el.classList.toggle('is-active', j === active));
    const el = document.getElementById(`${listId}-${active}`);
    el?.scrollIntoView({ block: 'nearest' });
    button.setAttribute('aria-activedescendant', `${listId}-${active}`);
  };

  button.addEventListener('click', () => (button.getAttribute('aria-expanded') === 'true' ? close() : openList()));
  button.addEventListener('keydown', (e) => {
    const isOpen = button.getAttribute('aria-expanded') === 'true';
    if (!isOpen) {
      if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(e.key)) {
        e.preventDefault();
        openList();
      }
      return;
    }
    if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.preventDefault();
      close(e.key === 'Escape');
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive(active + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive(active - 1);
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      setActive(e.key === 'Home' ? 0 : options.length - 1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick(options[active].value);
    } else if (e.key.length === 1) {
      const k = e.key.toLowerCase();
      const i = options.findIndex((o, j) => j > active && o.label.toLowerCase().startsWith(k));
      const wrap = i >= 0 ? i : options.findIndex((o) => o.label.toLowerCase().startsWith(k));
      if (wrap >= 0) setActive(wrap);
    }
  });

  drawButton();

  return {
    el: button,
    get value() {
      return value;
    },
    set value(v: string) {
      value = v;
      drawButton();
    },
    setOptions(next: SelectOption[]) {
      options = next;
      if (!options.some((o) => o.value === value)) value = options[0]?.value ?? '';
      drawButton();
    },
  };
}
