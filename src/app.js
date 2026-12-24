// The page: keeps the song, draws it, and turns every change into new music.
import { parseChord, parseProgression, progressionText, chordsBefore, overBass, bassNames, diatonic, keyName, rebar, carryOver, asksOf } from './theory.js';
import { FADE_INPUTS } from './shape.js';
import { INSTRUMENTS, styleName, stylesFor, MOODS, GROOVES, BEATS, PEDAL_INPUTS, STARTERS, PLAYING, WHOLE, HOWS, styleIn, playingOf } from './presets.js';
import { generate, starterSong, newPart, setStyle, songKey, barOf, unitOf } from './engine.js';
import { suggest } from './suggest.js';
import { toMidi } from './midi.js';
import { zip } from './zip.js';
import { pedalNote } from './create.js';
import { makePlayer } from './audio.js';
import { $, esc, options, named, players, within, on, html, fileName, save } from './ui.js';
import { fixPage } from './fixpage.js';
import { bandPage } from './bandpage.js';

const STORE = 'midigen-song';
const MOST_PARTS = 15; // a channel each, with drums on 10

let song = starterSong('lateNight');
let result;
let picked = 0; // the chord clicked last
let chosen = new Set([0]); // every selected chord, that one included
let first = false; // the text cursor is ahead of every chord, so the next one added goes there
let zoom = 1;
let takes = 0;
let px = 40; // width of a quarter note
const past = [];
const future = [];
let lastTag = '';
let lastAt = 0;

const opened = new Set(); // parts showing their extra settings
let page = 'home';
const player = makePlayer(() => pages[page]?.playing() || result);
const still = { player, frame: () => { if (!player.playing) frame(); } };
const pages = { fix: fixPage(still), band: bandPage(still) }; // the ones that open a file

// The song and what's selected in it, for undo
const snapshot = () => JSON.stringify({ song, picked, chosen: selected() });

/** Every change goes through here: remembers it for undo, then redraws. */
function change(fn, { tag = '', parts = true, text = true } = {}) {
  const now = Date.now();
  // One drag of a slider is one step back, not fifty
  if (!tag || tag !== lastTag || now - lastAt > 900) past.push(snapshot());
  if (past.length > 100) past.shift();
  lastTag = tag;
  lastAt = now;
  future.length = 0;
  first = false;
  fn(song);
  draw({ parts, text });
}

function step(from, to) {
  if (!from.length) return;
  to.push(snapshot());
  const s = JSON.parse(from.pop());
  ({ song, picked } = s);
  chosen = new Set(s.chosen);
  lastTag = '';
  first = false;
  draw();
}

const pickOnly = (i, n = 1) => { picked = i; chosen = new Set(Array.from({ length: n }, (_, k) => i + k)); };
const selected = () => [...chosen].sort((a, b) => a - b);

// A field being typed in keeps what's typed
const put = (el, v) => { if (document.activeElement !== el || el.type === 'range' || el.tagName === 'SELECT') el.value = v; };

function draw({ parts = true, text = true } = {}) {
  picked = within(picked, 0, song.chords.length - 1);
  chosen = new Set(selected().filter((i) => i < song.chords.length));
  if (!chosen.has(picked)) pickOnly(picked);
  result = generate(song);
  const unit = unitOf(song.beat);
  const six = unit === 0.5;

  for (const id of ['mood', 'groove', 'beat', 'swing', 'human', 'bpm', 'key', 'title']) put($(id), song[id]);
  $('playing').value = playingOf(song);
  $('swingOut').textContent = six ? 'not in 6/8' : +song.swing === 50 ? 'straight' : `${song.swing}%`;
  $('swing').disabled = six;
  $('humanOut').textContent = song.human === 0 ? 'on the grid' : song.human === 50 ? 'like the players' : song.human < 50 ? 'tighter' : 'looser';
  $('colour').checked = song.colour;
  $('programs').checked = song.programs;
  $('undo').disabled = !past.length;
  $('redo').disabled = !future.length;
  $('dawBpm').textContent = `${song.bpm} BPM`;

  const notes = result.parts.filter((p) => !p.mute).reduce((n, p) => n + p.notes.length, 0);
  const bars = +(result.length / result.bar).toFixed(2);
  $('facts').textContent = `${keyName(result.key)}, ${result.meter.join('/')}, ${bars} bar${bars === 1 ? '' : 's'}, ${notes} notes`;

  for (const id of ['cc', 'on', 'off', 'change', 'gap', 'out']) put($(id), song.pedal[id]);
  $('smooth').checked = song.pedal.smooth;
  $('ccPick').value = PEDAL_INPUTS.some((p) => p.cc === song.pedal.cc) ? song.pedal.cc : '';
  for (const id of ['cc', 'ccPick', 'on', 'off', 'smooth']) $(id).disabled = song.pedal.out === 'notes';
  $('ccMsg').textContent = pedalNote(song.pedal, result.parts);

  if (text) put($('text'), progressionText(song.chords, barOf(song.beat), unit));
  drawEditor(unit);
  const fades = song.fades ?? { cc: 11, amount: 1 };
  put($('fadeAmount'), fades.amount);
  put($('fadeCc'), fades.cc);
  $('fadeSay').textContent = fades.amount ? `CC ${fades.cc}` : 'off';
  $('ccSay').textContent = song.pedal.out === 'notes' ? 'longer notes' : `CC ${song.pedal.cc}`;
  drawPalette();
  drawStage(unit);
  if (parts) drawParts();
  try { localStorage.setItem(STORE, JSON.stringify(song)); } catch { /* private window: nothing kept */ }
}

