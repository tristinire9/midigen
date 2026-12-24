// Small helpers both pages share.
export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const options = (list) => list.map(([v, n]) => `<option value="${esc(v)}">${esc(n)}</option>`).join('');
export const named = (table) => options(Object.entries(table).map(([k, v]) => [k, v.name]));
/** Instruments, listed by family. ids: only these. */
export const players = (table, ids = Object.keys(table)) => {
  const of = (family) => options(ids.filter((id) => table[id].family === family).map((id) => [id, table[id].name]));
  return `${of(undefined)}<optgroup label="Orchestra">${of('Orchestra')}</optgroup>`;
};
export const within = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
export const on = (id, type, fn) => $(id).addEventListener(type, fn);

// Leaves the page alone when nothing changed: replacing a button between press and
// release would swallow the click
const shown = {};
export const html = (id, code) => { if (shown[id] !== code) $(id).innerHTML = shown[id] = code; };

export const fileName = (s) => s.normalize('NFKD').replace(/[^\w -]/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'midigen';

const desktop = window.__TAURI__?.core; // missing when midigen.html is opened in a browser

/** Saves a file and returns what to tell the person: [message, whether it worked]. */
export async function save(name, data) {
  if (desktop) {
    try {
      const saved = await desktop.invoke('save_file', { name, data: Array.from(data) });
      return saved ? [`Saved ${saved}`, true] : ['Not saved', true];
    } catch (err) { return [`Couldn’t save the file: ${err}`, false]; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type: name.endsWith('.zip') ? 'application/zip' : 'audio/midi' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  return [`Saved ${name}`, true];
}
