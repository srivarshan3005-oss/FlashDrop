import { h, icon } from './dom';

/**
 * Floating "liquid glass" windows: draggable by the title bar, resizable (native resize handle), minimise/restore,
 * closable. Keyboard: with the title bar focused, arrow keys move (Shift = faster), Shift+Alt+arrows resize,
 * Escape minimises. Focus returns to whatever opened the window when it closes. Positions are clamped to the viewport.
 */
export interface FloatWindow {
  el: HTMLElement;
  readonly isOpen: boolean;
  open(): void;
  close(): void;
  toggle(): void;
}

const all: FloatWindow[] = [];
let z = 70;

export function createWindow(id: string, title: string, body: HTMLElement, at = { right: 24, bottom: 24, w: 340, h: 300 }): FloatWindow {
  const min = h('button', { class: 'btn ghost small icon-btn', 'aria-label': `Minimise ${title}`, title: 'Minimise' }, icon('minus', 16));
  const close = h('button', { class: 'btn ghost small icon-btn', 'aria-label': `Close ${title}`, title: 'Close' }, icon('x', 16));
  const bar = h('div', { class: 'fwin-bar', tabindex: 0, role: 'group', 'aria-label': `${title} window. Arrow keys move it, Shift plus Alt plus arrows resize it, Escape minimises.` }, h('span', { class: 't' }, title), min, close);
  const el = h('section', { class: 'fwin', id, role: 'dialog', 'aria-label': title, hidden: true }, bar, h('div', { class: 'fwin-body' }, body));
  let opener: Element | null = null;
  let placed = false;

  const place = () => {
    if (placed) return;
    placed = true;
    el.style.width = `${Math.min(at.w, window.innerWidth - 16)}px`;
    el.style.height = `${Math.min(at.h, window.innerHeight - 16)}px`;
    el.style.left = `${Math.max(8, window.innerWidth - at.w - at.right)}px`;
    el.style.top = `${Math.max(8, window.innerHeight - at.h - at.bottom)}px`;
  };
  const clamp = () => {
    const r = el.getBoundingClientRect();
    el.style.left = `${Math.max(8 - r.width + 80, Math.min(window.innerWidth - 80, r.left))}px`;
    el.style.top = `${Math.max(0, Math.min(window.innerHeight - 40, r.top))}px`;
  };
  const front = () => { el.style.zIndex = String(++z); };
  el.addEventListener('pointerdown', front);

  function setMin(on: boolean) {
    el.classList.toggle('min', on);
    min.setAttribute('aria-label', `${on ? 'Restore' : 'Minimise'} ${title}`);
    min.title = on ? 'Restore' : 'Minimise';
  }

  // dragging
  let drag: { dx: number; dy: number } | null = null;
  bar.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).closest('button')) return;
    const r = el.getBoundingClientRect();
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    bar.setPointerCapture(e.pointerId);
  });
  bar.addEventListener('pointermove', (e) => {
    if (!drag) return;
    el.style.left = `${e.clientX - drag.dx}px`;
    el.style.top = `${e.clientY - drag.dy}px`;
  });
  const end = () => { drag = null; clamp(); };
  bar.addEventListener('pointerup', end);
  bar.addEventListener('pointercancel', end);

  // keyboard
  bar.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 64 : 16;
    const d: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (e.key === 'Escape') { e.preventDefault(); setMin(true); return; }
    const v = d[e.key];
    if (!v) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    if (e.shiftKey && e.altKey) {
      el.style.width = `${Math.max(256, r.width + v[0] * step)}px`;
      el.style.height = `${Math.max(120, r.height + v[1] * step)}px`;
    } else {
      el.style.left = `${r.left + v[0] * step}px`;
      el.style.top = `${r.top + v[1] * step}px`;
    }
    clamp();
  });

  min.onclick = () => setMin(!el.classList.contains('min'));
  const api: FloatWindow = {
    el,
    get isOpen() { return !el.hidden; },
    open() {
      opener = document.activeElement;
      place();
      el.hidden = false;
      setMin(false);
      front();
      bar.focus();
    },
    close() {
      el.hidden = true;
      (opener as HTMLElement | null)?.focus?.();
    },
    toggle() { if (el.hidden) api.open(); else api.close(); },
  };
  close.onclick = () => api.close();
  window.addEventListener('resize', () => { if (!el.hidden) clamp(); });
  document.body.append(el);
  all.push(api);
  return api;
}