function drawEditor(unit) {
  const c = song.chords[picked];
  const all = selected();
  const many = all.length > 1;
  $('cHow').textContent = many ? 'Selected chords' : 'Selected chord';
  $('cWhich').textContent = many ? all.length : c.n || 'empty';
  put($('cName'), c.n);
  $('cName').disabled = many;
  drawAsks(all);
  $('cAll').disabled = all.length === song.chords.length;
  $('cPicked').textContent = many ? `${all.length} chords selected` : song.chords.length > 1 ? `${c.n || 'Empty'} selected. Shift-click for more.` : '';
  put($('cLen'), +(c.len / unit).toFixed(3));
  $('cLenLabel').textContent = unit === 0.5 ? 'Length in eighths' : 'Length in beats';
  const chord = parseChord(c.n);
  const names = bassNames(result.key);
  $('bassOf').textContent = many ? `${all.length} chords` : c.n || 'empty';
  $('bass').disabled = !chord || !!chord.rest;
  html('bass', options([['', chord && !chord.rest ? 'Its own root' : 'None'], ...names.map((n) => [n, n])]));
  $('bass').value = chord && !chord.rest && chord.bass !== chord.root ? names[chord.bass] : '';
  const timed = picked || all.find((i) => i); // the first chord is always on the beat
  const n = Math.round((song.chords[timed]?.nudge ?? 0) * 8);
  $('cNudge').value = n;
  $('cNudge').disabled = !timed;
  $('cNudgeOut').textContent = !timed ? 'always on the beat' : n
    ? `${['a 32nd', 'a 16th', 'a dotted 16th', 'an eighth'][Math.abs(n) - 1]} ${n < 0 ? 'early' : 'late'}` : 'on the beat';
  const bad = song.chords.filter((x) => !parseChord(x.n));
  $('cMsg').textContent = bad.length ? `Can't read ${bad.map((x) => `“${x.n}”`).join(', ')}, so it plays as silence. Try Am, Cmaj7 or G7/B.` : '';
  $('cLeft').disabled = chosen.has(0);
  $('cRight').disabled = chosen.has(song.chords.length - 1);
  $('cDel').disabled = song.chords.length === chosen.size;
}

// What a chord asks of one part, or of all of them. What all of them play is kept as the chord's style.
const askOf = (c, part, k) => (part ? c.parts?.[part]?.[k] : c[k === 'plays' ? 'style' : k]) || '';

