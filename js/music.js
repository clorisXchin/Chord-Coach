// Music theory and chord detection. Pure functions: no DOM, so they can be tested in Node.

export const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

// Chord vocabulary. "need" = tones that must be clearly present for this quality to be chosen.
export const QUALITIES = {
  maj:  { iv: [0, 4, 7],      suffix: '',     name: 'major',            need: [4] },
  min:  { iv: [0, 3, 7],      suffix: 'm',    name: 'minor',            need: [3] },
  '7':  { iv: [0, 4, 7, 10],  suffix: '7',    name: 'dominant seventh', need: [4, 10] },
  maj7: { iv: [0, 4, 7, 11],  suffix: 'maj7', name: 'major seventh',    need: [4, 11] },
  m7:   { iv: [0, 3, 7, 10],  suffix: 'm7',   name: 'minor seventh',    need: [3, 10] },
  dim:  { iv: [0, 3, 6],      suffix: 'dim',  name: 'diminished',       need: [3, 6] },
  m7b5: { iv: [0, 3, 6, 10],  suffix: 'm7b5', name: 'half-diminished',  need: [3, 6, 10] },
  sus4: { iv: [0, 5, 7],      suffix: 'sus4', name: 'suspended fourth', need: [5, 7] },
  sus2: { iv: [0, 2, 7],      suffix: 'sus2', name: 'suspended second', need: [2, 7] },
};
// Small cost for rarer/more complex chords so that a plain triad wins a near tie.
const QUALITY_COST = { maj: 0, min: 0.005, '7': 0.03, maj7: 0.035, m7: 0.03, dim: 0.06, m7b5: 0.07, sus4: 0.05, sus2: 0.06 };

export function chordName(c) {
  if (!c || c.root < 0) return 'N.C.';
  return NOTE_NAMES[c.root] + QUALITIES[c.q].suffix;
}
export function chordPcs(c) {
  return QUALITIES[c.q].iv.map(i => (c.root + i) % 12);
}
export function simplifyQuality(q) {
  if (q === '7' || q === 'maj7' || q === 'sus4' || q === 'sus2') return 'maj';
  if (q === 'm7') return 'min';
  if (q === 'm7b5') return 'dim';
  return q;
}

function norm(v) {
  let s = 0;
  for (const x of v) s += x;
  return s > 0 ? v.map(x => x / s) : v.slice();
}

