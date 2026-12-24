// The Fix a MIDI page: open a file, say what's playing, hear and save the repair.
import { INSTRUMENTS, STARTERS } from './presets.js';
import { generate, starterSong, newPart, rng, ringOn } from './engine.js';
import { gauss } from './feel.js';
import { toMidi, rewriteMidi } from './midi.js';
import { readMidi, guessInstrument } from './read.js';
import { fixBand, pedalMoves } from './fix.js';
import { describe } from './report.js';
import { hearTempo, tellTempo } from './tempo.js';
import { FADE_INPUTS, hasFades } from './shape.js';
import { $, esc, options, players, within, on, fileName, save } from './ui.js';

export function fixPage({ player, frame }) {
  let file = null;
  let name = '';
  let part = 0; // the one on show; they're all fixed together
  let set = []; // what the user has said about each part
  let result = [];
  let speed = null; // what tempo it sounds like, if it wasn't played to the file's
  let views = null; // what the player and the picture use, at 480 ticks to a beat
  let after = true;
  let px = 40;
  const want = { amount: 80, grid: 'auto', cc: 64, ccOut: 64, fadeCc: 11 };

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
    part = 0;
    speed = null;
    set = file.parts.map((p) => ({ inst: guessInstrument(p), pedal: true, fades: 1, early: 0 }));
    want.cc = 64;
    run();
  }

  function run() {
    const bar = (file.ppq * 4 * file.meter[0]) / file.meter[1];
    result = fixBand(file.parts.map((p, i) => ({ notes: p.notes, cc: p.cc, fadeCc: want.fadeCc, ...set[i] })), {
      amount: want.amount, pedal: true, grid: want.grid, pedalIn: want.cc, pedalOut: { cc: want.ccOut }, ppq: file.ppq, length: file.length, msPerTick, bar,
    });
    if (result[0].report.free) speed ??= tellTempo(hearTempo(file.parts.map((p, i) => ({ notes: p.notes, drums: !!INSTRUMENTS[set[i].inst].drums })), file), { ...file, where: 'The file' });
    const k = 480 / file.ppq;
    const scale = (list) => list.map((n) => ({ ...n, t: Math.round(n.t * k), d: Math.max(1, Math.round(n.d * k)) }));
    const view = (made) => ({
      song: { bpm: bpm() }, length: Math.max(1, Math.round(file.length * k)), bar: bar * k,
      parts: made.map(({ notes, moves, curve }, i) => ({
        notes: scale(notes), heard: scale(ringOn(notes, moves, file.length)), moves: moves.map((m) => ({ ...m, t: m.t * k })),
        curve: (curve ?? []).map((e) => ({ ...e, t: e.t * k })), sound: INSTRUMENTS[set[i].inst].sound, drums: !!INSTRUMENTS[set[i].inst].drums, mute: false,
      })),
    });
    views = { after: view(result), before: view(file.parts.map((p) => ({ notes: p.notes, moves: pedalMoves(p.cc, want.cc) }))) };
    draw();
  }

  function draw() {
    $('drop').hidden = !!file;
    $('fixer').hidden = !file;
    $('play').disabled = $('export').disabled = !file;
    if (!file) return;
    const mine = set[part];
    $('fPart').value = part;
    $('fInst').value = mine.inst;
    $('fAmount').value = want.amount;
    $('fAmountOut').textContent = want.amount === 0 ? 'off' : `${want.amount}%`;
    $('fPedalBox').hidden = !INSTRUMENTS[mine.inst].pedal;
    $('fPedal').checked = mine.pedal;
    $('fFadesBox').hidden = !hasFades(mine.inst) && mine.inst !== 'guitar';
    $('fFades').value = mine.fades;
    $('fFadesName').textContent = mine.inst === 'guitar' ? 'Strumming' : 'Fades';
    $('fFadeCc').value = want.fadeCc;
    $('fGrid').value = want.grid;
    for (const [id, v] of [['fCc', want.cc], ['fCcOut', want.ccOut], ['fEarly', mine.early]]) if (document.activeElement !== $(id)) $(id).value = v;
    $('hearAfter').setAttribute('aria-pressed', after);
    $('hearBefore').setAttribute('aria-pressed', !after);
    $('fTitle').textContent = name;
    $('fFacts').textContent = `${file.parts[part].notes.length} notes at ${Math.round(bpm())} BPM`;
    $('fReport').innerHTML = tell().map((x) => `<li>${esc(x)}</li>`).join('');
    picture();
  }

  function tell() {
    const out = describe(result[part].report, { count: file.parts[part].notes.length, amount: want.amount });
    if (result[part].report.free) out.splice(1, 0, `${speed.line}${speed.change ? ' Set that in your music software, line the part up with a bar, and save it as MIDI again.' : ''}`);
    if (file.parts.length > 1) out.unshift(`All ${file.parts.length} parts are fixed together, so they stay tight with each other.`);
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
    const mine = now.parts[part];
    const was = views.before.parts[part];
    const all = [...views.after.parts[part].notes, ...was.notes].map((n) => n.p);
    const lo = all.reduce((a, b) => Math.min(a, b)) - 1;
    const hi = all.reduce((a, b) => Math.max(a, b)) + 1;
    const row = 300 / Math.max(18, hi - lo + 1);
    const h = Math.round((hi - lo + 1) * row);
    const s = [];
    for (let t = 0, n = 1; t < length; t += bar, n++) s.push(`<path d="M${x(t)} 0V${h + 46}" stroke="var(--line)" stroke-width="1.5"/><text x="${x(t) + 5}" y="${h + 42}">${n}</text>`);
    const drum = mine.drums;
    const box1 = (n, look) => `<rect x="${x(n.t)}" y="${((hi - n.p) * row).toFixed(1)}" width="${Math.max(3, x(drum ? 40 : n.d))}" height="${Math.max(3, row - 1).toFixed(1)}" rx="1.5" ${look}/>`;
    // Behind the fixed notes, an outline of where each one was
    if (after) for (const n of was.notes) s.push(box1(n, 'fill="none" stroke="var(--soft)" stroke-width="1" opacity=".7"'));
    for (const n of mine.notes) s.push(box1(n, `fill="var(--c${after ? 0 : 5})" opacity="${(0.4 + (n.v / 127) * 0.5).toFixed(2)}"`));
    const m = mine.moves;
    for (let k = 0; k < m.length; k += 2) s.push(`<rect x="${x(m[k].t)}" y="${h + 6}" width="${Math.max(2, x((m[k + 1]?.t ?? length) - m[k].t))}" height="16" rx="2" fill="var(--ink)" opacity=".75"/>`);
    if (m.length) s.push(`<text x="${x(m[0].t) + 6}" y="${h + 19}" style="fill:var(--bg);font-weight:600">Pedal</text>`);
    if (mine.curve.length) {
      // The fades, as a line rising and falling under the notes
      const y = (v) => +(h + 27 - (within(v - 50, 0, 77) / 77) * 26).toFixed(1);
      s.push(`<path d="M${mine.curve.map((e, i) => `${i ? `H${x(e.t)}V` : `${x(e.t)} `}${y(e.v)}`).join('')}" fill="none" stroke="var(--c1)" stroke-width="2"/><text x="6" y="${h + 25}" style="paint-order:stroke;stroke:var(--key);stroke-width:5px">Fades</text>`);
    }
    $('fLane').style.width = `${w}px`;
    $('fRoll').innerHTML = `<svg width="${w}" height="${h + 48}" role="img" aria-label="Notes ${after ? 'after fixing, with outlines of where they were' : 'as they were'}">${s.join('')}</svg>`;
  }

  // A take with the usual troubles: everyone rushing and dragging their own way, a pedal
  // that's never cleared, and strings that just switch on and off
  function example() {
    const r = generate({
      ...starterSong('lateNight'), groove: 'straight', swing: 50, fades: { cc: 11, amount: 0 },
      parts: [newPart('piano', 1, STARTERS.lateNight.parts[0]), newPart('bass', 2), newPart('strings', 3)],
    });
    const rand = rng(8);
    for (const p of r.parts) {
      const slip = new Map();
      for (const n of p.notes) {
        const k = Math.round(n.t / 120);
        if (!slip.has(k)) slip.set(k, Math.round(gauss(rand) * 26));
        n.t = within(n.t + slip.get(k), 0, r.length - n.d);
      }
      p.notes.sort((a, b) => a.t - b.t);
      p.cc = p.inst === 'piano' ? [{ t: 0, cc: 64, v: 127 }] : [];
    }
    open(toMidi(r), 'Sloppy band example');
  }

  const load = async (f) => {
    if (!f) return;
    try { open(new Uint8Array(await f.arrayBuffer()), f.name); } catch (err) {
      $(file ? 'fMsg' : 'dropMsg').textContent = `${f.name}: ${err.message}`;
      $('fMsg').classList.remove('ok');
    }
  };

  $('fInst').innerHTML = players(INSTRUMENTS);
  on('choose', 'click', () => $('file').click());
  on('again', 'click', () => $('file').click());
  on('file', 'change', (e) => { load(e.target.files[0]); e.target.value = ''; });
  on('example', 'click', example);
  on('fPart', 'change', (e) => { part = +e.target.value; draw(); });
  on('fInst', 'change', (e) => { set[part].inst = e.target.value; run(); });
  on('fAmount', 'input', (e) => { want.amount = +e.target.value; run(); });
  on('fPedal', 'change', (e) => { set[part].pedal = e.target.checked; run(); });
  $('fFadeCc').innerHTML = options(FADE_INPUTS.map((f) => [f.cc, `${f.cc}: ${f.name}`]));
  on('fFades', 'change', (e) => { set[part].fades = +e.target.value; run(); });
  on('fFadeCc', 'change', (e) => { want.fadeCc = +e.target.value; run(); });
  on('fEarly', 'input', (e) => { set[part].early = within(Math.round(+e.target.value) || 0, 0, 400); run(); });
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
      const [text, ok] = await save(`${fileName(name)}-fixed.mid`, rewriteMidi(file, new Map(file.parts.map((p, i) => [p, { ...result[i], pedalIn: want.cc }]))));
      $('fMsg').textContent = text;
      $('fMsg').classList.toggle('ok', ok);
    },
  };
}