// A row for each instrument, with what it plays on the selected chords and how
function drawAsks(all) {
  const focus = document.activeElement?.id;
  const pick = (part, k, usual, list) => {
    const now = new Set(all.map((i) => { const v = askOf(song.chords[i], part, k); return list.some(([x]) => x === v) ? v : ''; }));
    const one = now.size === 1 ? [...now][0] : 'mixed';
    const items = [['', usual], ...(one === 'mixed' ? [['mixed', 'Different on each']] : []), ...list];
    return `<select id="ask-${part || 'all'}-${k}" data-ask="${k}" data-of="${part}" aria-label="${k === 'how' ? 'How' : 'What'} ${part ? 'this instrument' : 'every instrument'} plays">${items.map(([v, n]) => `<option value="${v}"${v === one ? ' selected' : ''}${v === 'mixed' ? ' disabled' : ''}>${esc(n)}</option>`).join('')}</select>`;
  };
  const set = (k) => all.some((i) => askOf(song.chords[i], '', k));
  const hows = Object.entries(HOWS).map(([v, x]) => [v, x.name]);
  html('asks', `<b>On ${all.length > 1 ? `these ${all.length} chords` : 'this chord'}</b><b>Plays</b><b>How</b>
    <span>All</span>${pick('', 'plays', 'Each its own', Object.entries(WHOLE).map(([v, x]) => [v, x.name]))}${pick('', 'how', 'To suit the mood', hows)}
    ${song.parts.map((p, n) => `<span><i style="background:${colourOf(n)}"></i>${esc(INSTRUMENTS[p.inst].name)}</span>${pick(p.id, 'plays', set('plays') ? 'Same as all' : `Usual: ${styleName(p.inst, p.style)}`, stylesFor(p.inst).map((s) => [s, styleName(p.inst, s)]))}${pick(p.id, 'how', set('how') ? 'Same as all' : 'To suit the mood', hows)}`).join('')}`);
  if (/^ask-/.test(focus)) $(focus)?.focus({ preventScroll: true });
}

/** Asks the selected chords for something. What's asked of all parts takes over from what each was asked. */
function ask(part, k, v) {
  change((s) => {
    for (const i of chosen) {
      const c = s.chords[i];
      const parts = {};
      for (const p of s.parts) {
        const own = { ...c.parts?.[p.id] };
        if (!part) delete own[k];
        else if (String(p.id) === part) own[k] = v;
        for (const x in own) if (!own[x]) delete own[x];
        if (Object.keys(own).length) parts[p.id] = own;
      }
      const whole = { style: c.style, how: c.how, ...(part ? {} : { [k === 'plays' ? 'style' : k]: v }) };
      const { style, how, parts: _, ...rest } = c;
      s.chords[i] = { ...rest, ...asksOf({ ...whole, parts }) };
    }
  });
}

// In a word or two, for the chord's own block
const askedText = (c) => [WHOLE[c.style]?.name, HOWS[c.how]?.name, c.parts && 'parts set'].filter(Boolean).join(', ');

function drawPalette() {
  html('palette', diatonic(songKey(song), song.chords.some((c) => /7|9|11|13/.test(c.n))).map((n) => `<button type="button" data-n="${n}">${n}</button>`).join(''));
}

const colourOf = (i) => `var(--c${i % 6})`;