// ---------- Key detection (Krumhansl-Kessler profiles) ----------
const KK_MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
function corr(a, b) {
  const n = a.length;
  const ma = a.reduce((x, y) => x + y, 0) / n, mb = b.reduce((x, y) => x + y, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return da && db ? num / Math.sqrt(da * db) : 0;
}
export function keyScores(chroma) {
  const out = [];
  for (let t = 0; t < 12; t++) {
    const rot = i => chroma[(i + t) % 12];
    const c = Array.from({ length: 12 }, (_, i) => rot(i));
    out.push({ tonic: t, mode: 'major', score: corr(c, KK_MAJ) });
    out.push({ tonic: t, mode: 'minor', score: corr(c, KK_MIN) });
  }
  return out.sort((a, b) => b.score - a.score);
}
export function keyName(k) {
  return NOTE_NAMES[k.tonic] + (k.mode === 'minor' ? ' minor' : ' major');
}
function diatonicSet(k) {
  const steps = k.mode === 'minor' ? [0, 2, 3, 5, 7, 8, 10, 11] : [0, 2, 4, 5, 7, 9, 11]; // minor includes raised 7th
  return new Set(steps.map(s => (s + k.tonic) % 12));
}

// ---------- Chord scoring ----------
// chroma, bass: arrays of 12 non-negative numbers (any scale). keyPcs: Set of pitch classes or null.
export function scoreChords(chroma, bass, keyPcs, audio = false) {
  const c = norm(chroma), b = norm(bass);
  const results = [];
  for (let root = 0; root < 12; root++) {
    for (const q in QUALITIES) {
      const def = QUALITIES[q];
      const pcs = def.iv.map(i => (root + i) % 12);
      const inSet = new Set(pcs);
      // the "need" tones must be clearly present (filters out 7ths and sus chords that aren't really there)
      // soft penalty when a defining tone is weak or missing in this slice
      let miss = 0;
      // in real audio, overtones of the root and third look like 7ths, so 7ths need stronger evidence there
      for (const n of def.need) { const thr = audio && (n === 10 || n === 11) ? 0.15 : 0.08; miss += Math.max(0, thr - c[(root + n) % 12]) * 4; }
      if (b[root] < 0.2) miss += Math.max(0, 0.06 - c[root]) * 4;
      let fit = -miss;
      for (let pc = 0; pc < 12; pc++) fit += inSet.has(pc) ? c[pc] : -0.6 * c[pc];
      // a bass note on the root strongly supports the chord; on another chord tone (inversion) a little
      let bassFit = 0;
      for (let pc = 0; pc < 12; pc++) {
        if (pc === root) bassFit += 0.45 * b[pc];
        else if (inSet.has(pc)) bassFit += 0.12 * b[pc];
        else bassFit -= 0.15 * b[pc];
      }
      let keyFit = 0;
      if (keyPcs) { let all = true; for (const pc of pcs) if (!keyPcs.has(pc)) all = false; keyFit = all ? 0.04 : 0; }
      results.push({ root, q, score: fit + bassFit + keyFit - QUALITY_COST[q] });
    }
  }
  return results.sort((x, y) => y.score - x.score);
}

// Viterbi smoothing over segments. Each segment: {start,end,chroma,bass,energy}
export function detectChordSequence(segments, keyPcs, opts = {}) {
  const bpb = opts.beatsPerBar || 4, phase = opts.barPhase || 0;
  const costAt = i => { const p = ((i - phase) % bpb + bpb) % bpb; return p === 0 ? 0.12 : (bpb % 2 === 0 && p === bpb / 2) ? 0.5 : 1.2; };
  const states = [];
  for (let r = 0; r < 12; r++) for (const q in QUALITIES) states.push({ root: r, q });
  states.push({ root: -1, q: 'N' });
  const S = states.length, T = segments.length;
  if (!T) return [];
  const emit = segments.map(seg => {
    const arr = new Float64Array(S).fill(-0.5);
    if (seg.energy <= 1e-9 || seg.silent) { arr.fill(-1); arr[S - 1] = 0.5; return arr; }
    const scores = scoreChords(seg.chroma, seg.bass, keyPcs, opts.audio);
    for (const s of scores) arr[s.root * 9 + Object.keys(QUALITIES).indexOf(s.q)] = s.score;
    arr[S - 1] = -0.2; // "no chord" only wins when nothing fits
    return arr;
  });
  const dp = new Float64Array(S), back = [];
  for (let s = 0; s < S; s++) dp[s] = emit[0][s];
  for (let t = 1; t < T; t++) {
    let best = -Infinity, bestS = 0;
    for (let s = 0; s < S; s++) if (dp[s] > best) { best = dp[s]; bestS = s; }
    const bp = new Int16Array(S), nd = new Float64Array(S);
    // weight segment by its length relative to typical so very short segments matter less
    const w = 1;
    for (let s = 0; s < S; s++) {
      const stay = dp[s], move = best - costAt(segments[t].pos ?? t);
      if (stay >= move) { nd[s] = stay + w * emit[t][s]; bp[s] = s; }
      else { nd[s] = move + w * emit[t][s]; bp[s] = bestS; }
    }
    back.push(bp);
    dp.set(nd);
  }
  let s = 0, best = -Infinity;
  for (let i = 0; i < S; i++) if (dp[i] > best) { best = dp[i]; s = i; }
  const path = new Array(T);
  path[T - 1] = s;
  for (let t = T - 1; t > 0; t--) { s = back[t - 1][s]; path[t - 1] = s; }
  // merge
  const out = [];
  for (let t = 0; t < T; t++) {
    const st = states[path[t]];
    const last = out[out.length - 1];
    if (last && last.root === st.root && last.q === st.q) last.end = segments[t].end;
    else out.push({ start: segments[t].start, end: segments[t].end, root: st.root, q: st.q });
  }
  const res = out.filter(c => c.root >= 0 || c.end - c.start > 0.01);
  return opts.withScore ? { chords: res, score: best } : res;
}

// ---------- Build segments from note lists ----------
// notes: [{t, d, p, v}] seconds; beats: array of beat times (ascending)
export function segmentsFromNotes(notes, beats, extraChroma) {
  const segs = [];
  const sorted = notes.slice().sort((a, b) => a.t - b.t);
  const beatLen = median(beats.slice(1).map((b, i) => b - beats[i])) || 0.5;
  let lo = 0;
  for (let i = 0; i < beats.length - 1; i++) {
    const s = beats[i], e = beats[i + 1];
    const chroma = new Array(12).fill(0), bass = new Array(12).fill(0);
    while (lo < sorted.length && sorted[lo].t + Math.max(sorted[lo].d, beatLen) < s - 8) lo++;
    const active = [];
    for (let j = lo; j < sorted.length && sorted[j].t < e; j++) {
      const n = sorted[j];
      // a short note still rings for about a beat on a piano, at lower weight
      const ring = Math.max(n.d, beatLen * 0.9);
      const ovHeld = Math.min(e, n.t + n.d) - Math.max(s, n.t);
      const ovRing = Math.min(e, n.t + ring) - Math.max(s, n.t);
      if (ovRing <= 0) continue;
      const ov = Math.max(0, ovHeld) + 0.5 * Math.max(0, ovRing - Math.max(0, ovHeld));
      if (ovHeld > 0) active.push(n);
      const struck = n.t >= s - 0.03 ? 1.0 : 0.7;
      // where in the beat it starts: notes on the beat are more likely chord tones than in-between notes
      const phase = (n.t - s) / (e - s);
      const onBeat = n.t < s - 0.03 || phase < 0.15 ? 1 : 0.6;
      const reg = n.p < 36 ? 0.8 : n.p >= 84 ? 0.5 : n.p >= 72 ? 0.7 : 1;
      chroma[n.p % 12] += ov * (0.3 + 0.7 * (n.v ?? 0.7)) * struck * onBeat * reg;
    }
    for (let k = 0; k < 8; k++) {
      const tt = s + (e - s) * (k + 0.5) / 8;
      let low = null;
      for (const n of active) if (n.t <= tt + 0.02 && n.t + n.d > tt && n.p < 60 && (!low || n.p < low.p)) low = n;
      if (low) bass[low.p % 12] += 1;
    }
    if (extraChroma) {
      const ex = extraChroma(s, e);
      if (ex) {
        const cn = norm(chroma), en = norm(ex.chroma), bn = norm(bass), ebn = norm(ex.bass);
        const has = chroma.some(x => x > 0);
        const wN = has ? ex.noteWeight : 0;
        const hasB = bass.some(x => x > 0);
        for (let k = 0; k < 12; k++) {
          chroma[k] = wN * cn[k] + (1 - wN) * en[k];
          bass[k] = (hasB ? 0.4 : 0) * bn[k] + (hasB ? 0.6 : 1) * ebn[k];
        }
      }
    }
    const energy = chroma.reduce((a, b) => a + b, 0);
    segs.push({ start: s, end: e, chroma, bass, energy, pos: i, silent: extraChroma ? !!(extraChroma(s, e) || {}).silent : false });
  }
  return segs;
}

// Choose the key from chords + overall pitch content.
export function chooseKey(totalChroma, chords) {
  const cands = keyScores(totalChroma).slice(0, 6);
  let best = null;
  for (const k of cands) {
    const dia = diatonicSet(k);
    let tot = 0, inKey = 0, tonic = 0;
    for (const c of chords) {
      if (c.root < 0) continue;
      const len = c.end - c.start; tot += len;
      if (chordPcs(c).every(pc => dia.has(pc))) inKey += len;
      if (c.root === k.tonic && ((k.mode === 'major') === (c.q === 'maj' || c.q === 'maj7' || c.q === '7'))) tonic += len;
    }
    const sc = k.score + (tot ? 0.6 * inKey / tot + 0.5 * tonic / tot : 0);
    // first/last chord being the tonic is a strong hint
    const firstLast = chords.filter(c => c.root >= 0);
    let bonus = 0;
    if (firstLast.length) {
      if (firstLast[0].root === k.tonic) bonus += 0.08;
      if (firstLast[firstLast.length - 1].root === k.tonic) bonus += 0.12;
    }
    if (!best || sc + bonus > best.sc) best = { tonic: k.tonic, mode: k.mode, sc: sc + bonus };
  }
  return { tonic: best.tonic, mode: best.mode };
}

// Full pipeline for note-based input (MIDI). Returns {key, chords}
export function analyzeNotes(notes, beats, extraChroma, opts = {}) {
  const segs = segmentsFromNotes(notes, beats, extraChroma);
  const total = new Array(12).fill(0);
  for (const s of segs) { const n = norm(s.chroma); for (let i = 0; i < 12; i++) total[i] += n[i] * (s.end - s.start); }
  const typical = median(segs.map(s => s.end - s.start)) || 0.5;
  const bpb = opts.beatsPerBar || 4;
  const phases = opts.barPhase != null ? [opts.barPhase] : Array.from({ length: bpb }, (_, i) => i);
  // pass 1 without key: also find where bars start if we don't know
  // bar lines usually sit where the harmony changes most: measure change between the 2 beats before and after each beat
  const nov = new Array(bpb).fill(0);
  if (phases.length > 1) {
    const avg = (a, b) => { const v = new Array(12).fill(0); for (let i = Math.max(0, a); i < Math.min(segs.length, b); i++) { const n = norm(segs[i].chroma); for (let k = 0; k < 12; k++) v[k] += n[k]; } return v; };
    const cos = (u, v) => { let d = 0, a = 0, b = 0; for (let k = 0; k < 12; k++) { d += u[k] * v[k]; a += u[k] * u[k]; b += v[k] * v[k]; } return a && b ? d / Math.sqrt(a * b) : 1; };
    for (let i = 2; i < segs.length - 2; i++) nov[i % bpb] += 1 - cos(avg(i - 2, i), avg(i, i + 2));
  }
  const novMax = Math.max(...nov) || 1;
  let bestPhase = phases[0], bestScore = -Infinity, first = null;
  for (const ph of phases) {
    const r = detectChordSequence(segs, null, { typicalLen: typical, beatsPerBar: bpb, barPhase: ph, withScore: true, audio: !!extraChroma });
    const sc = r.score + (phases.length > 1 ? 2 * nov[ph] / novMax * Math.sqrt(segs.length) : 0);
    if (sc > bestScore) { bestScore = sc; bestPhase = ph; first = r.chords; }
  }
  const key = chooseKey(total, first);
  const chords = detectChordSequence(segs, diatonicSet(key), { typicalLen: typical, beatsPerBar: bpb, barPhase: bestPhase, audio: !!extraChroma });
  return { key, chords: tidyChords(chords, typical), barPhase: bestPhase };
}

function median(a) { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; }

// remove very short blips by merging them into the longer neighbour
function tidyChords(chords, beatLen) {
  let out = chords.slice();
  for (let pass = 0; pass < 2; pass++) {
    const res = [];
    for (let i = 0; i < out.length; i++) {
      const c = out[i];
      if (c.end - c.start < beatLen * 0.9 && res.length && i < out.length - 1) {
        res[res.length - 1].end = c.end; continue;
      }
      const last = res[res.length - 1];
      if (last && last.root === c.root && last.q === c.q) last.end = c.end;
      else res.push({ ...c });
    }
    out = res;
  }
  return out;
}

// ---------- Beats ----------
// From a MIDI tempo map: header.ticksToSeconds and ppq
export function beatsFromMidi(header, duration) {
  const beats = [];
  const ppq = header.ppq || 480;
  for (let tick = 0; ; tick += ppq) {
    const t = header.ticksToSeconds(tick);
    if (t > duration + 0.01) break;
    beats.push(t);
    if (beats.length > 20000) break;
  }
  if (beats.length < 2) beats.push(duration);
  return beats;
}

// ---------- Roman numerals and chord popularity ----------
const MAJ_DEG = { 0: 'I', 1: 'bII', 2: 'II', 3: 'bIII', 4: 'III', 5: 'IV', 6: '#IV', 7: 'V', 8: 'bVI', 9: 'VI', 10: 'bVII', 11: 'VII' };
const MIN_DEG = { 0: 'I', 1: 'bII', 2: 'II', 3: 'III', 4: '#III', 5: 'IV', 6: '#IV', 7: 'V', 8: 'VI', 9: '#VI', 10: 'VII', 11: '#VII' };
export function romanNumeral(c, key) {
  if (!c || c.root < 0) return '';
  const deg = (c.root - key.tonic + 12) % 12;
  let r = (key.mode === 'minor' ? MIN_DEG : MAJ_DEG)[deg];
  const minorish = c.q === 'min' || c.q === 'm7' || c.q === 'dim' || c.q === 'm7b5';
  if (minorish) r = r.replace(/[IV]+/, m => m.toLowerCase());
  const tail = { maj: '', min: '', '7': '7', maj7: 'maj7', m7: '7', dim: '°', m7b5: 'ø7', sus4: 'sus4', sus2: 'sus2' }[c.q];
  return r + tail;
}

// Popularity tiers by role in the key (based on large song surveys such as Hooktheory's)
export function chordPopularity(c, key) {
  if (!c || c.root < 0) return { tier: 'none', label: '', why: '' };
  const rn = romanNumeral(c, key);
  const base = rn.replace(/(7|maj7|°|ø7|sus4|sus2)$/, '');
  const T = (tier, label, why) => ({ tier, label, why, rn });
  if (key.mode === 'major') {
    if (['I', 'IV', 'V', 'vi'].includes(base)) return T(1, 'Very common', ROLE_MAJ[base]);
    if (['ii', 'iii'].includes(base)) return T(2, 'Common', ROLE_MAJ[base]);
    if (['bVII', 'iv', 'bVI', 'II', 'III', 'VI', 'bIII'].includes(base)) return T(3, 'Colourful', ROLE_MAJ[base] || 'Borrowed from outside the key for extra colour.');
    if (base === 'vii') return T(3, 'Less common', ROLE_MAJ.vii);
  } else {
    if (['i', 'iv', 'VI', 'VII', 'III'].includes(base)) return T(1, 'Very common', ROLE_MIN[base]);
    if (['v', 'V'].includes(base)) return T(2, 'Common', ROLE_MIN[base]);
    if (['ii', 'II', 'bII', 'IV'].includes(base)) return T(3, 'Colourful', ROLE_MIN[base] || 'Adds a special colour in minor keys.');
  }
  return T(4, 'Rare', 'Outside the usual chords of this key. It adds surprise, or the song changes key here.');
}
const ROLE_MAJ = {
  I: 'The "home" chord. Songs usually start and end here, so it feels settled.',
  IV: 'The "moving away" chord. It feels open and hopeful, and often comes right after home.',
  V: 'The "tension" chord. It pulls strongly back to home (I). Almost every pop song uses it.',
  vi: 'The sad cousin of home. It shares two notes with I, and is the base of countless ballads.',
  ii: 'A soft "pre-tension" chord. It usually leads to V, as in the jazz move ii-V-I.',
  iii: 'A gentle, slightly dreamy chord. Less used, often between I and IV or vi.',
  vii: 'An unstable chord that wants to go home to I. Rare in pop.',
  bVII: 'Borrowed from the minor side. Very popular in rock (think big, open endings).',
  iv: 'A minor IV borrowed from the minor key. Gives a bittersweet, emotional feel.',
  bVI: 'A borrowed chord that sounds epic and cinematic.',
  II: 'A major II pushes towards V (it is "V of V"). Adds a lift before the tension chord.',
  III: 'A major III pushes towards vi (it is "V of vi"). Common in soul and ballads.',
  VI: 'A major VI pushes towards ii. Common in older pop and jazz.',
  bIII: 'Borrowed from the minor key. Adds a bold, bluesy colour.',
};
const ROLE_MIN = {
  i: 'The "home" chord of a minor song. It feels settled but dark.',
  iv: 'The "moving away" chord in minor. Sad and heavy.',
  VI: 'A warm major chord inside a minor key. Hugely common in modern pop.',
  VII: 'A major chord a step below home. Rock and pop love the VI-VII-i climb.',
  III: 'The relative major. It brightens a minor song for a moment.',
  v: 'A soft minor "tension" chord. Gentle pull back home.',
  V: 'The strong "tension" chord, made major so it pulls hard back to home (i).',
  ii: 'An unstable chord that leads to V in minor keys.',
  II: 'A bright, unexpected chord in minor. Often leads to V.',
  bII: 'The "Neapolitan" chord. Dramatic and classical-sounding.',
  IV: 'A major IV in a minor song (Dorian sound). Common in funk and soul.',
};

export const FAMOUS_PROGRESSIONS = [
  { seq: ['I', 'V', 'vi', 'IV'], name: 'The "four chord song" (I–V–vi–IV)', note: 'Used in "Let It Be" and hundreds of pop hits.' },
  { seq: ['vi', 'IV', 'I', 'V'], name: 'The sad pop loop (vi–IV–I–V)', note: 'The same four chords as above, starting on the sad chord.' },
  { seq: ['I', 'vi', 'IV', 'V'], name: 'The 50s progression (I–vi–IV–V)', note: 'The doo-wop sound, as in "Stand by Me".' },
  { seq: ['ii', 'V', 'I'], name: 'The jazz turnaround (ii–V–I)', note: 'The most important move in jazz.' },
  { seq: ['I', 'IV', 'V'], name: 'Three-chord rock (I–IV–V)', note: 'The base of blues, rock and folk.' },
  { seq: ['IV', 'V', 'iii', 'vi'], name: 'The "royal road" (IV–V–iii–vi)', note: 'Very popular in J-pop and anime songs.' },
  { seq: ['i', 'VI', 'III', 'VII'], name: 'The minor pop loop (i–VI–III–VII)', note: 'Epic and emotional, common in modern pop.' },
  { seq: ['i', 'VII', 'VI', 'VII'], name: 'The minor rock climb (i–VII–VI–VII)', note: 'Heard in many rock anthems.' },
  { seq: ['vi', 'IV', 'V', 'I'], name: 'Pop ending (vi–IV–V–I)', note: 'Builds up and lands home.' },
  { seq: ['I', 'V', 'vi', 'iii', 'IV'], name: 'Canon progression (start)', note: 'From Pachelbel\'s Canon, used in many wedding songs.' },
];
export function findProgressions(chords, key) {
  const rns = [];
  for (const c of chords) {
    if (c.root < 0) continue;
    const r = romanNumeral({ root: c.root, q: simplifyQuality(c.q) }, key).replace(/°$/, '');
    if (rns[rns.length - 1] !== r) rns.push(r);
  }
  const found = [];
  for (const p of FAMOUS_PROGRESSIONS) {
    let count = 0;
    for (let i = 0; i + p.seq.length <= rns.length; i++) {
      if (p.seq.every((x, j) => rns[i + j] === x)) count++;
    }
    if (count) found.push({ ...p, count });
  }
  return found.sort((a, b) => b.count - a.count);
}

// ---------- Arrangement: two levels ----------
// melody = top line; returns notes [{t,d,p,v}]
export function extractMelody(notes, opts = {}) {
  const minP = opts.minPitch ?? 57;
  const cand = notes.filter(n => n.p >= minP && n.d >= (opts.minDur ?? 0.06) && (n.v ?? 1) >= (opts.minVel ?? 0)).sort((a, b) => a.t - b.t || b.p - a.p);
  const out = [];
  for (const n of cand) {
    const last = out[out.length - 1];
    if (last && n.t - last.t < 0.05) { if (n.p > last.p) out[out.length - 1] = { ...n }; continue; }
    if (last && last.t + last.d > n.t) {
      // overlapping: a held lower note under a new higher note is harmony, not melody
      if (n.p < last.p - 2 && n.t < last.t + last.d - 0.05) continue;
      last.d = Math.max(0.05, n.t - last.t);
    }
    out.push({ ...n });
  }
  return out;
}

// Keep only melody notes near beats (for the simple level), and lengthen them to fill gaps.
export function simplifyMelody(mel, beats) {
  if (!beats || beats.length < 2) return mel;
  const beatLen = median(beats.slice(1).map((b, i) => b - beats[i]));
  const near = t => { let lo = 0, hi = beats.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (beats[m] <= t) lo = m; else hi = m; } return Math.min(Math.abs(t - beats[lo]), Math.abs(beats[hi] - t)); };
  const kept = mel.filter(n => near(n.t) < beatLen * 0.18 || n.d >= beatLen * 0.9);
  for (let i = 0; i < kept.length; i++) {
    const next = kept[i + 1];
    const maxEnd = next ? next.t : kept[i].t + beatLen * 2;
    kept[i] = { ...kept[i], d: Math.max(kept[i].d, Math.min(maxEnd - kept[i].t, beatLen * 2) - 0.02) };
  }
  return kept;
}

