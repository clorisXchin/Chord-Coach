import {
  NOTE_NAMES, QUALITIES, chordName, chordPcs, keyName, romanNumeral, chordPopularity, findProgressions,
  arrange, analyzeNotes, beatsFromMidi, packNotes, unpackNotes, isBlack, simplifyQuality, voiceChord, leftHandFingers,
} from './music.js';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = t => { t = Math.max(0, t); return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`; };
function toast(msg) { const t = $('toast'); t.textContent = msg; t.style.display = 'block'; clearTimeout(toast.h); toast.h = setTimeout(() => (t.style.display = 'none'), 3500); }

const RANGES = { 49: [36, 84], 61: [36, 96], 76: [28, 103], 88: [21, 108] };

const state = {
  song: null, level: 'full', show: 'both', speed: 1, kb: 61,
  events: [], now: 0, playing: false, step: false, loop: null, sound: 'piano',
  origUrl: null, stepWait: null, pressed: new Set(), mine: 'none', hits: 0, misses: 0, flash: 0,
};
let prefs = {};
try { prefs = JSON.parse(localStorage.getItem('cc-prefs') || '{}'); } catch {}
if (prefs.kb) state.kb = prefs.kb;
if (prefs.level) state.level = prefs.level;
const savePrefs = () => { try { localStorage.setItem('cc-prefs', JSON.stringify({ kb: state.kb, level: state.level })); } catch {} };

// ---------------- Views ----------------
function showView(v) {
  if (!['practice', 'songs', 'convert'].includes(v)) v = 'practice';
  document.querySelectorAll('.view').forEach(s => s.classList.toggle('cur', s.id === 'v-' + v));
  document.querySelectorAll('nav a').forEach(a => a.classList.toggle('cur', a.dataset.view === v));
  if (v === 'songs') renderSongList();
  if (v === 'practice') requestAnimationFrame(resize);
}
addEventListener('hashchange', () => showView(location.hash.slice(1)));

// ---------------- Sound ----------------
let actx = null, master = null;
const voices = new Set();
function audioCtx() {
  if (!actx) {
    actx = new (window.AudioContext || window.webkitAudioContext)();
    master = actx.createGain(); master.gain.value = 0.5;
    const comp = actx.createDynamicsCompressor();
    master.connect(comp); comp.connect(actx.destination);
  }
  if (actx.state === 'suspended') actx.resume();
  return actx;
}
function playNote(p, when, dur, vel = 0.7) {
  const ctx = audioCtx();
  const f = 440 * 2 ** ((p - 69) / 12);
  const g = ctx.createGain();
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = Math.min(9000, f * 6);
  const o1 = ctx.createOscillator(), o2 = ctx.createOscillator(), g2 = ctx.createGain();
  o1.type = 'triangle'; o1.frequency.value = f;
  o2.type = 'sine'; o2.frequency.value = f * 2; g2.gain.value = 0.25;
  o1.connect(g); o2.connect(g2); g2.connect(g); g.connect(lp); lp.connect(master);
  const peak = 0.22 * vel, end = when + Math.max(0.08, dur);
  g.gain.setValueAtTime(0, when);
  g.gain.linearRampToValueAtTime(peak, when + 0.008);
  g.gain.exponentialRampToValueAtTime(peak * 0.35, when + Math.min(0.9, dur * 0.8 + 0.1));
  g.gain.setTargetAtTime(0.0001, end, 0.08);
  o1.start(when); o2.start(when); o1.stop(end + 0.5); o2.stop(end + 0.5);
  const v = { o1, o2, g };
  voices.add(v);
  o1.onended = () => voices.delete(v);
}
function stopAllVoices() {
  if (!actx) return;
  for (const v of voices) { try { v.g.gain.cancelScheduledValues(actx.currentTime); v.g.gain.setTargetAtTime(0, actx.currentTime, 0.02); v.o1.stop(actx.currentTime + 0.1); v.o2.stop(actx.currentTime + 0.1); } catch {} }
  voices.clear();
}
const origAudio = new Audio();
origAudio.preservesPitch = true;

// ---------------- Storage: account (db) with a device fallback ----------------
const store = { db: null, uid: null, mode: 'device' };
const LS_KEY = 'cc-songs';
function lsAll() { try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch { return {}; } }
function lsPut(doc) { const all = lsAll(); all[doc.id] = doc; try { localStorage.setItem(LS_KEY, JSON.stringify(all)); return true; } catch { return false; } }
function lsDel(id) { const all = lsAll(); delete all[id]; try { localStorage.setItem(LS_KEY, JSON.stringify(all)); } catch {} }
(async () => {
  try {
    const c = window.claude;
    if (!c?.use) return;
    const [db, user] = await Promise.all([c.use('db'), c.use('user')]);
    const uid = await user?.id?.();
    if (db && uid) { store.db = db; store.uid = uid; store.mode = 'account'; if (document.querySelector('#v-songs.cur')) renderSongList(); }
  } catch (e) { console.warn('storage', e); }
})();
function toDoc(song) {
  return {
    id: song.id, title: song.title, source: song.source, created: song.created, updated: Date.now(),
    duration: song.duration, bpm: song.bpm, beatsPerBar: song.beatsPerBar, barPhase: song.barPhase || 0,
    key: song.key, beats: song.beats.map(b => Math.round(b * 1000) / 1000),
    chords: song.chords.map(c => [Math.round(c.start * 1000) / 1000, Math.round(c.end * 1000) / 1000, c.root, c.q]),
    notes: packNotes(song.notes), progress: song.progress || {},
  };
}
function fromDoc(d) {
  return {
    id: d.id, title: d.title, source: d.source, created: d.created, duration: d.duration, bpm: d.bpm,
    beatsPerBar: d.beatsPerBar || 4, barPhase: d.barPhase || 0, key: d.key, beats: d.beats,
    chords: d.chords.map(([start, end, root, q]) => ({ start, end, root, q })), notes: unpackNotes(d.notes), progress: d.progress || {},
  };
}
async function saveSong(song) {
  const doc = toDoc(song);
  if (store.db) {
    try { await store.db.collection('data/users/' + store.uid).doc(song.id).set(doc); return 'account'; }
    catch (e) { console.warn('db save failed', e); }
  }
  return lsPut(doc) ? 'device' : 'none';
}
async function listSongs() {
  const out = new Map();
  for (const d of Object.values(lsAll())) out.set(d.id, { ...d, where: 'device' });
  if (store.db) {
    try {
      const snap = await Promise.race([store.db.collection('data/users/' + store.uid).get(), new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 10000))]);
      for (const s of snap.docs) if (s.exists) out.set(s.id, { ...s.data(), id: s.id, where: 'account' });
    } catch (e) { console.warn('db list failed', e); }
  }
  return [...out.values()].sort((a, b) => (b.updated || 0) - (a.updated || 0));
}
async function deleteSong(id) {
  lsDel(id);
  if (store.db) { try { await store.db.collection('data/users/' + store.uid).doc(id).delete(); } catch (e) { console.warn(e); } }
}

async function renderSongList() {
  const list = $('songList');
  $('storeWhere').textContent = store.mode === 'account' ? 'Saved to your Claude account, so they open on any device.' : 'Saved in this browser.';
  list.innerHTML = '<p class="small">Loading…</p>';
  const songs = await listSongs();
  $('songsEmpty').hidden = songs.length > 0;
  list.innerHTML = songs.map(s => `<div class="song">
      <h3>${esc(s.title)}</h3>
      <div class="small">${esc(s.key ? keyName(s.key) : '')} · ${esc(fmt(s.duration || 0))} · ${s.source === 'mp3' ? 'from mp3' : 'from MIDI'} · ${(s.chords || []).length} chord changes</div>
      <div class="small">${s.where === 'account' ? 'Saved to account' : 'Saved on this device'}</div>
      <div class="acts"><button class="primary" data-open="${esc(s.id)}">Practise</button><button data-del="${esc(s.id)}">Delete</button></div>
    </div>`).join('');
  list.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => {
    const d = songs.find(x => x.id === b.dataset.open);
    if (d) { openSong(fromDoc(d)); location.hash = 'practice'; }
  }));
  list.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', async () => {
    if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = 'Tap again to delete'; return; }
    await deleteSong(b.dataset.del); renderSongList();
  }));
}

// ---------------- Loading songs ----------------
function busy(on, stage = '', frac = 0) {
  $('busy').classList.toggle('open', on);
  if (stage) $('busyStage').textContent = stage;
  $('busyBar').style.width = Math.round(frac * 100) + '%';
}
async function fileId(buf) {
  try { const h = await crypto.subtle.digest('SHA-256', buf); return 's' + [...new Uint8Array(h)].slice(0, 10).map(b => b.toString(16).padStart(2, '0')).join(''); }
  catch { return 's' + Date.now().toString(36); }
}
async function handleFile(file) {
  if (!file) return;
  const buf = await file.arrayBuffer();
  const id = await fileId(buf);
  const title = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'My song';
  const isMidi = /\.(mid|midi)$/i.test(file.name) || /midi/.test(file.type);
  if (state.origUrl) { URL.revokeObjectURL(state.origUrl); state.origUrl = null; }
  // already processed? open the saved copy (no work, no cost)
  const saved = (await listSongs()).find(s => s.id === id);
  if (saved) {
    if (!isMidi) state.origUrl = URL.createObjectURL(file);
    openSong(fromDoc(saved)); toast('Opened your saved copy of this song.'); return;
  }
  try {
    let song;
    if (isMidi) song = await loadMidi(buf, id, title);
    else {
      state.origUrl = URL.createObjectURL(file);
      busy(true, 'Reading the audio…', 0);
      const { analyzeAudio } = await import('./audio.js');
      const stages = { 'Reading the audio': [0, 0.2], 'Listening for chords and rhythm': [0.2, 0.9], 'Working out the chords': [0.9, 1] };
      const r = await analyzeAudio(buf, (label, f) => { const [a, b] = stages[label] || [0, 1]; busy(true, label + '…', a + (b - a) * f); });
      song = { id, title, source: 'mp3', created: Date.now(), duration: r.duration, bpm: Math.round(r.bpm), beatsPerBar: 4, barPhase: r.barPhase, key: r.key, beats: r.beats, chords: r.chords, notes: r.notes };
    }
    busy(false);
    openSong(song);
    const where = await saveSong(song);
    toast(where === 'account' ? 'Saved to My songs (your account).' : where === 'device' ? 'Saved to My songs on this device.' : 'Could not save this song.');
  } catch (e) {
    console.error(e); busy(false);
    toast('Sorry, that file could not be read. Try another mp3 or a MIDI file.');
  }
}
async function loadMidi(buf, id, title) {
  busy(true, 'Reading the MIDI file…', 0.3);
  const Midi = window.Midi?.Midi || window.Midi;
  if (!Midi) throw new Error('MIDI reader did not load');
  const midi = new Midi(buf);
  const notes = [];
  for (const tr of midi.tracks) {
    if (tr.instrument?.percussion || tr.channel === 9) continue;
    for (const n of tr.notes) notes.push({ t: n.time, d: Math.max(0.03, n.duration), p: n.midi, v: n.velocity });
  }
  if (!notes.length) throw new Error('no notes');
  const duration = Math.max(...notes.map(n => n.t + n.d));
  const beats = beatsFromMidi(midi.header, duration + 0.5);
  const ts = midi.header.timeSignatures?.[0]?.timeSignature;
  const beatsPerBar = ts && ts[0] >= 2 && ts[0] <= 7 ? ts[0] : 4;
  busy(true, 'Working out the chords…', 0.7);
  await new Promise(r => setTimeout(r, 30));
  const { key, chords, barPhase } = analyzeNotes(notes, beats, null, { beatsPerBar, barPhase: 0 });
  const bpm = Math.round(midi.header.tempos?.[0]?.bpm || 120);
  return { id, title: midi.name && midi.name.length > 2 ? midi.name : title, source: 'midi', created: Date.now(), duration, bpm, beatsPerBar, barPhase, key, beats, chords, notes };
}

// An original demo: I–V–vi–IV in C with a simple tune (written for this app)
function demoSong() {
  const bpm = 92, b = 60 / bpm, prog = [[0, 'maj'], [7, 'maj'], [9, 'min'], [5, 'maj'], [0, 'maj'], [7, 'maj'], [5, 'maj'], [7, '7'], [9, 'min'], [5, 'maj'], [0, 'maj'], [7, 'maj'], [2, 'm7'], [7, '7'], [0, 'maj'], [0, 'maj']];
  const tune = [[76, 74, 72, 74], [74, 71, 67, 71], [72, 76, 79, 76], [77, 76, 74, 72], [76, 74, 72, 74], [74, 71, 74, 79], [77, 76, 77, 81], [79, 77, 76, 74], [76, 72, 69, 72], [72, 77, 76, 74], [72, 76, 79, 84], [83, 79, 74, 71], [72, 74, 77, 74], [71, 74, 77, 79], [76, 74, 72, 72], [72, 72, 72, 72]];
  const notes = [];
  prog.forEach(([r, q], i) => {
    const t0 = i * 4 * b;
    QUALITIES[q].iv.forEach(iv => { notes.push({ t: t0, d: 2 * b - 0.05, p: 48 + r + iv - (r > 7 ? 12 : 0), v: 0.55 }); notes.push({ t: t0 + 2 * b, d: 2 * b - 0.05, p: 48 + r + iv - (r > 7 ? 12 : 0), v: 0.5 }); });
    notes.push({ t: t0, d: 4 * b - 0.05, p: 36 + r, v: 0.6 });
    tune[i].forEach((p, k) => notes.push({ t: t0 + k * b, d: (i === 15 ? 4 : 1) * b - 0.04, p, v: 0.85 }));
  });
  notes.splice(notes.length - 3, 3);
  const duration = prog.length * 4 * b;
  const beats = Array.from({ length: prog.length * 4 + 1 }, (_, i) => i * b);
  const { key, chords } = analyzeNotes(notes, beats, null, { beatsPerBar: 4, barPhase: 0 });
  return { id: 'demo', title: 'Demo: Four Chord Practice', source: 'midi', created: Date.now(), duration, bpm, beatsPerBar: 4, barPhase: 0, key, beats, chords, notes };
}

// ---------------- Song view ----------------
function openSong(song) {
  stop();
  state.song = song;
  state.now = 0; state.loop = null; state.stepWait = null;
  $('emptyState').hidden = true; $('songView').hidden = false;
  $('songTitle').textContent = song.title;
  $('songMeta').textContent = `${keyName(song.key)} · ${song.bpm} BPM · ${fmt(song.duration)} · ${song.source === 'mp3' ? 'from mp3 (chords only)' : 'from MIDI'}`;
  $('soundGrp').querySelector('option[value=orig]').disabled = !state.origUrl;
  $('soundGrp').querySelector('option[value=both]').disabled = !state.origUrl;
  if (!state.origUrl && state.sound !== 'piano' && state.sound !== 'off') { state.sound = 'piano'; $('soundSel').value = 'piano'; }
  if (state.origUrl) origAudio.src = state.origUrl;
  $('seek').max = song.duration;
  const noMel = !song.notes.length;
  document.querySelector('[data-show=both]').disabled = noMel;
  document.querySelector('[data-mine=R]').disabled = noMel; document.querySelector('[data-mine=both]').disabled = noMel;
  if (noMel && (state.mine === 'R' || state.mine === 'both')) { state.mine = 'L'; setGroup('mine', 'L'); }
  resetScore(); $('playBtn').textContent = playLabel();
  if (noMel) { state.show = 'chords'; setGroup('show', 'chords'); }
  $('mp3Note').hidden = !noMel;
  rebuild();
  renderTimeline(); renderChordList(); renderProgressions();
  requestAnimationFrame(resize);
}
function rebuild() {
  if (!state.song) return;
  state.events = arrange(state.song, state.level, RANGES[state.kb], { chordsOnly: state.show === 'chords' });
  state.schedIdx = state.events.findIndex(e => e.t >= state.now);
  if (state.schedIdx < 0) state.schedIdx = state.events.length;
  updateSidebar(true);
}
function chordAt(t) {
  const cs = state.song?.chords || [];
  for (let i = 0; i < cs.length; i++) if (cs[i].start <= t + 0.02 && t < cs[i].end - 0.02) return i;
  return -1;
}
let runs = [];
function renderTimeline() {
  const cs = state.song.chords;
  runs = [];
  cs.forEach((c, i) => {
    if (c.root < 0) return;
    const name = dispName(c), last = runs[runs.length - 1];
    if (last && last.name === name && last.end === i - 1) last.end = i; else runs.push({ name, start: i, end: i, c });
  });
  $('timeline').innerHTML = runs.map((r, k) => `<button data-k="${k}">${esc(r.name)}<small>${esc(romanNumeral(dispChord(r.c), state.song.key))}</small></button>`).join('');
  $('timeline').querySelectorAll('button').forEach(b => b.addEventListener('click', () => { const r = runs[+b.dataset.k]; seek(cs[r.start].start); if (state.loop) setLoop(r.start); }));
}
const dispChord = c => state.level === 'simple' ? { root: c.root, q: simplifyQuality(c.q) } : c;
const dispName = c => chordName(dispChord(c));
function renderChordList() {
  const totals = new Map();
  for (const c of state.song.chords) {
    if (c.root < 0) continue;
    const dc = dispChord(c), k = chordName(dc);
    const t = totals.get(k) || { c: dc, dur: 0, first: c.start };
    t.dur += c.end - c.start; totals.set(k, t);
  }
  const arr = [...totals.values()].sort((a, b) => b.dur - a.dur);
  const max = arr[0]?.dur || 1;
  $('chordList').innerHTML = arr.map(t => { const pop = chordPopularity(t.c, state.song.key); return `<button class="row" data-t="${t.first}"><b>${esc(chordName(t.c))}</b><span class="bar2"><i style="width:${Math.round(100 * t.dur / max)}%"></i></span><span class="badge t${pop.tier}">${esc(pop.label)}</span></button>`; }).join('');
  $('chordList').querySelectorAll('button').forEach(b => b.addEventListener('click', () => seek(+b.dataset.t)));
}
function renderProgressions() {
  const found = findProgressions(state.song.chords, state.song.key);
  $('progList').innerHTML = found.length
    ? found.slice(0, 4).map(f => `<p class="prog"><b>${esc(f.name)}</b>, ${f.count} time${f.count > 1 ? 's' : ''}. ${esc(f.note)}</p>`).join('')
    : '<p class="prog">No famous pattern spotted. This song has its own chord path.</p>';
}
let lastCard = -2;
function updateSidebar(force) {
  if (!state.song) return;
  const i = chordAt(state.now);
  if (i === lastCard && !force) return;
  lastCard = i;
  $('timeline').querySelectorAll('button').forEach(b => {
    const r = runs[+b.dataset.k]; const on = !!r && i >= r.start && i <= r.end; b.classList.toggle('now', on);
    if (on && state.playing) b.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  });
  const c = i >= 0 ? state.song.chords[i] : null;
  if (!c || c.root < 0) {
    $('cName').textContent = '–'; $('cRn').textContent = ''; $('cBadge').textContent = ''; $('cBadge').className = 'badge';
    $('cWhy').textContent = 'No chord here (silence or drums only).'; $('cNotes').textContent = ''; $('cKeys').innerHTML = ''; $('cFingers').textContent = '';
    return;
  }
  const dc = dispChord(c);
  const pop = chordPopularity(dc, state.song.key);
  $('cName').textContent = chordName(dc);
  $('cRn').textContent = romanNumeral(dc, state.song.key) + ' in ' + keyName(state.song.key);
  $('cBadge').textContent = pop.label; $('cBadge').className = 'badge t' + pop.tier;
  $('cWhy').textContent = pop.why + ' ' + QUALITY_TIPS[dc.q];
  const pcs = chordPcs(dc);
  $('cNotes').textContent = 'Notes: ' + pcs.map(p => NOTE_NAMES[p]).join(' – ');
  const prev = i > 0 ? state.events.filter(e => e.hand === 'L' && e.chordIdx === i - 1) : [];
  const v = voiceChord(c, state.level, prev.map(e => e.p).slice(0, 4).sort((a, b) => a - b));
  drawMiniKeys(v);
  $('cFingers').textContent = 'Left hand fingers (low to high): ' + leftHandFingers(v).join(' – ') + '   (1 = thumb, 5 = little finger)';
  $('fixRoot').value = c.root; $('fixQ').value = c.q;
}
const QUALITY_TIPS = {
  maj: 'Major chords sound bright and happy: root, then 4 half-steps up, then 3 more.',
  min: 'Minor chords sound sad or serious: root, then 3 half-steps up, then 4 more.',
  '7': 'The 7 adds a bluesy pull that wants to move to the next chord.',
  maj7: 'The maj7 adds a soft, dreamy shine. Easy version: play the plain major chord.',
  m7: 'The m7 is a smooth, relaxed minor sound. Easy version: play the plain minor chord.',
  dim: 'Diminished chords sound tense and unstable. They lead somewhere quickly.',
  m7b5: 'Half-diminished: tense and jazzy. Usually leads to a dominant 7 chord.',
  sus4: 'Sus4 swaps the middle note up one step, sounding open and unfinished. It usually resolves to the plain chord.',
  sus2: 'Sus2 swaps the middle note down to the 2nd, sounding open and airy.',
};
function drawMiniKeys(v) {
  const lo = Math.min(...v) - (Math.min(...v) % 12), svg = $('cKeys');
  const whites = [], blacks = [];
  let x = 0;
  for (let p = lo; p < lo + 24; p++) {
    if (!isBlack(p)) { whites.push({ p, x }); x += 20; }
  }
  for (let p = lo; p < lo + 24; p++) if (isBlack(p)) { const w = whites.find(w => w.p === p - 1); if (w) blacks.push({ p, x: w.x + 14 }); }
  const on = new Set(v);
  svg.setAttribute('viewBox', `0 0 ${x} 70`);
  svg.innerHTML = whites.map(w => `<rect x="${w.x + 0.5}" y="0.5" width="19" height="69" rx="3" fill="${on.has(w.p) ? 'var(--lh)' : '#f7f4ec'}" stroke="#555" stroke-width="1"/>`).join('')
    + blacks.map(b => `<rect x="${b.x}" y="0.5" width="12" height="42" rx="2" fill="${on.has(b.p) ? 'var(--lh)' : '#1a1a1a'}"/>`).join('')
    + whites.filter(w => w.p % 12 === 0).map(w => `<text x="${w.x + 10}" y="64" font-size="9" text-anchor="middle" fill="#555">C${Math.floor(w.p / 12) - 1}</text>`).join('');
}

// fix a chord
(() => {
  $('fixRoot').innerHTML = NOTE_NAMES.map((n, i) => `<option value="${i}">${n}</option>`).join('');
  $('fixQ').innerHTML = Object.entries(QUALITIES).map(([k, q]) => `<option value="${k}">${q.suffix || 'major'} (${q.name})</option>`).join('');
  $('fixBtn').addEventListener('click', async () => {
    const i = chordAt(state.now); if (i < 0) return;
    const c = state.song.chords[i];
    c.root = +$('fixRoot').value; c.q = $('fixQ').value;
    rebuild(); renderTimeline(); renderChordList(); renderProgressions(); updateSidebar(true);
    if (state.song.id !== 'demo') { const w = await saveSong(state.song); toast(w === 'none' ? 'Fixed, but could not save.' : 'Fixed and saved.'); }
  });
})();

// ---------------- Transport ----------------
let lastFrame = 0;
const mineHas = e => state.mine === 'both' || state.mine === e.hand;
function playLabel() { return state.playing ? '❚❚ Pause' : state.mine === 'none' ? '▶ Play song' : '▶ Play along'; }
function resetScore() {
  state.hits = 0; state.misses = 0;
  for (const e of state.events) { e.hit = false; e.missed = false; }
  $('score').hidden = state.mine === 'none'; $('score').textContent = 'Hits 0 · Missed 0';
}
function beatLen() { const b = state.song.beats; return b.length > 1 ? (b[b.length - 1] - b[0]) / (b.length - 1) : 0.6; }
function play() {
  if (!state.song) return;
  const ctx = audioCtx();
  if (state.now >= state.song.duration - 0.05) seek(0);
  if (state.mine !== 'none') {
    resetScore();
    // count-in: 4 clicks before the music starts, so you can get ready
    const bl = beatLen() / state.speed;
    for (let i = 0; i < 4; i++) click(ctx.currentTime + 0.05 + i * bl, i === 0);
    state.countIn = performance.now() + (0.05 + 4 * bl) * 1000;
  } else state.countIn = 0;
  state.playing = true; lastFrame = performance.now();
  state.schedIdx = state.events.findIndex(e => e.t >= state.now - 0.001); if (state.schedIdx < 0) state.schedIdx = state.events.length;
  if (state.step) { state.playing = false; enterStep(); }
  syncOrig();
  $('playBtn').textContent = playLabel();
}
function click(when, accent) {
  const ctx = audioCtx(), o = ctx.createOscillator(), g = ctx.createGain();
  o.frequency.value = accent ? 1600 : 1100; o.connect(g); g.connect(master);
  g.gain.setValueAtTime(0.35, when); g.gain.exponentialRampToValueAtTime(0.001, when + 0.06);
  o.start(when); o.stop(when + 0.08);
}
function stop() {
  state.playing = false; stopAllVoices(); origAudio.pause();
  $('playBtn').textContent = playLabel();
}
function seek(t) {
  if (!state.song) return;
  for (const e of state.events) if (e.t >= t - 0.05) { e.hit = false; e.missed = false; }
  state.now = Math.max(0, Math.min(state.song.duration, t));
  stopAllVoices();
  state.schedIdx = state.events.findIndex(e => e.t >= state.now - 0.001); if (state.schedIdx < 0) state.schedIdx = state.events.length;
  if (state.step) enterStep();
  syncOrig();
  updateSidebar(true);
}
function syncOrig() {
  const use = state.origUrl && (state.sound === 'orig' || state.sound === 'both');
  if (!use || !state.playing) { origAudio.pause(); return; }
  origAudio.playbackRate = state.speed;
  origAudio.preservesPitch = true;
  if (Math.abs(origAudio.currentTime - state.now) > 0.08) origAudio.currentTime = state.now;
  origAudio.play().catch(() => {});
}
function pianoOn() { return state.sound === 'piano' || state.sound === 'both'; }
function setLoop(i) {
  if (i == null || i < 0) { state.loop = null; $('loopBtn').classList.remove('on'); return; }
  const r = runs.find(x => i >= x.start && i <= x.end) || { start: i, end: i };
  state.loop = { start: state.song.chords[r.start].start, end: state.song.chords[r.end].end, i };
  $('loopBtn').classList.add('on');
}

// Step mode: wait for the player at each new note group
function groups() {
  const g = [];
  for (const e of state.events) {
    const last = g[g.length - 1];
    if (last && Math.abs(last.t - e.t) < 0.04) last.ev.push(e); else g.push({ t: e.t, ev: [e] });
  }
  return g;
}
function enterStep() {
  const gs = groups();
  const g = gs.find(x => x.t >= state.now - 0.02) || null;
  state.stepWait = g;
  state.pressed.clear();
  if (g) state.now = g.t;
  $('stageMsg').hidden = !g;
  if (g) $('stageMsgText').textContent = 'Play the lit keys, or press Next step';
  updateSidebar(true);
}
function stepAdvance() {
  const g = state.stepWait; if (!g) return;
  if (pianoOn()) { const ctx = audioCtx(); g.ev.forEach(e => playNote(e.p, ctx.currentTime + 0.01, Math.min(1.2, e.d), 0.7)); }
  state.now = g.t + 0.05;
  if (state.loop && state.now >= state.loop.end - 0.03) state.now = state.loop.start;
  enterStep();
}
function updateScore() { $('score').textContent = `Hits ${state.hits} · Missed ${state.misses}`; }
function onKeyDown(p) {
  state.pressed.add(p);
  if (state.playing && state.mine !== 'none' && !state.step) {
    const tol = 0.3 * state.speed;
    // the closest of your notes with the same note name (any octave counts)
    let best = null;
    for (const e of state.events) {
      if (e.t > state.now + tol) break;
      if (e.t < state.now - tol - e.d || e.hit || e.missed || !mineHas(e) || e.p % 12 !== p % 12) continue;
      if (Math.abs(e.t - state.now) <= tol && (!best || Math.abs(e.t - state.now) < Math.abs(best.t - state.now))) best = e;
    }
    if (best) { best.hit = true; state.hits++; state.flash = performance.now(); updateScore(); }
  }
  if (state.step && state.stepWait) {
    const need = new Set(state.stepWait.ev.map(e => e.p));
    if ([...need].every(x => state.pressed.has(x))) { state.pressed.clear(); stepAdvance(); }
  }
}
function onKeyUp(p) { state.pressed.delete(p); }

// MIDI keyboard input (works in Chrome and Edge when allowed)
(async () => {
  try {
    if (!navigator.requestMIDIAccess) { $('midiStatus').textContent = 'Tip: click a chord above to jump there. This browser can\'t read a USB keyboard; use Chrome or Edge for that.'; return; }
    const access = await navigator.requestMIDIAccess();
    const hook = () => {
      let n = 0;
      access.inputs.forEach(inp => { n++; inp.onmidimessage = m => { const [st, p, vel] = m.data; const cmd = st & 0xf0; if (cmd === 0x90 && vel > 0) onKeyDown(p); else if (cmd === 0x80 || (cmd === 0x90 && vel === 0)) onKeyUp(p); }; });
      $('midiStatus').textContent = n ? `Your keyboard is connected (${n} input). In Step mode the song waits until you play the right keys.` : 'Tip: click a chord above to jump there. Plug in a USB keyboard and Step mode will check your playing.';
    };
    hook(); access.onstatechange = hook;
  } catch { /* blocked in this frame: on-screen keys still work */ }
})();

// ---------------- Stage drawing ----------------
const cv = $('stage'), g2 = cv.getContext('2d');
let W = 0, H = 0, dpr = 1;
function resize() {
  dpr = Math.min(2, window.devicePixelRatio || 1);
  W = cv.clientWidth; H = cv.clientHeight;
  if (!W || !H) return;
  cv.width = W * dpr; cv.height = H * dpr;
  g2.setTransform(dpr, 0, 0, dpr, 0, 0);
}
const ro = new ResizeObserver(resize); ro.observe(cv);
function keyLayout(lo, hi) {
  const whites = [];
  for (let p = lo; p <= hi; p++) if (!isBlack(p)) whites.push(p);
  const ww = W / whites.length;
  const pos = new Map();
  whites.forEach((p, i) => pos.set(p, { x: i * ww, w: ww, black: false }));
  for (let p = lo; p <= hi; p++) if (isBlack(p) && pos.has(p - 1)) pos.set(p, { x: pos.get(p - 1).x + ww * 0.65, w: ww * 0.7, black: true });
  return { pos, ww };
}
function rr(x, y, w, h, r) { g2.beginPath(); g2.roundRect ? g2.roundRect(x, y, w, h, r) : g2.rect(x, y, w, h); }
function draw() {
  if (!W || !state.song) return;
  const [lo, hi] = RANGES[state.kb];
  const { pos, ww } = keyLayout(lo, hi);
  const kbH = Math.min(140, Math.max(80, ww * 5.2));
  const top = H - kbH;
  const span = 3.2; // seconds of music visible
  const yOf = t => top - (t - state.now) / span * top;
  g2.fillStyle = '#12141c'; g2.fillRect(0, 0, W, H);
  // octave guide lines
  g2.fillStyle = '#ffffff0d';
  for (const [p, k] of pos) if (p % 12 === 0) g2.fillRect(k.x, 0, 1, top);
  // bar lines and chord labels
  const beats = state.song.beats, bpb = state.song.beatsPerBar || 4, ph = state.song.barPhase || 0;
  g2.font = '600 13px Figtree, sans-serif';
  for (let i = 0; i < beats.length; i++) {
    const t = beats[i]; if (t < state.now - 0.5 || t > state.now + span) continue;
    const y = yOf(t);
    g2.fillStyle = ((i - ph) % bpb === 0) ? '#ffffff26' : '#ffffff0a';
    g2.fillRect(0, y, W, 1);
  }
  const cs = state.song.chords;
  for (const c of cs) {
    if (c.root < 0 || c.end < state.now || c.start > state.now + span) continue;
    const y = Math.min(top - 4, yOf(c.start));
    g2.fillStyle = '#3d9bff'; g2.fillRect(0, yOf(c.start), W, 1.5);
    const label = dispName(c);
    g2.font = '700 15px Figtree, sans-serif';
    const tw = g2.measureText(label).width;
    g2.fillStyle = '#3d9bffdd'; rr(6, y - 24, tw + 14, 22, 6); g2.fill();
    g2.fillStyle = '#fff'; g2.fillText(label, 13, y - 8);
  }
  // falling notes
  const active = new Map();
  g2.font = '700 12px Figtree, sans-serif'; g2.textAlign = 'center';
  for (const e of state.events) {
    if (e.t > state.now + span) break;
    if (e.t + e.d < state.now - 0.05) continue;
    const k = pos.get(e.p); if (!k) continue;
    const y1 = yOf(e.t), y0 = yOf(e.t + e.d);
    const col = e.hit ? '#21c48a' : e.missed ? '#555a66' : e.hand === 'L' ? '#3d9bff' : '#ff6a3d';
    const x = k.x + 1.5, w = k.w - 3;
    const waiting = state.stepWait && state.stepWait.ev.includes(e);
    g2.fillStyle = col; g2.globalAlpha = waiting ? 1 : 0.88;
    rr(x, Math.max(y0, -20), w, Math.max(6, y1 - Math.max(y0, -20)), Math.min(6, w / 2)); g2.fill(); g2.globalAlpha = 1;
    if (waiting) { g2.strokeStyle = '#fff'; g2.lineWidth = 2; g2.stroke(); }
    if (y1 - y0 > 16 && y1 > 10 && y1 < top + 2 && w > 9) { g2.fillStyle = '#fff'; g2.fillText(String(e.finger), x + w / 2, Math.min(top - 4, y1 - 5)); }
    if (e.t <= state.now + 0.01 && e.t + e.d > state.now) active.set(e.p, e);
    if (waiting) active.set(e.p, e);
  }
  g2.textAlign = 'left';
  // keyboard
  g2.fillStyle = '#0a0b10'; g2.fillRect(0, top - 3, W, 3);
  for (const [p, k] of pos) {
    if (k.black) continue;
    const a = active.get(p), pressed = state.pressed.has(p);
    g2.fillStyle = pressed ? '#7be0b8' : a ? (a.hand === 'L' ? '#8cc4ff' : '#ffb199') : '#f7f4ec';
    g2.fillRect(k.x + 0.5, top, k.w - 1, kbH - 2);
    if (p % 12 === 0 && k.w > 12) { g2.fillStyle = '#9a968c'; g2.font = '11px Figtree, sans-serif'; g2.textAlign = 'center'; g2.fillText('C' + (Math.floor(p / 12) - 1), k.x + k.w / 2, H - 8); g2.textAlign = 'left'; }
  }
  for (const [p, k] of pos) {
    if (!k.black) continue;
    const a = active.get(p), pressed = state.pressed.has(p);
    g2.fillStyle = pressed ? '#21c48a' : a ? (a.hand === 'L' ? '#3d9bff' : '#ff6a3d') : '#1b1c22';
    rr(k.x, top, k.w, kbH * 0.62, 3); g2.fill();
  }
  // finger numbers on pressed keys
  g2.font = '700 14px Figtree, sans-serif'; g2.textAlign = 'center';
  for (const [p, e] of active) {
    const k = pos.get(p); if (!k) continue;
    const y = k.black ? top + kbH * 0.62 - 10 : top + kbH - 26;
    g2.fillStyle = k.black ? '#fff' : '#12141c';
    g2.fillText(String(e.finger), k.x + k.w / 2, y);
  }
  g2.textAlign = 'left';
  if (state.countIn && performance.now() < state.countIn) {
    const left = Math.ceil((state.countIn - performance.now()) / (beatLen() / state.speed * 1000));
    g2.fillStyle = '#ffffffcc'; g2.font = '700 64px Figtree, sans-serif'; g2.textAlign = 'center';
    g2.fillText(String(Math.min(4, left)), W / 2, top / 2); g2.textAlign = 'left';
  }
  // "now" line
  g2.fillStyle = '#ffffff55'; g2.fillRect(0, top - 1, W, 1);
}

function tick(ts) {
  const dt = Math.min(0.1, (ts - lastFrame) / 1000); lastFrame = ts;
  if (state.playing && state.song && state.countIn && ts < state.countIn) { /* counting in */ }
  else if (state.playing && state.song) {
    if (state.countIn) { state.countIn = 0; syncOrig(); }
    state.now += dt * state.speed;
    if (state.mine !== 'none') {
      const tol = 0.3 * state.speed;
      for (let i = Math.max(0, state.schedIdx - 64); i < state.schedIdx; i++) {
        const e = state.events[i];
        if (e && mineHas(e) && !e.hit && !e.missed && e.t < state.now - tol) { e.missed = true; state.misses++; updateScore(); }
      }
    }
    if (state.loop && state.now >= state.loop.end) { seek(state.loop.start); }
    if (state.now >= state.song.duration) { state.now = state.song.duration; stop(); }
    // schedule piano notes slightly ahead
    if (pianoOn()) {
      const ctx = audioCtx(), ahead = 0.15 * state.speed;
      while (state.schedIdx < state.events.length && state.events[state.schedIdx].t < state.now + ahead) {
        const e = state.events[state.schedIdx++];
        if (e.t < state.now - 0.05) continue;
        if (state.mine !== 'none' && mineHas(e)) continue; // your part: you play it
        playNote(e.p, ctx.currentTime + Math.max(0, (e.t - state.now) / state.speed), e.d / state.speed, e.hand === 'L' ? 0.55 : 0.8);
      }
    } else state.schedIdx = state.events.findIndex(e => e.t >= state.now);
    if (state.schedIdx < 0) state.schedIdx = state.events.length;
    if (state.origUrl && (state.sound === 'orig' || state.sound === 'both') && Math.abs(origAudio.currentTime - state.now) > 0.25) origAudio.currentTime = state.now;
  }
  if (state.song) {
    $('time').textContent = `${fmt(state.now)} / ${fmt(state.song.duration)}`;
    if (document.activeElement !== $('seek')) $('seek').value = state.now;
    updateSidebar(false);
  }
  draw();
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

// clicking the on-screen keyboard
cv.addEventListener('pointerdown', e => {
  if (!state.song) return;
  const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  const [lo, hi] = RANGES[state.kb];
  const { pos, ww } = keyLayout(lo, hi);
  const kbH = Math.min(140, Math.max(80, ww * 5.2)), top = H - kbH;
  if (y < top) { if (!state.step) (state.playing ? stop : play)(); return; }
  let hit = null;
  for (const [p, k] of pos) if (k.black && x >= k.x && x <= k.x + k.w && y <= top + kbH * 0.62) hit = p;
  if (hit == null) for (const [p, k] of pos) if (!k.black && x >= k.x && x < k.x + k.w) hit = p;
  if (hit == null) return;
  playNote(hit, audioCtx().currentTime + 0.005, 0.6, 0.8);
  onKeyDown(hit);
  setTimeout(() => onKeyUp(hit), 250);
});

// ---------------- Hero animation on the empty page ----------------
(() => {
  const hc = $('heroCanvas'), hg = hc.getContext('2d');
  const demo = [[60, 64, 67], [59, 62, 67], [57, 60, 64], [57, 60, 65]];
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  function frame(ts) {
    if ($('emptyState').hidden) { requestAnimationFrame(frame); return; }
    const w = hc.clientWidth, h = 300, d = Math.min(2, devicePixelRatio || 1);
    if (hc.width !== w * d) { hc.width = w * d; hc.height = h * d; }
    hg.setTransform(d, 0, 0, d, 0, 0);
    hg.fillStyle = '#12141c'; hg.fillRect(0, 0, w, h);
    const lo = 48, hi = 84, whites = []; for (let p = lo; p <= hi; p++) if (!isBlack(p)) whites.push(p);
    const ww = w / whites.length, kb = 70, top = h - kb, t = reduce ? 1.2 : ts / 1000;
    const xOf = p => isBlack(p) ? whites.indexOf(p - 1) * ww + ww * 0.65 : whites.indexOf(p) * ww;
    const names = ['C', 'G', 'Am', 'F'];
    for (let k = -1; k < 4; k++) {
      const idx = ((Math.floor(t / 1.2) + k) % 4 + 4) % 4, start = (Math.floor(t / 1.2) + k) * 1.2;
      const y1 = top - (start - t) * 110, y0 = y1 - 1.1 * 110;
      demo[idx].forEach(p => { hg.fillStyle = '#3d9bff'; hg.fillRect(xOf(p) + 2, y0, (isBlack(p) ? ww * 0.7 : ww) - 4, y1 - y0); });
      hg.fillStyle = '#ff6a3d'; const mp = 72 + [4, 2, 0, 5][idx]; hg.fillRect(xOf(mp) + 2, y0 + 20, ww - 4, 60);
      hg.fillStyle = '#fff'; hg.font = '700 16px Figtree, sans-serif'; hg.fillText(names[idx], 8, y1 - 6);
    }
    const now = demo[((Math.floor(t / 1.2)) % 4 + 4) % 4];
    whites.forEach((p, i) => { hg.fillStyle = now.includes(p) ? '#8cc4ff' : '#f7f4ec'; hg.fillRect(i * ww + 0.5, top, ww - 1, kb); });
    for (let p = lo; p <= hi; p++) if (isBlack(p)) { hg.fillStyle = now.includes(p) ? '#3d9bff' : '#1b1c22'; hg.fillRect(xOf(p), top, ww * 0.7, kb * 0.6); }
    if (!reduce) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
})();

// ---------------- Controls ----------------
function setGroup(attr, val) { document.querySelectorAll(`[data-${attr}]`).forEach(b => b.classList.toggle('on', b.dataset[attr] === String(val))); }
document.querySelectorAll('[data-level]').forEach(b => b.addEventListener('click', () => { state.level = b.dataset.level; setGroup('level', state.level); savePrefs(); rebuild(); renderTimeline(); renderChordList(); if (state.step) enterStep(); }));
document.querySelectorAll('[data-show]').forEach(b => b.addEventListener('click', () => { state.show = b.dataset.show; setGroup('show', state.show); rebuild(); if (state.step) enterStep(); }));
document.querySelectorAll('[data-speed]').forEach(b => b.addEventListener('click', () => { state.speed = +b.dataset.speed; setGroup('speed', state.speed); stopAllVoices(); state.schedIdx = state.events.findIndex(e => e.t >= state.now); if (state.schedIdx < 0) state.schedIdx = state.events.length; syncOrig(); }));
document.querySelectorAll('[data-mine]').forEach(b => b.addEventListener('click', () => {
  state.mine = b.dataset.mine; setGroup('mine', state.mine); resetScore(); $('playBtn').textContent = playLabel();
  if (state.mine !== 'none' && state.show === 'chords' && state.mine !== 'L' && state.song?.notes.length) { state.show = 'both'; setGroup('show', 'both'); rebuild(); }
  toast(state.mine === 'none' ? 'Listening only: the app plays everything.' : `Your part is muted, so you play it. Press ▶ Play along for a 4-beat count-in.`);
}));
$('kbSize').value = String(state.kb);
setGroup('level', state.level);
$('kbSize').addEventListener('change', () => { state.kb = +$('kbSize').value; savePrefs(); rebuild(); });
$('soundSel').addEventListener('change', () => { state.sound = $('soundSel').value; stopAllVoices(); syncOrig(); });
$('playBtn').addEventListener('click', () => { if (state.step) { stepAdvance(); return; } state.playing ? stop() : play(); });
$('restartBtn').addEventListener('click', () => seek(state.loop ? state.loop.start : 0));
$('stepBtn').addEventListener('click', () => {
  state.step = !state.step; $('stepBtn').classList.toggle('on', state.step); $('nextBtn').hidden = !state.step;
  $('playBtn').hidden = state.step; $('playBtn').textContent = playLabel();
  if (state.step) { stop(); enterStep(); } else { state.stepWait = null; $('stageMsg').hidden = true; }
});
$('nextBtn').addEventListener('click', () => { audioCtx(); stepAdvance(); });
$('loopBtn').addEventListener('click', () => { if (state.loop) setLoop(null); else setLoop(chordAt(state.now)); });
$('seek').addEventListener('input', () => seek(+$('seek').value));
$('file').addEventListener('change', e => handleFile(e.target.files[0]));
$('demoBtn').addEventListener('click', () => { if (state.origUrl) { URL.revokeObjectURL(state.origUrl); state.origUrl = null; } openSong(demoSong()); });
$('newSongBtn').addEventListener('click', () => { stop(); $('songView').hidden = true; $('emptyState').hidden = false; });
const drop = $('drop');
['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('hover'); }));
['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('hover'); }));
drop.addEventListener('drop', e => handleFile(e.dataTransfer.files[0]));
addEventListener('keydown', e => {
  if (!state.song || e.target.closest('input,select,textarea') || !document.querySelector('#v-practice.cur')) return;
  if (e.code === 'Space') { e.preventDefault(); if (state.step) stepAdvance(); else (state.playing ? stop : play)(); }
  if (e.code === 'ArrowRight' && state.step) { e.preventDefault(); stepAdvance(); }
});
showView(location.hash.slice(1));