function drawStage(unit) {
  const total = result.length / 480;
  const fit = $('scroller').clientWidth - 2 * parseFloat(getComputedStyle($('lane')).marginLeft);
  px = Math.max(fit / total, 20) * zoom;
  const w = Math.floor(total * px);
  const x = (t) => +((t / 480) * px).toFixed(1);
  $('lane').style.width = `${w}px`;

  const focus = document.activeElement?.dataset?.chord;
  html('chords', result.chords.map((c, i) => `<div class="ch${chosen.has(i) ? ' on' : ''}${parseChord(c.n) ? '' : ' bad'}" style="left:${x(c.s * 480)}px;width:${x((c.e - c.s) * 480)}px"><button type="button" data-chord="${i}" aria-pressed="${chosen.has(i)}" title="${esc([c.n, askedText(song.chords[i])].filter(Boolean).join(', '))}">${esc(c.n || '?')}<small>${+(c.len / unit).toFixed(2)}${c.nudge ? (c.nudge < 0 ? ', early' : ', late') : ''}${askedText(song.chords[i]) ? `, ${esc(askedText(song.chords[i]))}` : ''}</small></button><i data-size="${i}"></i></div>`).join(''));
  if (focus !== undefined) document.querySelector(`[data-chord="${focus}"]`)?.focus({ preventScroll: true });

  // Piano roll, then a strip for the drums, then the pedal
  const live = result.parts.map((p, i) => ({ p, i })).filter(({ p }) => !p.mute);
  const tuned = live.filter(({ p }) => !p.drums);
  const kits = live.filter(({ p }) => p.drums);
  const pedals = tuned.filter(({ p }) => p.pedal.length);
  const all = tuned.flatMap(({ p }) => p.notes.map((n) => n.p));
  const lo = all.length ? Math.min(...all) - 2 : 48;
  const hi = all.length ? Math.max(...all) + 2 : 72;
  const row = 230 / Math.max(24, hi - lo + 1);
  const y = (p) => +((hi - p) * row).toFixed(1);
  const rollH = Math.round((hi - lo + 1) * row);
  const pedalY = rollH + (kits.length ? 44 : 0);
  const h = pedalY + (pedals.length ? 34 : 0) + 24;
  const s = [];
  for (let p = lo; p <= hi; p++) if ([1, 3, 6, 8, 10].includes(p % 12)) s.push(`<rect x="0" y="${y(p)}" width="${w}" height="${row.toFixed(1)}" fill="var(--line)" opacity=".35"/>`);
  for (let t = 0, n = 1; t < result.length; t += result.bar, n++) {
    s.push(`<path d="M${x(t)} 0V${h}" stroke="var(--line)" stroke-width="1.5"/>`);
    if (x(result.bar) > 30 || n % 4 === 1) s.push(`<text x="${x(t) + 5}" y="${h - 7}">${n}</text>`);
  }
  const box = (n, yy, hh, i, o) => `<rect x="${x(n.t)}" y="${yy.toFixed(1)}" width="${Math.max(2, x(n.d) - 1)}" height="${hh.toFixed(1)}" rx="1.5" fill="${colourOf(i)}" opacity="${o.toFixed(2)}"/>`;
  for (const { p, i } of pedals) for (const n of p.heard) s.push(box(n, y(n.p), row, i, 0.2));
  for (const { p, i } of tuned) for (const n of p.notes) s.push(box(n, y(n.p), Math.max(3, row - 0.6), i, 0.4 + (n.v / 127) * 0.6));
  const pieces = [51, 46, 42, 44, 39, 38, 37, 36];
  for (const { p, i } of kits) for (const n of p.notes) s.push(box({ t: n.t, d: 40 }, rollH + 4 + Math.max(0, pieces.indexOf(n.p)) * 4.6, 4, i, 0.25 + (n.v / 127) * 0.75));
  if (pedals.length) {
    // One foot: every pedalled part moves together, so one lane shows them all
    const m = pedals[0].p.pedal;
    for (let k = 0; k + 1 < m.length; k += 2) s.push(`<rect x="${x(m[k].t)}" y="${pedalY + 12}" width="${Math.max(2, x(m[k + 1].t - m[k].t))}" height="16" rx="2" fill="var(--ink)" opacity=".75"/>`);
    s.push(`<text x="7" y="${pedalY + 25}" style="fill:var(--bg);font-weight:600">Pedal</text>`);
  }
  html('roll', `<svg width="${w}" height="${h}" role="img" aria-label="Piano roll of the generated notes">${s.join('')}</svg>`);
}

// How many chords ask a part for something other than its usual
const others = (p) => song.chords.filter((c) => WHOLE[c.style] || c.parts?.[p.id]?.plays).length;

