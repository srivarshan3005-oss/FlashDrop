import { h } from './dom';

export interface Command {
  id: string;
  label: string;
  hint?: string;
  run: () => void;
}

let dlg: HTMLDialogElement | null = null;

/** Ctrl/Cmd+K command palette. Type to filter, arrows to move, Enter to run, Escape to close. */
export function openPalette(commands: Command[]) {
  dlg?.remove();
  const input = h('input', { type: 'text', placeholder: 'Type a command…', 'aria-label': 'Command', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'palette-list', autocomplete: 'off' });
  const list = h('ul', { id: 'palette-list', role: 'listbox' });
  const d = h('dialog', { class: 'palette', 'aria-label': 'Command palette' }, input, list);
  dlg = d;
  let shown: Command[] = [];
  let sel = 0;
  const render = () => {
    const q = input.value.trim().toLowerCase();
    shown = commands.filter((c) => !q || c.label.toLowerCase().includes(q) || (c.hint ?? '').toLowerCase().includes(q)).slice(0, 40);
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    list.replaceChildren(...shown.map((c, i) => {
      const b = h('button', { type: 'button', role: 'option', 'aria-selected': String(i === sel), onclick: () => run(c) }, h('span', null, c.label), c.hint ? h('span', { class: 'muted small' }, c.hint) : null);
      return h('li', null, b);
    }));
    if (!shown.length) list.append(h('li', { class: 'muted', style: undefined }, h('p', { class: 'muted small', role: 'status' }, 'No matching command.')));
  };
  const run = (c: Command) => { d.close(); c.run(); };
  input.addEventListener('input', () => { sel = 0; render(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(shown.length - 1, sel + 1); render(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); render(); }
    else if (e.key === 'Enter' && shown[sel]) { e.preventDefault(); run(shown[sel]); }
  });
  d.addEventListener('close', () => d.remove());
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
  document.body.append(d);
  render();
  d.showModal();
  input.focus();
}

export const SHORTCUTS: [string, string][] = [
  ['Ctrl/⌘ + K', 'Open the command palette'], ['?', 'Show this list'], ['Alt + 1…5', 'Home, Send, Receive, History, Settings'],
  ['Alt + L', 'Next layout'], ['Alt + T', 'Switch light/dark'], ['Alt + W', 'Show or hide the live transfers window'],
  ['Alt + D', 'Show or hide connection diagnostics'], ['Ctrl/⌘ + V', 'On Send: paste files or images from the clipboard'],
  ['Window title bar', 'Arrows move, Shift = faster, Shift+Alt+arrows resize, Esc minimises'],
];

export function openShortcuts() {
  const d = h('dialog', { 'aria-label': 'Keyboard shortcuts' }, h('h2', null, 'Keyboard shortcuts'),
    h('table', { class: 'cap' }, h('tbody', null, ...SHORTCUTS.map(([k, v]) => h('tr', null, h('td', null, h('kbd', null, k)), h('td', null, v))))),
    h('div', { class: 'row', style: undefined }, h('button', { class: 'btn', onclick: () => d.close() }, 'Close')));
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
}
