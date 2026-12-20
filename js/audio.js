// Audio analysis in the browser: decode, chroma (pitch-class energy) and beat tracking. Runs on the viewer's computer.
import { analyzeNotes } from './music.js';

export const SR = 22050;

export async function decodeToMono22k(arrayBuffer) {
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC();
  let buf;
  try { buf = await ctx.decodeAudioData(arrayBuffer.slice(0)); } finally { ctx.close?.(); }
  const len = Math.ceil(buf.duration * SR);
  const off = new OfflineAudioContext(1, len, SR);
  const src = off.createBufferSource();
  src.buffer = buf;
  src.connect(off.destination);
  src.start();
  const out = await off.startRendering();
  return out.getChannelData(0).slice();
}

// in-place radix-2 FFT
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

// Frame-wise treble and bass chroma, plus an onset-strength envelope for beat tracking.
export async function audioFeatures(x, onProgress) {
  const N = 8192, hop = 2048;
  const win = new Float32Array(N).map((_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));
  const frames = Math.max(1, Math.floor((x.length - N) / hop) + 1);
  // map FFT bins to semitones (MIDI numbers)
  const binMidi = new Int16Array(N / 2).fill(-1);
  for (let k = 1; k < N / 2; k++) {
    const f = k * SR / N;
    if (f < 30 || f > 4200) continue;
    const midi = 69 + 12 * Math.log2(f / 440), r = Math.round(midi);
    if (Math.abs(midi - r) <= 0.4) binMidi[k] = r;
  }
  const chroma = [], bass = [];
  const re = new Float32Array(N), im = new Float32Array(N), mag = new Float32Array(N / 2);
  const S = new Float32Array(128);
  const HARM = [[12, 0.5], [19, 0.4], [24, 0.3], [28, 0.25], [31, 0.2]]; // overtone offsets in semitones and how much to remove
  for (let fi = 0; fi < frames; fi++) {
    const o = fi * hop;
    for (let i = 0; i < N; i++) { re[i] = (x[o + i] || 0) * win[i]; im[i] = 0; }
    fft(re, im);
    for (let k = 0; k < N / 2; k++) mag[k] = Math.hypot(re[k], im[k]);
    S.fill(0);
    for (let k = 2; k < N / 2 - 1; k++) {
      const m = binMidi[k];
      if (m < 0) continue;
      // only spectral peaks: reduces smearing from noise and drums
      if (mag[k] < mag[k - 1] || mag[k] < mag[k + 1]) continue;
      if (mag[k] > S[m]) S[m] = mag[k];
    }
    // remove overtones: a low note's 2nd, 3rd... harmonics look like extra notes (fake 7ths and 9ths)
    for (let m = 24; m < 108; m++) {
      if (S[m] <= 0) continue;
      for (const [d, w] of HARM) if (m + d < 128) S[m + d] = Math.max(0, S[m + d] - w * S[m]);
    }
    const c = new Float32Array(12), b = new Float32Array(12);
    for (let m = 28; m < 100; m++) {
      if (S[m] <= 0) continue;
      const v = Math.log1p(S[m] * 2);
      if (m < 50) b[m % 12] += v;
      if (m >= 45) c[m % 12] += v * (m >= 84 ? 0.6 : 1);
    }
    chroma.push(c); bass.push(b);
    if (fi % 64 === 0) { onProgress?.(fi / frames); await new Promise(r => setTimeout(r, 0)); }
  }
  // onset envelope from a smaller STFT (512 hop ~23 ms) using log-energy flux in bands
  const n2 = 1024, h2 = 512;
  const f2 = Math.max(1, Math.floor((x.length - n2) / h2) + 1);
  const env = new Float32Array(f2);
  const w2 = new Float32Array(n2).map((_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n2));
  let prev = new Float32Array(n2 / 2);
  const r2 = new Float32Array(n2), i2 = new Float32Array(n2);
  for (let fi = 0; fi < f2; fi++) {
    const o = fi * h2;
    for (let i = 0; i < n2; i++) { r2[i] = (x[o + i] || 0) * w2[i]; i2[i] = 0; }
    fft(r2, i2);
    let flux = 0;
    const cur = new Float32Array(n2 / 2);
    for (let k = 1; k < n2 / 2; k++) { cur[k] = Math.log1p(100 * Math.hypot(r2[k], i2[k])); const d = cur[k] - prev[k]; if (d > 0) flux += d; }
    env[fi] = flux; prev = cur;
    if (fi % 512 === 0) await new Promise(r => setTimeout(r, 0));
  }
  return { chroma, bass, hopSec: hop / SR, winSec: N / SR, env, envHop: h2 / SR };
}

