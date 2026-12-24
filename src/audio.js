import { levelAt } from './shape.js';

// A small built-in synth, only for listening in the browser. The exported MIDI
// has no sound of its own; that comes from the instruments in your DAW.

// osc: [wave, frequency ratio, level]. a/d/s/r: envelope. cut: filter, as a multiple of the pitch.
const SOUNDS = {
  keys: { osc: [['triangle', 1, 0.7], ['sine', 2, 0.25], ['sine', 3.01, 0.08]], a: 0.004, d: 1.6, s: 0, r: 0.18, cut: 9, gain: 0.34 },
  ep: { osc: [['sine', 1, 0.8], ['sine', 2, 0.12], ['sine', 7, 0.05]], a: 0.004, d: 1.9, s: 0.05, r: 0.2, cut: 12, gain: 0.32 },
  organ: { osc: [['sine', 1, 0.5], ['sine', 2, 0.35], ['sine', 3, 0.2], ['sine', 0.5, 0.3]], a: 0.01, d: 0.1, s: 0.9, r: 0.06, cut: 20, gain: 0.16 },
  pluck: { osc: [['sawtooth', 1, 0.4], ['triangle', 1, 0.5]], a: 0.002, d: 0.9, s: 0, r: 0.12, cut: 5, sweep: 1, gain: 0.3 },
  strings: { osc: [['sawtooth', 1.003, 0.4], ['sawtooth', 0.997, 0.4]], a: 0.22, d: 0.3, s: 0.85, r: 0.4, cut: 4, gain: 0.13 },
  brass: { osc: [['sawtooth', 1.002, 0.45], ['sawtooth', 0.998, 0.35]], a: 0.05, d: 0.3, s: 0.8, r: 0.18, cut: 6, gain: 0.15 },
  wind: { osc: [['triangle', 1, 0.8], ['sine', 2, 0.2], ['square', 1, 0.05]], a: 0.06, d: 0.2, s: 0.9, r: 0.14, cut: 5, gain: 0.24 },
  pad: { osc: [['sawtooth', 1.005, 0.35], ['triangle', 0.995, 0.5], ['sine', 2, 0.1]], a: 0.35, d: 0.5, s: 0.8, r: 0.7, cut: 3, gain: 0.15 },
  synth: { osc: [['square', 1, 0.3], ['sawtooth', 1.005, 0.3]], a: 0.002, d: 0.35, s: 0.05, r: 0.15, cut: 7, sweep: 1, gain: 0.26 },
  lead: { osc: [['sawtooth', 1, 0.4], ['square', 1.004, 0.25]], a: 0.01, d: 0.3, s: 0.7, r: 0.15, cut: 5, gain: 0.17 },
  bass: { osc: [['triangle', 1, 0.8], ['sine', 1, 0.4], ['sawtooth', 1, 0.08]], a: 0.005, d: 1.2, s: 0.25, r: 0.08, cut: 8, gain: 0.42 },
  sbass: { osc: [['sawtooth', 1, 0.5], ['square', 0.5, 0.2]], a: 0.004, d: 0.4, s: 0.5, r: 0.07, cut: 7, sweep: 1, gain: 0.3 },
};

let ctx;
let noise;
let room;

function setup() {
  ctx = new (window.AudioContext || window.webkitAudioContext)();
  noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const n = noise.getChannelData(0);
  for (let i = 0; i < n.length; i++) n[i] = Math.random() * 2 - 1;
  room = ctx.createBuffer(2, ctx.sampleRate * 1.4, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = room.getChannelData(c);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 3;
  }
}

function tone(out, sound, note, at, dur, { curve, tps }) {
  const S = SOUNDS[sound];
  if (curve?.length) {
    // Fades are heard as the DAW would play them
    const ride = ctx.createGain();
    ride.gain.setValueAtTime(levelAt(curve, note.t), at);
    for (const e of curve) if (e.t > note.t && e.t < note.t + note.d + tps * S.r) ride.gain.linearRampToValueAtTime(levelAt([e], e.t), at + (e.t - note.t) / tps);
    ride.connect(out);
    out = ride;
  }
  const hz = 440 * 2 ** ((note.p - 69) / 12);
  const peak = S.gain * (note.v / 127) ** 1.5;
  const amp = ctx.createGain();
  const filter = ctx.createBiquadFilter();
  // Harder notes are brighter as well as louder
  filter.frequency.setValueAtTime(Math.min(16000, hz * S.cut * (0.3 + 1.2 * (note.v / 127))), at);
  if (S.sweep) filter.frequency.setTargetAtTime(Math.max(120, hz * 1.5), at, S.d / 3);
  // A short note is bitten, not eased in, and stops sooner
  const a = Math.min(S.a, Math.max(0.02, dur * 0.3));
  const r = Math.min(S.r, Math.max(0.12, dur));
  amp.gain.setValueAtTime(0, at);
  amp.gain.linearRampToValueAtTime(peak, at + a);
  amp.gain.setTargetAtTime(peak * S.s, at + a, S.d / 2.5);
  const off = at + Math.max(dur, a);
  amp.gain.setTargetAtTime(0, off, r / 3);
  for (const [type, ratio, level] of S.osc) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.value = hz * ratio;
    g.gain.value = level;
    o.connect(g).connect(filter);
    o.start(at);
    o.stop(off + r * 2);
  }
  filter.connect(amp).connect(out);
}

