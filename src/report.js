// Says in plain words what a repair did to one part.
const GRID_NAMES = { 8: 'eighths', 16: 'sixteenths', 3: 'triplets', 6: 'sixteenth triplets', 32: '32nds', swing: 'swung eighths' };
const s = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Sentences about a report from fixBand. count: notes in the part. amount: the timing fix asked for. */
export function describe(r, { count, amount }) {
  const out = [];
  if (r.free) out.push('This wasn’t played to the song’s tempo, so its timing against the beat is left alone.');
  else if (amount) {
    out.push(r.stiff ? 'This was exactly on the grid, so it’s been given a player’s timing.'
      : `Timing: ${r.moved} of ${s(count, 'note')} moved. Typical distance from the beat went from ${Math.round(r.before)} to ${Math.round(r.after)} ms. Lined up to ${GRID_NAMES[r.grid.id]}.`);
  }
  if (r.doubles) out.push(`${s(r.doubles, 'accidental double hit')} removed.`);
  const p = r.pedal;
  if (p) {
    const did = [p.added && 'there was none, so it’s been played in to follow the chords', p.muddy && `${s(p.muddy, 'change')} added where chords ran together`,
      p.retimed && `${s(p.retimed, 'badly timed change')} moved`, p.jitter && `${s(p.jitter, 'flutter')} removed`, p.stuck && 'no longer left down at the end'].filter(Boolean);
    out.push(`Pedal: ${did.length ? did.join('; ') : 'already clean'}.`);
  }
  const f = r.shape;
  if (f) {
    const did = [f.short && f.swells && `${s(f.short, 'short note')} kept short and level`, f.swells && 'fades and swells added', f.joined && `${s(f.joined, 'note')} joined into slurs`, f.breaths && `${s(f.breaths, 'breath')} added`, f.strums && `${s(f.strums, 'chord')} strummed`].filter(Boolean);
    if (did.length) out.push(`${did.join('; ').replace(/^./, (c) => c.toUpperCase())}.`);
    if (f.kept) out.push('It already had fades of its own, so those are kept.');
  }
  return out;
}