// Voicing for the left hand. full: root position with all tones. simple: triad, closest inversion to previous.
export function voiceChord(c, level, prev) {
  const q = level === 'simple' ? simplifyQuality(c.q) : c.q;
  const iv = QUALITIES[q].iv;
  if (level !== 'simple') {
    let root = 48 + c.root; // C3..B3
    if (root > 55) root -= 12; // keep it low enough: G2..F#3
    return iv.map(i => root + i);
  }
  // simple: try inversions within 48..67, pick the one closest to the previous chord (or to E3/G3 centre)
  const pcs = iv.map(i => (c.root + i) % 12);
  const options = [];
  for (let base = 45; base <= 60; base++) {
    if (!pcs.includes(base % 12)) continue;
    const v = [base];
    for (let k = 1; k < pcs.length; k++) {
      // next chord tone above the last note
      let n = v[v.length - 1] + 1;
      while (!pcs.includes(n % 12) || v.some(x => x % 12 === n % 12)) n++;
      v.push(n);
    }
    if (v[v.length - 1] - v[0] <= 9 && v[v.length - 1] <= 66) options.push(v);
  }
  const ref = prev && prev.length ? prev : [52, 55, 60];
  const dist = v => v.reduce((s, x, i) => s + Math.abs(x - (ref[i] ?? ref[ref.length - 1])), 0);
  options.sort((a, b) => dist(a) - dist(b));
  return options[0] || iv.map(i => 48 + c.root + i);
}