function drum(out, note, at) {
  const v = (note.v / 127) ** 1.4;
  const hit = (from, to, len, gain) => {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.setValueAtTime(from, at);
    o.frequency.exponentialRampToValueAtTime(to, at + len * 0.4);
    g.gain.setValueAtTime(gain * v, at);
    g.gain.exponentialRampToValueAtTime(0.0001, at + len);
    o.connect(g).connect(out);
    o.start(at);
    o.stop(at + len);
  };
  const hiss = (type, freq, len, gain) => {
    const s = ctx.createBufferSource();
    const f = ctx.createBiquadFilter();
    const g = ctx.createGain();
    s.buffer = noise;
    f.type = type;
    f.frequency.value = freq;
    g.gain.setValueAtTime(gain * v, at);
    g.gain.exponentialRampToValueAtTime(0.0001, at + len);
    s.connect(f).connect(g).connect(out);
    s.start(at, Math.random() * 0.05, len);
  };
  if (note.p === 36) hit(140, 46, 0.32, 0.9);
  else if (note.p === 38) { hit(230, 160, 0.12, 0.35); hiss('highpass', 1400, 0.2, 0.4); }
  else if (note.p === 39) hiss('bandpass', 1500, 0.18, 0.7);
  else if (note.p === 37) { hit(900, 700, 0.04, 0.35); hiss('bandpass', 2600, 0.04, 0.4); }
  else hiss('highpass', note.p === 51 ? 6000 : 8000, { 46: 0.28, 51: 0.35, 49: 0.9 }[note.p] ?? 0.06, 0.22);
}

/** Loops whatever source() returns, so edits are heard at the next note. */
export function makePlayer(source) {
  let bus = null;
  let timer = 0;
  let cur = 0; // where scheduling has got to, in ticks
  let when = 0; // and at what moment that will sound
  let joining = false; // starting part way, perhaps through a long note
  const rate = () => (source().song.bpm * 480) / 60; // ticks a second

  function run() {
    const now = ctx.currentTime;
    if (when < now) when = now + 0.03;
    while (when < now + 0.18) {
      const { parts, length } = source();
      if (cur >= length) cur = 0;
      const tps = rate();
      const to = Math.min(length, cur + Math.max(1, Math.round(tps * 0.03)));
      for (const p of parts) {
        if (p.mute) continue;
        for (const n of p.heard) {
          if (n.t >= to || (n.t < cur && !(joining && SOUNDS[p.sound]?.s > 0.5 && n.t + n.d > cur + tps * 0.1))) continue;
          const at = when + Math.max(0, n.t - cur) / tps;
          if (p.drums) drum(bus, n, at);
          // One already sounding is picked up from here
          else tone(bus, p.sound, n.t < cur ? { ...n, t: cur, d: n.t + n.d - cur } : n, at, Math.min(n.d, n.t + n.d - cur) / tps, { curve: p.curve, tps });
        }
      }
      joining = false;
      when += (to - cur) / tps;
      cur = to >= length ? 0 : to;
    }
  }

  return {
    get playing() { return !!bus; },
    /** The tick being heard right now. */
    get tick() {
      const { length } = source();
      return bus ? (((cur - Math.max(0, when - ctx.currentTime) * rate()) % length) + length) % length : cur;
    },
    seek(t) {
      if (bus) { this.stop(); cur = t; this.play(); } else cur = t;
    },
    play() {
      if (bus) return;
      if (!ctx) setup();
      ctx.resume();
      bus = ctx.createGain();
      const comp = ctx.createDynamicsCompressor();
      const verb = ctx.createConvolver();
      const wet = ctx.createGain();
      verb.buffer = room;
      wet.gain.value = 0.12;
      bus.connect(comp);
      bus.connect(verb).connect(wet).connect(comp);
      comp.connect(ctx.destination);
      joining = true;
      when = ctx.currentTime + 0.06;
      timer = setInterval(run, 30);
      run();
    },
    stop() {
      if (!bus) return;
      cur = this.tick;
      clearInterval(timer);
      const b = bus;
      bus = null;
      b.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
      setTimeout(() => b.disconnect(), 200);
    },
  };
}
