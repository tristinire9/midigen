// The Fix a MIDI page: open a file, say what's playing, hear and save the repair.
import { INSTRUMENTS, STARTERS } from './presets.js';
import { generate, starterSong, newPart, rng, ringOn } from './engine.js';
import { gauss } from './feel.js';
import { toMidi, rewriteMidi } from './midi.js';
import { readMidi, guessInstrument } from './read.js';
import { fixPart, pedalMoves } from './fix.js';
import { $, esc, named, options, within, on, fileName, save } from './ui.js';

const GRID_NAMES = { 8: 'eighths', 16: 'sixteenths', 3: 'triplets', 6: 'sixteenth triplets', 32: '32nds', swing: 'swung eighths' };

export function fixPage({ player, frame }) {
  let file = null;
  let name = '';
  let part = null;
  let result = null;
  let views = null; // what the player and the picture use, at 480 ticks to a beat
  let after = true;
  let px = 40;
  const want = { inst: 'piano', amount: 80, pedal: true, grid: 'auto', cc: 64, ccOut: 64 };

  const bpm = () => 6e7 / (file.tempos[0]?.us ?? 500000);
  const msPerTick = (t) => {
    let us = file.tempos[0]?.us ?? 500000;
    for (const m of file.tempos) if (m.t <= t) us = m.us; else break;
    return us / file.ppq / 1000;
  };

  function open(bytes, label) {
    const next = readMidi(bytes); // throws a message worth showing
    file = next;
    name = label.replace(/\.midi?$/i, '');
    $('fPart').innerHTML = options(file.parts.map((p, i) => [i, `${p.name || `Track ${p.track + 1}`}, channel ${p.channel}`]));
    $('fPartBox').hidden = file.parts.length < 2;
    $('fMsg').textContent = '';
    choose(0);
  }

  function choose(i) {
    part = file.parts[i];
    want.inst = guessInstrument(part);
    want.pedal = true;
    want.cc = 64;
    run();
  }

  function run() {
    const bar = (file.ppq * 4 * file.meter[0]) / file.meter[1];
    result = fixPart(part.notes, part.cc, {
      inst: want.inst, amount: want.amount, pedal: want.pedal, grid: want.grid, pedalIn: want.cc, pedalOut: { cc: want.ccOut },
      ppq: file.ppq, length: file.length, msPerTick, bar,
    });
    const k = 480 / file.ppq;
    const scale = (list) => list.map((n) => ({ ...n, t: Math.round(n.t * k), d: Math.max(1, Math.round(n.d * k)) }));
    const view = (notes, moves) => ({
      song: { bpm: bpm() }, length: Math.max(1, Math.round(file.length * k)),
      parts: [{ notes: scale(notes), heard: scale(ringOn(notes, moves, file.length)), sound: INSTRUMENTS[want.inst].sound, drums: !!INSTRUMENTS[want.inst].drums, mute: false }],
      moves: moves.map((m) => ({ ...m, t: m.t * k })), bar: bar * k,
    });
    views = { after: view(result.notes, result.moves), before: view(part.notes, pedalMoves(part.cc, want.cc)) };
    draw();
  }

  function draw() {
    const pedals = INSTRUMENTS[want.inst].pedal;
    $('drop').hidden = !!file;
    $('fixer').hidden = !file;
    $('play').disabled = $('export').disabled = !file;
    if (!file) return;
    $('fInst').value = want.inst;
    $('fAmount').value = want.amount;
    $('fAmountOut').textContent = want.amount === 0 ? 'off' : `${want.amount}%`;
    $('fPedalBox').hidden = !pedals;
    $('fPedal').checked = want.pedal;
    $('fGrid').value = want.grid;
    for (const [id, v] of [['fCc', want.cc], ['fCcOut', want.ccOut]]) if (document.activeElement !== $(id)) $(id).value = v;
    $('hearAfter').setAttribute('aria-pressed', after);
    $('hearBefore').setAttribute('aria-pressed', !after);
    $('fTitle').textContent = name;
    $('fFacts').textContent = `${part.notes.length} notes at ${Math.round(bpm())} BPM`;
    $('fReport').innerHTML = tell().map((x) => `<li>${esc(x)}</li>`).join('');
    picture();
  }

  function tell() {
    const r = result.report;
    const out = [];
    if (r.free) out.push('This wasn’t played to the tempo in the file, so the timing is left alone. Pick what the notes line up to in Fine-tune to fix it anyway.');
    else if (want.amount) {
      out.push(r.stiff ? 'This was exactly on the grid, so it’s been given a player’s timing.'
        : `Timing: ${r.moved} of ${part.notes.length} notes moved. Typical distance from the beat went from ${Math.round(r.before)} to ${Math.round(r.after)} ms.`);
      if (!r.stiff) out.push(`Notes line up to ${GRID_NAMES[r.grid.id]}, and the player’s lean and drift are kept.`);
    }
    if (r.doubles) out.push(`${r.doubles} accidental double hit${r.doubles > 1 ? 's' : ''} removed.`);
    const p = r.pedal;
    if (p) {
      const did = [p.added && 'there was none, so it’s been played in to follow the chords', p.muddy && `${p.muddy} change${p.muddy > 1 ? 's' : ''} added where chords ran together`,
        p.retimed && `${p.retimed} badly timed change${p.retimed > 1 ? 's' : ''} moved`, p.jitter && `${p.jitter} flutter${p.jitter > 1 ? 's' : ''} removed`, p.stuck && 'no longer left down at the end'].filter(Boolean);
      out.push(`Pedal: ${did.length ? did.join('; ') : 'already clean'}.`);
    }
    if (!file.hasTempo) out.push('The file has no tempo, so 120 BPM is assumed.');
    else if (file.tempos.some((t) => t.us !== file.tempos[0].us)) out.push('The tempo changes in this file are kept, but playback here stays at the first one.');
    return out;
  }

  function picture() {
    const box = $('fScroll');
    if (!box.clientWidth) return;
    const { length, bar } = views.after;
    px = Math.max((box.clientWidth - 48) / (length / 480), 34);
    const w = Math.floor((length / 480) * px);
    const x = (t) => +((t / 480) * px).toFixed(1);
    const now = after ? views.after : views.before;
    const all = [...views.after.parts[0].notes, ...views.before.parts[0].notes].map((n) => n.p);
    const lo = all.reduce((a, b) => Math.min(a, b)) - 1;
    const hi = all.reduce((a, b) => Math.max(a, b)) + 1;
    const row = 300 / Math.max(18, hi - lo + 1);
    const h = Math.round((hi - lo + 1) * row);
    const s = [];
    for (let t = 0, n = 1; t < length; t += bar, n++) s.push(`<path d="M${x(t)} 0V${h + 46}" stroke="var(--line)" stroke-width="1.5"/><text x="${x(t) + 5}" y="${h + 42}">${n}</text>`);
    const drum = now.parts[0].drums;
    const box1 = (n, look) => `<rect x="${x(n.t)}" y="${((hi - n.p) * row).toFixed(1)}" width="${Math.max(3, x(drum ? 40 : n.d))}" height="${Math.max(3, row - 1).toFixed(1)}" rx="1.5" ${look}/>`;
    // Behind the fixed notes, an outline of where each one was
    if (after) for (const n of views.before.parts[0].notes) s.push(box1(n, 'fill="none" stroke="var(--soft)" stroke-width="1" opacity=".7"'));
    for (const n of now.parts[0].notes) s.push(box1(n, `fill="var(--c${after ? 0 : 5})" opacity="${(0.4 + (n.v / 127) * 0.5).toFixed(2)}"`));
    const m = now.moves;
    for (let k = 0; k < m.length; k += 2) s.push(`<rect x="${x(m[k].t)}" y="${h + 6}" width="${Math.max(2, x((m[k + 1]?.t ?? length) - m[k].t))}" height="16" rx="2" fill="var(--ink)" opacity=".75"/>`);
    if (m.length) s.push(`<text x="${x(m[0].t) + 6}" y="${h + 19}" style="fill:var(--bg);font-weight:600">Pedal</text>`);
    $('fLane').style.width = `${w}px`;
    $('fRoll').innerHTML = `<svg width="${w}" height="${h + 48}" role="img" aria-label="Notes ${after ? 'after fixing, with outlines of where they were' : 'as they were'}">${s.join('')}</svg>`;
  }

  // A take with the usual troubles: rushed and dragged chords, and a pedal that's never cleared
  function example() {
    const r = generate({ ...starterSong('lateNight'), groove: 'straight', swing: 50, parts: [newPart('piano', 1, STARTERS.lateNight.parts[0])] });
    const rand = rng(8);
    const slip = new Map();
    const p = r.parts[0];
    for (const n of p.notes) {
      const k = Math.round(n.t / 120);
      if (!slip.has(k)) slip.set(k, Math.round(gauss(rand) * 26));
      n.t = within(n.t + slip.get(k), 0, r.length - n.d);
    }
    p.notes.sort((a, b) => a.t - b.t);
    p.cc = [{ t: 0, cc: 64, v: 127 }];
    open(toMidi(r), 'Sloppy piano example');
  }

  const load = async (f) => {
    if (!f) return;
    try { open(new Uint8Array(await f.arrayBuffer()), f.name); } catch (err) {
      $(file ? 'fMsg' : 'dropMsg').textContent = `${f.name}: ${err.message}`;
      $('fMsg').classList.remove('ok');
    }
  };

  $('fInst').innerHTML = named(INSTRUMENTS);
  on('choose', 'click', () => $('file').click());
  on('again', 'click', () => $('file').click());
  on('file', 'change', (e) => { load(e.target.files[0]); e.target.value = ''; });
  on('example', 'click', example);
  on('fPart', 'change', (e) => choose(+e.target.value));
  on('fInst', 'change', (e) => { want.inst = e.target.value; run(); });
  on('fAmount', 'input', (e) => { want.amount = +e.target.value; run(); });
  on('fPedal', 'change', (e) => { want.pedal = e.target.checked; run(); });
  on('fGrid', 'change', (e) => { want.grid = e.target.value; run(); });
  for (const [id, k] of [['fCc', 'cc'], ['fCcOut', 'ccOut']]) {
    on(id, 'input', (e) => { const v = Number(e.target.value); if (e.target.value !== '' && Number.isInteger(v) && v >= 0 && v < 120) { want[k] = v; run(); } });
  }
  on('hearAfter', 'click', () => { after = true; draw(); });
  on('hearBefore', 'click', () => { after = false; draw(); });
  on('fRoll', 'click', (e) => { player.seek(Math.floor(within(((e.clientX - $('fRoll').getBoundingClientRect().left) / px) * 480, 0, views.after.length - 1))); frame(); });
  const zone = $('fix');
  // Dropping a file anywhere else mustn't make the window leave the app
  for (const type of ['dragover', 'drop']) addEventListener(type, (e) => e.preventDefault());
  zone.addEventListener('dragover', () => zone.classList.add('over'));
  zone.addEventListener('dragleave', (e) => { if (!zone.contains(e.relatedTarget)) zone.classList.remove('over'); });
  zone.addEventListener('drop', (e) => { zone.classList.remove('over'); load(e.dataTransfer.files[0]); });
  const watch = new ResizeObserver(() => { if (file) picture(); });
  watch.observe($('fScroll'));

  return {
    show: draw,
    playing: () => views?.[after ? 'after' : 'before'] ?? null,
    frame() {
      const at = (player.tick / 480) * px;
      $('fHead').style.transform = `translateX(${at}px)`;
      const box = $('fScroll');
      if (player.playing && (at < box.scrollLeft || at > box.scrollLeft + box.clientWidth * 0.85)) box.scrollLeft = at - 30;
    },
    async save() {
      if (!file) return;
      const [text, ok] = await save(`${fileName(name)}-fixed.mid`, rewriteMidi(file, part, { notes: result.notes, cc: result.cc }, want.cc));
      $('fMsg').textContent = text;
      $('fMsg').classList.toggle('ok', ok);
    },
  };
}
