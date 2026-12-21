# How loudness moves inside held notes, from URMP's solo takes. Needs numpy.
# python3 held-notes.py FOLDER   (urmp_XX_solo_ddsp_conditioning_*_unbatched files, named by instrument: vn-0, fl-3...)
import glob, os, struct, sys
import numpy as np
import tfr

FAMILY = dict(vn='strings', va='strings', vc='strings', db='strings', fl='wind', ob='wind', cl='wind', sax='wind', bn='wind', tpt='brass', hn='brass', tbn='brass', tba='brass')
SKIP = ('audio', 'note_active_velocities', 'note_onsets', 'note_offsets', 'note_active_frame_indices')
np.set_printoptions(precision=1, suppress=True, linewidth=150)

def notes(b):
    out = []
    for f, v in tfr.fields(b):
        if f == 8 and not isinstance(v, int):
            d = dict(tfr.fields(v))
            sec = lambda k: struct.unpack('<d', d[k])[0] if k in d else 0.0
            out.append((sec(3), sec(4)))
    return sorted(out)

shapes, seen = {}, set()
for path in sorted(glob.glob(os.path.join(sys.argv[1], '*'))):
    for r in tfr.records(path):
        e = tfr.example(r, SKIP)
        take = e['recording_id'][0]
        if take in seen: continue
        seen.add(take)
        loud = np.convolve(e['loudness_db'], np.ones(13) / 13, 'same')  # 250 a second
        n = notes(e['sequence'][0])
        for (a, b), (c, _) in zip(n, n[1:]):
            s = loud[int(a * 250):int(b * 250)]
            if b - a < 0.8 or np.percentile(s, 80) < np.percentile(loud, 90) - 25: continue
            q = np.array([x.mean() for x in np.array_split(s, 10)])
            shapes.setdefault((FAMILY[os.path.basename(path).split('-')[0]], 'last' if c - b > 0.15 else 'joined'), []).append(q - np.percentile(q, 80))
print(len(seen), 'takes')
for k, v in sorted(shapes.items()): print(*k, len(v), 'notes', np.median(v, 0))