// Tempo by autocorrelation, then dynamic-programming beat tracking (Ellis 2007).
export function trackBeats(env, envHop, duration) {
  const n = env.length;
  // normalise: subtract local mean
  const e = new Float32Array(n);
  const W = 16;
  for (let i = 0; i < n; i++) {
    let s = 0, c = 0;
    for (let j = Math.max(0, i - W); j < Math.min(n, i + W); j++) { s += env[j]; c++; }
    e[i] = Math.max(0, env[i] - s / c);
  }
  const minLag = Math.round(60 / 200 / envHop), maxLag = Math.round(60 / 55 / envHop);
  let bestLag = Math.round(0.5 / envHop), best = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += e[i] * e[i - lag];
    s /= (n - lag);
    const bpm = 60 / (lag * envHop);
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 110) / 0.9) ** 2); // prefer ~110 bpm
    if (s * prior > best) { best = s * prior; bestLag = lag; }
  }
  const period = bestLag;
  // DP
  const score = new Float32Array(n), back = new Int32Array(n).fill(-1);
  const alpha = 400;
  for (let i = 0; i < n; i++) {
    let bestPrev = 0, bp = -1;
    const lo = i - Math.round(2 * period), hi = i - Math.round(period / 2);
    for (let j = Math.max(0, lo); j <= hi; j++) {
      const tight = -alpha * Math.log((i - j) / period) ** 2;
      const v = score[j] + tight;
      if (v > bestPrev || bp < 0) { bestPrev = v; bp = j; }
    }
    score[i] = e[i] + (bp >= 0 ? Math.max(0, bestPrev) : 0);
    back[i] = bp >= 0 && bestPrev > 0 ? bp : -1;
  }
  let i = 0, m = -Infinity;
  for (let k = Math.max(0, n - Math.round(period * 2)); k < n; k++) if (score[k] > m) { m = score[k]; i = k; }
  const beats = [];
  while (i >= 0) { beats.push(i * envHop); i = back[i]; }
  beats.reverse();
  // fill gaps before the first and after the last beat
  const p = period * envHop;
  while (beats.length && beats[0] - p > -0.01) beats.unshift(Math.max(0, beats[0] - p));
  if (beats[0] > 0.001) beats.unshift(0);
  while (beats[beats.length - 1] + p < duration) beats.push(beats[beats.length - 1] + p);
  beats.push(duration);
  return { beats, bpm: 60 / p };
}

// Whole mp3 pipeline. onStage(label, fraction)
export async function analyzeAudio(arrayBuffer, onStage) {
  onStage('Reading the audio', 0);
  const x = await decodeToMono22k(arrayBuffer);
  const duration = x.length / SR;
  onStage('Listening for chords and rhythm', 0);
  const feats = await audioFeatures(x, p => onStage('Listening for chords and rhythm', p));
  const { beats, bpm } = trackBeats(feats.env, feats.envHop, duration);
  const notes = [];
  onStage('Working out the chords', 0.5);
  let g2 = 0; for (let i = 0; i < x.length; i += 16) g2 += x[i] * x[i];
  const globalRms = Math.sqrt(g2 / Math.max(1, x.length / 16));
  // audio chroma averaged over each beat (frame centre inside the beat)
  const extra = (s, e) => {
    const c = new Array(12).fill(0), b = new Array(12).fill(0);
    let k = 0;
    for (let i = 0; i < feats.chroma.length; i++) {
      const centre = i * feats.hopSec + feats.winSec / 2;
      if (centre < s || centre >= e) continue;
      for (let j = 0; j < 12; j++) { c[j] += feats.chroma[i][j]; b[j] += feats.bass[i][j]; }
      k++;
    }
    if (!k) { // beat shorter than a frame: nearest frame
      const i = Math.min(feats.chroma.length - 1, Math.max(0, Math.round(((s + e) / 2 - feats.winSec / 2) / feats.hopSec)));
      for (let j = 0; j < 12; j++) { c[j] = feats.chroma[i][j]; b[j] = feats.bass[i][j]; }
    }
    // sharpen: subtract the floor so noise doesn't count
    const sharpen = v => { const mn = Math.min(...v), mx = Math.max(...v); return v.map(z => Math.max(0, z - mn - 0.25 * (mx - mn))); };
    // silence check from the raw samples
    let e2 = 0, cnt = 0;
    for (let i = Math.floor(s * SR); i < Math.min(x.length, Math.floor(e * SR)); i += 8) { e2 += x[i] * x[i]; cnt++; }
    const rms = Math.sqrt(e2 / Math.max(1, cnt));
    return { chroma: sharpen(c), bass: sharpen(b), noteWeight: 0.35, silent: rms < globalRms * 0.08 };
  };
  const { key, chords, barPhase } = analyzeNotes(notes, beats, extra);
  return { notes, beats, bpm, key, chords, duration, barPhase };
}