export function leftHandFingers(voicing) {
  if (voicing.length === 4) return [5, 3, 2, 1];
  if (voicing.length === 3) return (voicing[1] - voicing[0] >= 5) ? [5, 2, 1] : [5, 3, 1];
  return voicing.map((_, i, a) => [5, 3, 1][Math.min(i, 2)]);
}

const BLACK = new Set([1, 3, 6, 8, 10]);
export const isBlack = p => BLACK.has(((p % 12) + 12) % 12);

// Right-hand melody fingering with a sliding five-finger position.
export function rightHandFingers(mel) {
  const out = [];
  let anchor = null; // pitch under the thumb
  const fingerFor = (off) => (off <= 0 ? 1 : off <= 2 ? 2 : off <= 4 ? 3 : off <= 5 ? 4 : 5);
  for (let i = 0; i < mel.length; i++) {
    const p = mel[i].p, next = mel[i + 1]?.p;
    if (anchor === null || p < anchor || p > anchor + 7) {
      const goingUp = next !== undefined ? next >= p : true;
      if (anchor === null) anchor = p - 2; // start on finger 2 or 3 so there is room both ways
      else if (p > anchor + 7) anchor = goingUp ? p : p - 7;
      else anchor = goingUp ? p : p - 7 + 0; // moving down: land the 5th finger if more notes go down? keep thumb low
      if (p < anchor) anchor = p;
      if (isBlack(anchor) && anchor === p) anchor = p - 1; // avoid thumb on black keys
    }
    out.push(fingerFor(p - anchor));
  }
  return out;
}

