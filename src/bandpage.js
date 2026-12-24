// The Accompany page: open a MIDI file, and add parts written to go with it.
import { INSTRUMENTS } from './presets.js';
import { generate, starterSong, newPart, ringOn } from './engine.js';
import { toMidi, songFile } from './midi.js';
import { readMidi, guessInstrument } from './read.js';
import { pedalMoves } from './fix.js';
import { listen, chordText, useChords, describeListening } from './listen.js';
import { accompany, linesFor, LINES, MANNERS, FEELINGS, ACCOMPANISTS } from './accompany.js';
import { $, esc, named, options, players, within, on, fileName, save } from './ui.js';

export function bandPage({ player, frame }) {
  let file = null;
  let name = '';
  let insts = [];
  let template = 'all';
  let typed = ''; // chords the user put right
  let heard = null;
  let parts = []; // [{ id, inst, mood, style, line, density, octave, seed, made }]
  let next = 1;
  let view = null; // what the player and the picture use, at 480 ticks to a beat
  let px = 40;

  const bpm = () => 6e7 / (file.tempos[0]?.us ?? 500000);
  const msPerTick = (t) => {
    let us = file.tempos[0]?.us ?? 500000;
    for (const m of file.tempos) if (m.t <= t) us = m.us; else break;
    return us / file.ppq / 1000;
  };
  const say = (text, ok) => { $('bMsg').textContent = text; $('bMsg').classList.toggle('ok', !!ok); };

  function open(bytes, label) {
    const f = readMidi(bytes); // throws a message worth showing
    const kinds = f.parts.map((p) => guessInstrument(p));
    if (kinds.every((k) => k === 'drums')) throw new Error('This file only has drums, so there are no chords to follow');
    file = f;
    insts = kinds;
    name = label.replace(/\.midi?$/i, '');
    typed = '';
    const tuned = file.parts.map((p, i) => [i, `${p.name || INSTRUMENTS[insts[i]].name}, channel ${p.channel}`]).filter(([i]) => insts[i] !== 'drums');
    template = tuned.length > 1 ? 'all' : tuned[0][0];
    $('bTemplate').innerHTML = options([...(tuned.length > 1 ? [['all', 'Everything']] : []), ...tuned]);
    if (!parts.length) parts = [fresh('bass')];
    say('');
    hear();
  }

  const fresh = (inst) => ({ id: next++, inst, mood: 'match', style: 'match', line: 'auto', density: 1, octave: 0, seed: 1 });

  function hear() {
    const on = file.parts.filter((p, i) => (template === 'all' ? insts[i] !== 'drums' : i === template));
    const bar = (file.ppq * 4 * file.meter[0]) / file.meter[1];
    const end = Math.max(...on.flatMap((p) => p.notes.map((n) => n.t + n.d)));
    heard = listen(on.map((p) => ({ inst: insts[file.parts.indexOf(p)], notes: p.notes, cc: p.cc })), { ppq: file.ppq, bar, length: Math.ceil(end / bar) * bar, meter: file.meter });
    $('bChords').value = typed || chordText(heard);
    if (typed) {
      try { heard = useChords(heard, typed); } catch (err) { say(err.message); }
    }
    write();
  }

  // Basses first, so the others can sit on them
  function write() {
    const isBass = (p) => !!INSTRUMENTS[p.inst].bass;
    const beside = file.parts.filter((p, i) => template !== 'all' && i !== template && insts[i] !== 'drums');
    const already = beside.some((p) => INSTRUMENTS[insts[file.parts.indexOf(p)]].bass);
    const done = [];
    for (const p of [...parts].sort((a, b) => isBass(b) - isBass(a))) {
      p.made = accompany(heard, p, { msPerTick, others: [...beside, ...done.map((d) => d.made)].flatMap((x) => x.notes), bass: already || done.some(isBass) });
      done.push(p);
    }
    const k = 480 / file.ppq;
    const scale = (list) => list.map((n) => ({ ...n, t: Math.round(n.t * k), d: Math.max(1, Math.round(n.d * k)) }));
    const show = (inst, notes, cc, curve = []) => ({ notes: scale(notes), heard: scale(ringOn(notes, pedalMoves(cc), file.length)), curve: curve.map((e) => ({ ...e, t: e.t * k })), sound: INSTRUMENTS[inst].sound, drums: !!INSTRUMENTS[inst].drums, mute: false });
    view = {
      song: { bpm: bpm() }, length: Math.max(1, Math.round(Math.max(file.length, heard.length) * k)), bar: heard.bar * k, own: file.parts.length,
      parts: [...file.parts.map((p, i) => show(insts[i], p.notes, p.cc)), ...parts.map((p) => show(p.inst, p.made.notes, p.made.cc, p.made.curve))],
    };
    draw();
  }

  function draw() {
    $('bDrop').hidden = !!file;
    $('bander').hidden = !file;
    $('play').disabled = !file;
    $('export').disabled = !file || !parts.length;
    if (!file) return;
    $('bTemplate').value = template;
    $('bTitle').textContent = name;
    $('bSays').textContent = describeListening(heard).join(' ');
    $('bHeard').hidden = !typed;
    $('bParts').innerHTML = parts.map((p, i) => {
      const id = (k) => `id="b${p.id}-${k}" data-part="${p.id}" data-k="${k}"`;
      const sel = (k, list, label) => `<label>${label} <select ${id(k)}>${list.map(([v, n]) => `<option value="${v}"${String(p[k]) === String(v) ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>`;
      const names = (t) => Object.entries(t).map(([v, x]) => [v, x.name]);
      return `<div class="part"><div class="picks"><b style="background:var(--c${(i + 1) % 6})"></b>
        <label>Instrument <select ${id('inst')}>${players(INSTRUMENTS, ACCOMPANISTS).replace(`value="${p.inst}"`, '$& selected')}</select></label>${sel('mood', names(FEELINGS), 'Mood')}${sel('style', names(MANNERS), 'Style')}
        ${sel('line', linesFor(p.inst).map((v) => [v, LINES[v]]), 'Plays')}${sel('density', [[0, 'Sparse'], [1, 'Medium'], [2, 'Busy']], 'Busyness')}${sel('octave', [[-1, '−1'], [0, 'Normal'], [1, '+1']], 'Octave')}</div>
        <div class="line"><p>${esc(p.made.says.join(' '))}</p><button type="button" ${id('take')}>New take</button><button type="button" class="quiet" ${id('remove')}>Remove</button></div></div>`;
    }).join('');
    picture();
  }

  function picture() {
    const box = $('bScroll');
    if (!box.clientWidth) return;
    const { length, bar, own } = view;
    px = Math.max((box.clientWidth - 48) / (length / 480), 34);
    const w = Math.floor((length / 480) * px);
    const x = (t) => +((t / 480) * px).toFixed(1);
    const shown = view.parts.map((p, i) => ({ p, i })).filter(({ p }) => !p.drums);
    const all = shown.flatMap(({ p }) => p.notes.map((n) => n.p));
    const lo = all.reduce((a, b) => Math.min(a, b)) - 1;
    const hi = all.reduce((a, b) => Math.max(a, b)) + 1;
    const row = 300 / Math.max(24, hi - lo + 1);
    const h = Math.round((hi - lo + 1) * row);
    const s = [];
    for (let t = 0, n = 1; t < length; t += bar, n++) s.push(`<path d="M${x(t)} 0V${h + 46}" stroke="var(--line)" stroke-width="1.5"/><text x="${x(t) + 5}" y="${h + 42}">${n}</text>`);
    const k = 480 / file.ppq;
    let free = -Infinity;
    for (const c of heard.chords) {
      if (c.rest || x(c.t * k) < free) continue;
      s.push(`<text x="${x(c.t * k) + 5}" y="${h + 21}" style="fill:var(--ink);font-weight:700;font-size:15px">${esc(c.n)}</text>`);
      free = x(c.t * k) + 12 + c.n.length * 9;
    }
    for (const { p, i } of shown) for (const n of p.notes) s.push(`<rect x="${x(n.t)}" y="${((hi - n.p) * row).toFixed(1)}" width="${Math.max(2, x(n.d) - 1)}" height="${Math.max(3, row - 0.6).toFixed(1)}" rx="1.5" fill="var(--${i < own ? 'soft' : `c${(i - own + 1) % 6}`})" opacity="${(i < own ? 0.45 : 0.45 + (n.v / 127) * 0.55).toFixed(2)}"/>`);
    $('bLane').style.width = `${w}px`;
    $('bRoll').innerHTML = `<svg width="${w}" height="${h + 48}" role="img" aria-label="Your track in grey, with the new parts in colour and the chords below">${s.join('')}</svg>`;
  }

  // Someone to play with, for anyone who hasn't a file to hand
  const example = () => open(toMidi(generate({ ...starterSong('lateNight'), parts: [newPart('piano', 1, { style: 'ballad' })] })), 'Piano example');

  const load = async (f) => {
    if (!f) return;
    try { open(new Uint8Array(await f.arrayBuffer()), f.name); } catch (err) {
      if (file) say(`${f.name}: ${err.message}`); else $('bDropMsg').textContent = `${f.name}: ${err.message}`;
    }
  };

  $('bAdd').innerHTML = `<option value="">Add a part</option>${players(INSTRUMENTS, ACCOMPANISTS)}`;
  for (const id of ['bChoose', 'bAgain']) on(id, 'click', () => $('bFile').click());
  on('bFile', 'change', (e) => { load(e.target.files[0]); e.target.value = ''; });
  on('bExample', 'click', example);
  on('bTemplate', 'change', (e) => { template = e.target.value === 'all' ? 'all' : +e.target.value; typed = ''; say(''); hear(); });
  on('bChords', 'change', (e) => { typed = e.target.value.trim(); say(''); hear(); });
  on('bHeard', 'click', () => { typed = ''; say(''); hear(); });
  on('bAdd', 'change', (e) => { if (e.target.value) { parts.push(fresh(e.target.value)); write(); } e.target.value = ''; });
  on('bParts', 'change', (e) => {
    const { part, k } = e.target.dataset;
    const p = parts.find((x) => x.id === +part);
    if (!p) return;
    p[k] = ['density', 'octave'].includes(k) ? +e.target.value : e.target.value;
    if (!linesFor(p.inst).includes(p.line)) p.line = 'auto';
    write();
    $(e.target.id)?.focus({ preventScroll: true });
  });
  on('bParts', 'click', (e) => {
    const { part, k } = e.target.dataset;
    if (k === 'take') parts.find((x) => x.id === +part).seed += 1;
    else if (k === 'remove') parts = parts.filter((x) => x.id !== +part);
    else return;
    write();
    $(e.target.id)?.focus({ preventScroll: true });
  });
  on('bRoll', 'click', (e) => { player.seek(Math.floor(within(((e.clientX - $('bRoll').getBoundingClientRect().left) / px) * 480, 0, view.length - 1))); frame(); });
  const zone = $('band');
  zone.addEventListener('dragover', () => zone.classList.add('over'));
  zone.addEventListener('dragleave', (e) => { if (!zone.contains(e.relatedTarget)) zone.classList.remove('over'); });
  zone.addEventListener('drop', (e) => { zone.classList.remove('over'); load(e.dataTransfer.files[0]); });
  new ResizeObserver(() => { if (file) picture(); }).observe($('bScroll'));

  return {
    show: draw,
    playing: () => view,
    frame() {
      const at = (player.tick / 480) * px;
      $('bHead').style.transform = `translateX(${at}px)`;
      const box = $('bScroll');
      if (player.playing && (at < box.scrollLeft || at > box.scrollLeft + box.clientWidth * 0.85)) box.scrollLeft = at - 30;
    },
    async save() {
      if (!file || !parts.length) return;
      const used = new Set(file.parts.map((p) => p.channel));
      const free = Array.from({ length: 16 }, (_, i) => i + 1).filter((c) => c !== 10 && !used.has(c));
      const made = parts.map((p, i) => ({ name: INSTRUMENTS[p.inst].name, channel: free[i % (free.length || 1)] ?? 1, notes: p.made.notes, cc: p.made.cc }));
      const tempos = file.tempos.length ? file.tempos : [{ t: 0, us: 500000 }];
      say(...await save(`${fileName(name)}-accompaniment.mid`, songFile({ ppq: file.ppq, tempos, meter: file.meter, length: Math.max(file.length, heard.length), parts: made })));
    },
  };
}