function drawParts() {
  const focus = document.activeElement?.id;
  html('parts', song.parts.map((p, i) => {
    const I = INSTRUMENTS[p.inst];
    const id = (k) => `id="p${p.id}-${k}" data-part="${p.id}" data-k="${k}"`;
    const sel = (k, list, label) => `<select ${id(k)}${label ? ` aria-label="${label}"` : ''}>${list.map(([v, n]) => `<option value="${v}"${String(p[k]) === String(v) ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select>`;
    const more = opened.has(p.id);
    return `<div class="part${p.mute ? ' off' : ''}">
      <div class="row"><b style="background:${colourOf(i)}"></b>
        <select ${id('inst')} aria-label="Instrument">${players(INSTRUMENTS).replace(`value="${p.inst}"`, '$& selected')}</select>
        ${sel('style', stylesFor(p.inst).map((k) => [k, styleName(p.inst, k)]), 'Playing style')}
        <button type="button" ${id('mute')} aria-pressed="${p.mute}">Mute</button>
        <button type="button" ${id('remove')} aria-label="Delete ${esc(I.name)}"${song.parts.length === 1 ? ' disabled title="A song needs at least one part"' : ''}>Delete</button>
        <button type="button" class="quiet" ${id('more')} aria-expanded="${more}" aria-label="More for ${esc(I.name)}">${more ? 'Less' : 'More'}</button>
      </div>${others(p) ? `<p class="differs">Plays what Chords says on ${others(p)} of ${song.chords.length} chords</p>` : ''}${more ? `<div class="more">
        <label>Busyness ${sel('density', [[0, 'Sparse'], [1, 'Medium'], [2, 'Busy']])}</label>
        ${I.drums ? '<span></span>' : `<label>Octave ${sel('octave', [[-2, '−2'], [-1, '−1'], [0, 'Normal'], [1, '+1'], [2, '+2']])}</label>`}
        <label>Level <output>${p.level}%</output><input type="range" min="30" max="140" step="5" value="${p.level}" ${id('level')}></label>
        ${I.drums ? '<span></span>' : `<label class="check"><input type="checkbox" ${id('pedal')}${p.pedal ? ' checked' : ''}> Sustain pedal</label>`}
        <button type="button" ${id('save')}>Export this part</button>
      </div>` : ''}</div>`;
  }).join(''));
  $('add').disabled = song.parts.length >= MOST_PARTS;
  if (/^p\d/.test(focus)) $(focus)?.focus({ preventScroll: true });
}

// ---- Feel
$('starter').innerHTML = `<option value="">Pick a sketch</option>${named(STARTERS)}`;
$('mood').innerHTML = named(MOODS);
$('playing').innerHTML = `<option value="" disabled>A mix, set in Parts</option>${named(PLAYING)}`;
$('groove').innerHTML = named(GROOVES);
$('beat').innerHTML = options(Object.entries(BEATS).map(([k, v]) => [k, `${v.name}, ${v.meter.join('/')}`]));
$('ccPick').innerHTML = `<option value="">Other</option>${options(PEDAL_INPUTS.map((p) => [p.cc, `${p.cc}: ${p.name}`]))}`;
$('add').innerHTML = `<option value="">Add a part</option>${players(INSTRUMENTS)}`;
$('key').innerHTML = options([['auto', 'Work it out'], ...['major', 'minor'].flatMap((mode) => Array.from({ length: 12 }, (_, t) => [`${t}:${mode}`, keyName({ tonic: t, mode })]))]);

// Whole numbers in range; anything half-typed is ignored until it makes sense
const number = (id, lo, hi, set) => {
  on(id, 'input', () => {
    const v = Number($(id).value);
    if ($(id).value !== '' && Number.isInteger(v) && v >= lo && v <= hi) change((s) => set(s, v), { tag: id, parts: false });
  });
  on(id, 'blur', () => draw({ parts: false }));
};

on('starter', 'change', (e) => {
  const id = e.target.value;
  if (id) change(() => { song = starterSong(id); pickOnly(0); });
  e.target.value = '';
});
on('mood', 'change', (e) => change((s) => { s.mood = e.target.value; takes = 0; }));
on('playing', 'change', (e) => change((s) => {
  s.playing = e.target.value;
  for (const p of s.parts) setStyle(p, styleIn(s.playing, p.inst));
}));
on('groove', 'change', (e) => change((s) => { s.groove = e.target.value; s.swing = Math.round(GROOVES[s.groove].swing8 * 100); }));
on('beat', 'change', (e) => change((s) => {
  // Chords keep their number of bars when the time signature changes
  const to = e.target.value;
  if (barOf(to) !== barOf(s.beat) || unitOf(to) !== unitOf(s.beat)) s.chords = rebar(s.chords, { bar: barOf(s.beat), unit: unitOf(s.beat) }, { bar: barOf(to), unit: unitOf(to) });
  s.beat = to;
}));
for (const id of ['swing', 'human']) on(id, 'input', (e) => change((s) => { s[id] = +e.target.value; }, { tag: id, parts: false }));
number('bpm', 30, 260, (s, v) => { s.bpm = v; });
on('take', 'click', () => change((s) => { s.seed += 1; }));
on('undo', 'click', () => step(past, future));
on('redo', 'click', () => step(future, past));
on('title', 'input', (e) => change((s) => { s.title = e.target.value; }, { tag: 'title', parts: false }));
on('programs', 'change', (e) => change((s) => { s.programs = e.target.checked; }));
on('colour', 'change', (e) => change((s) => { s.colour = e.target.checked; }));

// ---- Chords
const len = (v) => within(v, 0.25, 64);
on('cName', 'input', (e) => change((s) => { s.chords[picked].n = e.target.value.trim(); }, { tag: `name${picked}`, parts: false }));
on('cLen', 'input', (e) => {
  const v = Number(e.target.value);
  if (v > 0) change((s) => { for (const i of chosen) s.chords[i].len = len(v * unitOf(s.beat)); }, { tag: `len${selected()}`, parts: false });
});
on('cLen', 'blur', () => draw({ parts: false }));
on('cNudge', 'input', (e) => change((s) => { for (const i of chosen) if (i) s.chords[i].nudge = +e.target.value / 8; }, { tag: `nudge${selected()}`, parts: false }));
const move = (d) => change((s) => {
  // The one in front goes first, so none is stepped over twice
  for (const i of d < 0 ? selected() : selected().reverse()) [s.chords[i], s.chords[i + d]] = [s.chords[i + d], s.chords[i]];
  picked += d;
  chosen = new Set(selected().map((i) => i + d));
});
on('cLeft', 'click', () => move(-1));
on('cRight', 'click', () => move(1));
on('cCopy', 'click', () => change((s) => { const all = selected(); const at = all.at(-1) + 1; s.chords.splice(at, 0, ...all.map((i) => ({ ...s.chords[i] }))); pickOnly(at, all.length); }));
on('cDel', 'click', () => change((s) => { const [at] = selected(); s.chords = s.chords.filter((_, i) => !chosen.has(i)); pickOnly(at); }));
on('asks', 'change', (e) => ask(e.target.dataset.of, e.target.dataset.ask, e.target.value));
on('cAll', 'click', () => { chosen = new Set(song.chords.keys()); draw({ parts: false }); });
on('key', 'change', (e) => change((s) => { s.key = e.target.value; }));
on('palette', 'click', (e) => {
  const n = e.target.dataset.n;
  if (!n) return;
  const at = first ? 0 : selected().at(-1) + 1;
  change((s) => { s.chords.splice(at, 0, { n, len: barOf(s.beat), nudge: 0 }); pickOnly(at); });
});
on('bass', 'change', (e) => change((s) => {
  for (const i of chosen) {
    const chord = parseChord(s.chords[i].n);
    if (chord && !chord.rest) s.chords[i].n = overBass(s.chords[i].n, e.target.value);
  }
}, { parts: false }));
// The chord the text cursor is in or after is the selected one, so a chord added goes in at the cursor
function follow() {
  const n = chordsBefore($('text').value, $('text').selectionEnd);
  const was = selected().join();
  first = n === 0;
  pickOnly(within(n - 1, 0, song.chords.length - 1));
  return selected().join() !== was;
}
for (const type of ['click', 'keyup', 'select']) on('text', type, () => { if (follow()) draw({ parts: false, text: false }); });
on('text', 'input', (e) => {
  const { chords, bad } = parseProgression(e.target.value, barOf(song.beat), unitOf(song.beat));
  const note = bad.length ? `Can't read ${bad.join(', ')}` : chords.length ? '' : 'Write at least one chord';
  if (!chords.length) { $('cMsg').textContent = note; return; }
  change((s) => {
    // Chords keep their timing and style while the rest is rewritten
    s.chords = carryOver(chords, s.chords);
    follow();
  }, { tag: 'text', parts: false, text: false });
  $('cMsg').textContent = note;
});
on('text', 'blur', () => draw({ parts: false }));
on('suggest', 'click', () => change((s) => {
  const r = suggest(s, selected(), takes++);
  s.chords = r.chords;
  pickOnly(r.from, r.count);
}));

on('chords', 'click', (e) => {
  const b = e.target.closest('[data-chord]');
  if (!b) return;
  first = false;
  const i = +b.dataset.chord;
  if (e.shiftKey) {
    // Everything from the chord clicked before this one
    chosen = new Set(Array.from({ length: Math.abs(i - picked) + 1 }, (_, k) => Math.min(i, picked) + k));
  } else if (e.ctrlKey || e.metaKey) {
    if (!chosen.delete(i)) { chosen.add(i); picked = i; } else if (!chosen.size) chosen.add(i); else if (i === picked) [picked] = selected();
  } else pickOnly(i);
  draw({ parts: false });
});
on('chords', 'pointerdown', (e) => {
  const i = e.target.dataset.size;
  if (i === undefined) return;
  e.preventDefault();
  pickOnly(+i);
  first = false;
  const from = e.clientX;
  const was = song.chords[picked].len;
  const scale = px; // the lane rescales as the song grows; the drag shouldn't
  const go = (m) => {
    const v = len(Math.max(0.5, Math.round((was + (m.clientX - from) / scale) * 2) / 2));
    if (v !== song.chords[picked].len) change((s) => { s.chords[picked].len = v; }, { tag: `drag${from}-${picked}`, parts: false });
  };
  const end = () => {
    removeEventListener('pointermove', go);
    removeEventListener('pointerup', end);
    removeEventListener('pointercancel', end);
    lastTag = '';
    draw({ parts: false });
  };
  addEventListener('pointermove', go);
  addEventListener('pointerup', end);
  addEventListener('pointercancel', end);
});

// ---- Parts
on('parts', 'input', (e) => {
  const { part, k } = e.target.dataset;
  if (k !== 'level') return;
  e.target.parentElement.querySelector('output').textContent = `${e.target.value}%`;
  change((s) => { s.parts.find((p) => p.id === +part).level = +e.target.value; }, { tag: `level${part}`, parts: false });
});
on('parts', 'change', (e) => {
  const { part, k } = e.target.dataset;
  if (!part || k === 'level') return;
  change((s) => {
    const i = s.parts.findIndex((p) => p.id === +part);
    const p = s.parts[i];
    if (k === 'inst') s.parts[i] = newPart(e.target.value, p.id, { style: styleIn(playingOf(s), e.target.value), level: p.level, density: p.density, mute: p.mute });
    else if (k === 'pedal') p[k] = e.target.checked;
    else if (k === 'style') setStyle(p, e.target.value);
    else p[k] = +e.target.value;
  });
});
on('parts', 'click', (e) => {
  const { part, k } = e.target.dataset;
  if (k === 'more') { if (!opened.delete(+part)) opened.add(+part); drawParts(); }
  if (k === 'mute') change((s) => { const p = s.parts.find((x) => x.id === +part); p.mute = !p.mute; });
  if (k === 'remove') change((s) => { 
    s.parts = s.parts.filter((p) => p.id !== +part);
    // Its number may be given to a new part, which shouldn't inherit what this one was asked
    s.chords = s.chords.map(({ parts: { [part]: _, ...parts } = {}, ...c }) => ({ ...c, ...asksOf({ ...c, parts }) }));
  });
  if (k === 'save') saveMidi(+part);
});
on('add', 'change', (e) => {
  const inst = e.target.value;
  if (inst) change((s) => { s.parts.push(newPart(inst, Math.max(0, ...s.parts.map((p) => p.id)) + 1, { style: styleIn(playingOf(s), inst) })); });
  e.target.value = '';
});

// ---- Pedal
number('cc', 0, 119, (s, v) => { s.pedal.cc = v; });
number('on', 0, 127, (s, v) => { s.pedal.on = v; });
number('off', 0, 127, (s, v) => { s.pedal.off = v; });
on('ccPick', 'change', (e) => { if (e.target.value) change((s) => { s.pedal.cc = +e.target.value; }); });
on('gap', 'change', (e) => change((s) => { s.pedal.gap = +e.target.value; }));
$('fadeCc').innerHTML = options(FADE_INPUTS.map((f) => [f.cc, `${f.cc}: ${f.name}`]));
for (const [id, k] of [['fadeAmount', 'amount'], ['fadeCc', 'cc']]) on(id, 'change', (e) => change((s) => { s.fades = { cc: 11, amount: 1, ...s.fades, [k]: +e.target.value }; }));
on('smooth', 'change', (e) => change((s) => { s.pedal.smooth = e.target.checked; }));
for (const id of ['change', 'out']) on(id, 'change', (e) => change((s) => { s.pedal[id] = e.target.value; }));

// ---- Export
const say = ([text, ok]) => { $('saveMsg').textContent = text; $('saveMsg').classList.toggle('ok', ok); };
const NOTHING = ['Every part is muted, so there’s nothing to export', false];

async function saveMidi(part) {
  const p = result.parts.find((x) => x.id === part);
  say(await save(`${fileName(song.title)}${p ? `-${fileName(p.name)}` : ''}.mid`, toMidi(result, { onlyPart: part })));
}
on('export', 'click', () => {
  if (pages[page]) return pages[page].save();
  say(['', true]);
  $('exporter').showModal();
});
on('exClose', 'click', () => $('exporter').close());
on('saveAll', 'click', () => (result.parts.some((p) => !p.mute) ? saveMidi() : say(NOTHING)));
on('saveEach', 'click', async () => {
  const base = fileName(song.title);
  const live = result.parts.filter((p) => !p.mute);
  if (!live.length) return say(NOTHING);
  say(await save(`${base}-parts.zip`, zip(live.map((p, i) => ({ name: `${base}-${i + 1}-${fileName(p.name)}.mid`, data: toMidi(result, { onlyPart: p.id }) })))));
});

// ---- Pages
function show(to) {
  if (player.playing) toggle();
  const from = page;
  page = to;
  player.seek(0);
  for (const id of ['home', 'create', 'band', 'fix']) $(id).hidden = id !== to;
  // The bar only holds what the page can use
  for (const id of ['goHome', 'play', 'export']) $(id).hidden = to === 'home';
  for (const id of ['undo', 'redo']) $(id).hidden = to !== 'create';
  document.querySelector('.tempo').hidden = to !== 'create';
  $('pageName').textContent = { home: '', create: 'Create', band: 'Accompany', fix: 'Fix a MIDI' }[to];
  pages[to]?.show();
  if (to === 'create') { $('play').disabled = $('export').disabled = false; drawStage(unitOf(song.beat)); }
  if (to !== 'home') frame(); else if (from !== 'home') $({ create: 'goCreate', band: 'goBand', fix: 'goFix' }[from]).focus({ preventScroll: true });
}
on('goHome', 'click', () => show('home'));
on('goCreate', 'click', () => show('create'));
on('goBand', 'click', () => show('band'));
on('goFix', 'click', () => show('fix'));
// Click away from an open Fine-tune panel to close it
addEventListener('pointerdown', (e) => { for (const d of document.querySelectorAll('.pop[open]')) if (!d.contains(e.target)) d.open = false; });

// ---- Playing
function frame() {
  if (pages[page]) {
    pages[page].frame();
    if (player.playing) requestAnimationFrame(frame);
    return;
  }
  const at = (player.tick / 480) * px;
  $('head').style.transform = `translateX(${at}px)`;
  if (!player.playing) return;
  const box = $('scroller');
  if (box.scrollWidth > box.clientWidth + 4 && (at < box.scrollLeft || at > box.scrollLeft + box.clientWidth * 0.85)) box.scrollLeft = at - 30;
  requestAnimationFrame(frame);
}
function toggle() {
  if (page === 'home' || (pages[page] && !pages[page].playing())) return;
  if (player.playing) player.stop(); else player.play();
  $('play').textContent = player.playing ? 'Stop' : 'Play';
  frame();
}
const zoomTo = (z) => { zoom = within(z, 1, 6); drawStage(unitOf(song.beat)); if (!player.playing) frame(); };
on('play', 'click', toggle);
on('roll', 'click', (e) => {
  player.seek(Math.floor(within(((e.clientX - $('roll').getBoundingClientRect().left) / px) * 480, 0, result.length - 1)));
  if (!player.playing) frame();
});
on('zoomIn', 'click', () => zoomTo(zoom * 1.5));
on('zoomOut', 'click', () => zoomTo(zoom / 1.5));
addEventListener('keydown', (e) => {
  const el = e.target;
  if ($('exporter').open) return;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && !/^(checkbox|range)$/.test(el.type)) return;
  if (e.code === 'Space' && !/^(BUTTON|SUMMARY)$/.test(el.tagName) && el.type !== 'checkbox') { e.preventDefault(); toggle(); }
  if (page === 'create' && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) step(future, past); else step(past, future); }
});

// ---- Starting up
function start() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(STORE)); } catch { /* start fresh */ }
  if (saved) {
    const blank = song;
    try {
      song = { ...blank, ...saved, pedal: { ...blank.pedal, ...saved.pedal } };
      draw();
    } catch { song = blank; } // a song from an older version that no longer fits
  }
  draw();
  let width = $('scroller').clientWidth;
  const watch = new ResizeObserver(() => {
    if (!$('scroller').clientWidth || $('scroller').clientWidth === width) return;
    width = $('scroller').clientWidth;
    drawStage(unitOf(song.beat));
  });
  watch.observe($('scroller'));
}
start();
show('home');