// Fit pitches into the keyboard range by octaves
export function fitRange(p, lo, hi) {
  while (p < lo) p += 12;
  while (p > hi) p -= 12;
  return p;
}

// Build the playable arrangement for a level. Returns {events:[{t,d,p,hand,finger,chordIdx}], chords}
export function arrange(song, level, range, opts = {}) {
  const [lo, hi] = range;
  const events = [];
  const beats = song.beats;
  const beatLen = beats.length > 1 ? median(beats.slice(1).map((b, i) => b - beats[i])) : 0.5;
  // bars: assume 4 beats per bar unless given
  const bpb = song.beatsPerBar || 4;
  const barStarts = beats.filter((_, i) => i % bpb === 0);
  if (!opts.chordsOnly) {
    let mel = extractMelody(song.notes, { minVel: song.source === 'mp3' ? 0.25 : 0 });
    if (level === 'simple') mel = simplifyMelody(mel, beats);
    const fingers = rightHandFingers(mel);
    mel.forEach((n, i) => events.push({ t: n.t, d: n.d, p: fitRange(n.p, Math.max(lo, 60), hi), hand: 'R', finger: fingers[i] }));
  }
  let prev = null;
  song.chords.forEach((c, ci) => {
    if (c.root < 0) return;
    const v = voiceChord(c, level, prev).map(p => fitRange(p, lo, Math.min(hi, 72)));
    prev = v;
    const f = leftHandFingers(v);
    // strike times: chord start, plus each bar line (full) or every 2 bars (simple) while it lasts
    const strikes = [c.start];
    const every = level === 'simple' ? 2 : 1;
    let k = 0;
    for (const b of barStarts) {
      if (b > c.start + beatLen * 0.5 && b < c.end - beatLen * 0.5) { if (++k % every === 0) strikes.push(b); }
    }
    strikes.forEach((s, si) => {
      const e = si + 1 < strikes.length ? strikes[si + 1] : c.end;
      v.forEach((p, j) => events.push({ t: s, d: Math.max(0.1, e - s - 0.03), p, hand: 'L', finger: f[j], chordIdx: ci }));
    });
  });
  events.sort((a, b) => a.t - b.t || a.p - b.p);
  return events;
}

// ---------- Compact storage of notes ----------
export function packNotes(notes) {
  return notes.map(n => [Math.round(n.t * 1000).toString(36), Math.max(1, Math.round(n.d * 1000)).toString(36), n.p.toString(36), Math.round((n.v ?? 0.7) * 99).toString(36)].join(',')).join(';');
}
export function unpackNotes(s) {
  if (!s) return [];
  return s.split(';').map(x => { const [t, d, p, v] = x.split(','); return { t: parseInt(t, 36) / 1000, d: parseInt(d, 36) / 1000, p: parseInt(p, 36), v: parseInt(v, 36) / 99 }; });
}
