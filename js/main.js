// main.js
// Evolve a Walker: wires the controls, the editor, the stage and the
// evolution worker together, and saves progress.
//
// Layout rule: every control keeps one home on screen. Menu top left, score
// top centre, run controls (edit, play/pause, speed, full screen) top
// right. Only the bottom bar changes, to hold the tools for what you are doing.

import * as planck from '../lib/planck.min.mjs';
globalThis.planck = planck;   // sim.js reads planck from here
import { PRESETS, tidyBody, cloneBody } from './sim.js';
import { Editor, TOOL_HINTS, thumbnail } from './editor.js';
import { Stage } from './stage.js';
import { Sound } from './audio.js';

const $ = id => document.getElementById(id);
const view = $('view');
const ctx = view.getContext('2d');
const KEY = 'evolveWalker.v3';

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const settings = { terrain: 'Flat', pop: 24, rate: 1, round: 12, background: true, power: 0.7 };
const prefs = { crowd: true, camera: 'follow', sound: true };
let mode = 'evolve';            // evolve | watch | edit
let run = null;                 // the run as last reported by the worker
let frame = null, layoutWhich = null;
let speed = 1, paused = false;
let watching = null;
let paceTimes = [];
let time = 0;

const sound = new Sound();
const stage = new Stage(sound);
const editor = new Editor(view, () => refreshEditUi());

function store(k, v) { try { localStorage.setItem(KEY + k, JSON.stringify(v)); } catch { /* storage may be off: carry on */ } }
function fetchStored(k) { try { return JSON.parse(localStorage.getItem(KEY + k) || 'null'); } catch { return null; } }

function toast(text, ms = 3000) {
  const el = $('toast');
  clearTimeout(toast.t); clearTimeout(toast.t2);
  el.classList.remove('hide');
  el.textContent = text;
  if (text) toast.t = setTimeout(() => { el.classList.add('hide'); toast.t2 = setTimeout(() => { el.textContent = ''; }, 320); }, ms);
}

/** A small dialog with buttons: [{ label, hot, action }]. */
function dialog(title, text, buttons) {
  $('dlgTitle').textContent = title;
  $('dlgText').textContent = text;
  const box = $('dlgBtns');
  box.innerHTML = '';
  for (const b of buttons) {
    const el = document.createElement('button');
    el.className = 'b' + (b.hot ? ' hot' : '');
    el.textContent = b.label;
    el.addEventListener('click', () => { $('dialog').hidden = true; b.action?.(); });
    box.appendChild(el);
  }
  $('dialog').hidden = false;
  box.lastElementChild?.focus();
}

// Best distance on the ground currently being walked.
const bestHere = () => (run?.bestByTerrain?.[stage.terrain?.name || run?.settings.terrain]) || 0;

// ---------------------------------------------------------------------------
// Screen size and the free area between the top and bottom bars
// ---------------------------------------------------------------------------
let W = 0, H = 0, DPR = 1;
function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  W = window.innerWidth; H = window.innerHeight;
  view.width = Math.round(W * DPR); view.height = Math.round(H * DPR);
  document.body.classList.toggle('portrait', H > W * 1.05);
  drawChart();
}
addEventListener('resize', resize);
function freeRect() {
  const top = Math.max($('cluster').getBoundingClientRect().bottom, $('score').getBoundingClientRect().bottom) + 6;
  const bar = $('bar').getBoundingClientRect();
  const bottom = Math.max(top + 120, bar.top - 6);
  return { x: 0, y: top, w: W, h: bottom - top };
}

// ---------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
worker.onmessage = e => {
  const m = e.data;
  if (m.type === 'layout') {
    layoutWhich = m.which; frame = null; frameQueue.length = 0;
    stage.setLayout(m.layout, m.terrain, m.which, m.generation ?? 0, mode === 'evolve' && document.visibilityState === 'visible');
  } else if (m.type === 'frame') {
    if (m.which !== layoutWhich) return;
    // Frames go in a short queue and the page shows one per screen refresh,
    // so motion stays even even when a frame arrives a little late.
    frameQueue.push(m);
    if (frameQueue.length > 3) frameQueue.splice(0, frameQueue.length - 2);
    if (!frame) showFrame(frameQueue.shift());
  } else if (m.type === 'state' || m.type === 'generation') {
    run = m.state;
    store('', run);
    if (m.type === 'generation') { paceTimes.push(m.at); if (paceTimes.length > 12) paceTimes.shift(); }
    refreshMenu();
  }
};
const frameQueue = [];
function showFrame(m) {
    frame = m;
    if (mode !== 'edit' && m.events.length) stage.impacts(m.events, m, speed, prefs.crowd, freeRect());
    // Celebrate the moment a record falls, not a generation later.
    if (mode === 'evolve' && run && m.roundBest > bestHere() + 0.05 && bestHere() > 0.5 && stage.recordShownFor !== run.generation) {
      stage.recordShownFor = run.generation;
      const L = stage.layout;
      if (L) stage.celebrate(m.comX, 1.0);
      stage.showBanner('New record', `${m.roundBest.toFixed(1)} m and counting`, '#ffd166', 1.8);
      sound.record();
    }
}
worker.onerror = e => { console.error(e); toast('The simulation stopped. Reload the page to continue from the last save.', 8000); };
const send = (type, extra = {}) => worker.postMessage({ type, ...extra });

// ---------------------------------------------------------------------------
// Modes
// ---------------------------------------------------------------------------
function setMode(m) {
  mode = m;
  view.dataset.mode = m;
  document.body.classList.toggle('edit', m === 'edit');
  $('bar-run').hidden = m !== 'evolve';
  $('bar-watch').hidden = m !== 'watch';
  $('bar-edit').hidden = m !== 'edit';
  $('editTxt').textContent = m === 'edit' ? 'Done' : 'Edit';
  $('editBtn').classList.toggle('hot', m === 'edit');
  $('editIcon').innerHTML = m === 'edit' ? '<path d="M5 12l5 5L20 7"/>' : '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13 7l4 4"/>';
  $('s-now-l').textContent = m === 'watch' ? 'Distance' : 'Leader';
  closeTrays();
  $('hint').textContent = m === 'edit' ? (editor.hint || TOOL_HINTS[editor.tool]) : '';
  if (m !== 'edit') sound.motor(0);
}

function startRun(body) {
  send('new', { body: tidyBody(body), settings: { ...settings } });
  watching = null; paceTimes = []; frame = null; stage.recordShownFor = -1;
  setMode('evolve');
}

function enterEdit() {
  editor.load(run ? run.body : PRESETS.Strider, false);
  editor.undoStack = []; editor.redoStack = [];
  editor.tool = 'build';
  if (mode === 'watch') stopWatching();
  setMode('edit');
  refreshEditUi();
}

function finishEdit() {
  const p = editor.problem();
  if (p) {
    editor.showProblem(p);
    dialog('Not ready yet', p.text, [{ label: 'Keep editing', hot: true }]);
    return;
  }
  const changed = !run || JSON.stringify(tidyBody(editor.body)) !== JSON.stringify(tidyBody(run.body));
  if (!changed) { setMode('evolve'); return; }
  if (!run || run.generation === 0) { startRun(editor.body); return; }
  dialog('Evolve this creature?',
    `This starts a new run. Your current run (generation ${run.generation + 1}, best ${bestHere().toFixed(1)} m) will be replaced.`,
    [{ label: 'Discard changes', action: () => setMode('evolve') },
     { label: 'Keep editing' },
     { label: 'Start new run', hot: true, action: () => startRun(editor.body) }]);
}

function watch(rec) {
  watching = rec;
  send('watch', { genome: rec.genome, terrain: rec.terrain });
  frame = null;
  $('watchLabel').textContent = `Record from generation ${rec.gen}: ${rec.dist.toFixed(1)} m on ${rec.terrain || 'Flat'}`;
  setMode('watch');
}
function stopWatching() { watching = null; send('watch', { genome: null }); frame = null; setMode('evolve'); }

// ---------------------------------------------------------------------------
// Top-right cluster
// ---------------------------------------------------------------------------
const SPEEDS = [1, 4, 8, 'max'];
$('editBtn').addEventListener('click', () => { sound.unlock(); sound.tick(); mode === 'edit' ? finishEdit() : enterEdit(); });
$('playBtn').addEventListener('click', () => {
  sound.unlock(); sound.tick();
  paused = !paused;
  send('pause', { paused });
  $('playBtn').setAttribute('aria-label', paused ? 'Play' : 'Pause');
  $('playIcon').innerHTML = paused ? '<path d="M7 4l13 8-13 8z"/>' : '<path d="M8 5v14M16 5v14"/>';
});
$('speed').addEventListener('click', () => {
  sound.unlock(); sound.tick();
  speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
  $('speed').textContent = speed === 'max' ? 'Max' : speed + '×';
  send('speed', { speed });
});
const fsOk = document.fullscreenEnabled || document.webkitFullscreenEnabled;
$('fsBtn').hidden = !fsOk;
$('fsBtn').addEventListener('click', async () => {
  sound.unlock();
  try {
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    } else {
      const el = document.documentElement;
      await (el.requestFullscreen || el.webkitRequestFullscreen).call(el, { navigationUI: 'hide' });
      try { await screen.orientation.lock('landscape'); } catch { /* not every browser allows locking */ }
    }
  } catch { toast('Full screen is not available here.'); }
});
const ios = /iP(hone|od)/.test(navigator.userAgent) && !navigator.standalone;
$('iosTip').hidden = !ios;

// ---------------------------------------------------------------------------
// Bottom bar: run tools
// ---------------------------------------------------------------------------
function closeTrays() {
  for (const [tray, btn] of [['recordsTray', 'recordsBtn'], ['shapesTray', 'shapesBtn']]) { $(tray).hidden = true; $(btn).setAttribute('aria-expanded', 'false'); }
}
function toggleTray(tray, btn, fill) {
  const open = $(tray).hidden;
  closeTrays();
  if (open) { fill(); $(tray).hidden = false; $(btn).setAttribute('aria-expanded', 'true'); }
}
$('recordsBtn').addEventListener('click', () => toggleTray('recordsTray', 'recordsBtn', fillRecords));
function fillRecords() {
  const tray = $('recordsTray');
  const recs = run ? [...run.records].reverse() : [];
  if (!recs.length) { tray.innerHTML = '<span class="empty">Records appear here as your creatures improve.</span>'; return; }
  tray.innerHTML = recs.map((r, i) => `<button class="card" data-i="${i}"><canvas></canvas>${r.dist.toFixed(1)} m<small>Gen ${r.gen} · ${r.terrain || 'Flat'}</small></button>`).join('');
  [...tray.querySelectorAll('canvas')].forEach((c, i) => thumbnail(c, recs[i].genome.body, i === 0 ? '#ffd166' : '#ff7f50'));
  tray.onclick = e => { const b = e.target.closest('[data-i]'); if (b) { closeTrays(); watch(recs[+b.dataset.i]); } };
}
for (const b of $('groundSeg').children) {
  b.addEventListener('click', () => {
    sound.unlock(); sound.tick();
    settings.terrain = b.dataset.v;
    syncSettings(); send('settings', { settings }); store('.settings', settings);
    toast(`${b.dataset.v} ground from the next generation`);
  });
}
$('crowdBtn').addEventListener('click', () => { prefs.crowd = !prefs.crowd; $('crowdBtn').setAttribute('aria-pressed', String(prefs.crowd)); store('.prefs', prefs); });
$('camBtn').addEventListener('click', () => {
  prefs.camera = prefs.camera === 'follow' ? 'overview' : 'follow';
  $('camTxt').textContent = prefs.camera === 'follow' ? 'Follow' : 'Overview';
  $('camBtn').setAttribute('aria-pressed', String(prefs.camera === 'overview'));
  store('.prefs', prefs);
});
$('backBtn').addEventListener('click', stopWatching);

// ---------------------------------------------------------------------------
// Bottom bar: edit tools
// ---------------------------------------------------------------------------
for (const b of $('toolSeg').children) b.addEventListener('click', () => { sound.tick(); editor.setTool(b.dataset.tool); });
$('undoBtn').addEventListener('click', () => editor.undo());
$('redoBtn').addEventListener('click', () => editor.redo());
$('clearBtn').addEventListener('click', () => editor.clear());
$('shapesBtn').addEventListener('click', () => toggleTray('shapesTray', 'shapesBtn', () => {
  const tray = $('shapesTray');
  tray.innerHTML = Object.keys(PRESETS).map(n => `<button class="card" data-p="${n}"><canvas></canvas>${n}</button>`).join('');
  [...tray.children].forEach(c => thumbnail(c.querySelector('canvas'), PRESETS[c.dataset.p]));
  tray.onclick = e => { const b = e.target.closest('[data-p]'); if (b) { editor.load(PRESETS[b.dataset.p]); closeTrays(); } };
}));
function refreshEditUi() {
  for (const b of $('toolSeg').children) b.setAttribute('aria-pressed', String(b.dataset.tool === editor.tool));
  $('undoBtn').disabled = !editor.undoStack.length;
  $('redoBtn').disabled = !editor.redoStack.length;
  if (mode === 'edit') $('hint').textContent = editor.hint || TOOL_HINTS[editor.tool];
}

// ---------------------------------------------------------------------------
// Menu (slides out from the top-left corner)
// ---------------------------------------------------------------------------
function openMenu() { document.body.classList.add('menu-open'); $('menuBtn').setAttribute('aria-expanded', 'true'); $('menu').setAttribute('aria-hidden', 'false'); refreshMenu(); setTimeout(drawChart, 240); }
function closeMenu() { document.body.classList.remove('menu-open'); $('menuBtn').setAttribute('aria-expanded', 'false'); $('menu').setAttribute('aria-hidden', 'true'); }
$('menuBtn').addEventListener('click', () => { sound.unlock(); document.body.classList.contains('menu-open') ? closeMenu() : openMenu(); });
$('menuClose').addEventListener('click', closeMenu);
$('scrim').addEventListener('click', closeMenu);
addEventListener('keydown', e => { if (e.key === 'Escape') { closeMenu(); closeTrays(); } });

function syncSettings() {
  for (const b of $('groundSeg').children) b.setAttribute('aria-pressed', String(b.dataset.v === settings.terrain));
  for (const seg of document.querySelectorAll('#menu .seg[data-setting]')) for (const b of seg.children) b.setAttribute('aria-pressed', String(String(settings[seg.dataset.setting]) === b.dataset.v));
  for (const sw of document.querySelectorAll('#menu .sw[data-setting]')) sw.setAttribute('aria-checked', String(!!settings[sw.dataset.setting]));
  settings.power = Math.min(1, Math.max(0.1, settings.power ?? 0.7));
  const pw = Math.round(settings.power * 100);
  $('power').value = pw; $('powerVal').textContent = pw + '%';
}
$('power').addEventListener('input', () => { $('powerVal').textContent = $('power').value + '%'; });
$('power').addEventListener('change', () => {
  settings.power = +$('power').value / 100;
  syncSettings(); send('settings', { settings }); store('.settings', settings);
});
for (const seg of document.querySelectorAll('#menu .seg[data-setting]')) {
  seg.addEventListener('click', e => {
    const b = e.target.closest('[data-v]'); if (!b) return;
    settings[seg.dataset.setting] = +b.dataset.v;
    syncSettings(); send('settings', { settings }); store('.settings', settings);
  });
}
for (const sw of document.querySelectorAll('#menu .sw[data-setting]')) {
  sw.addEventListener('click', () => { settings[sw.dataset.setting] = !settings[sw.dataset.setting]; syncSettings(); send('settings', { settings }); store('.settings', settings); });
}
let resetArmed = false;
$('resetBtn').addEventListener('click', () => {
  if (!resetArmed) {
    resetArmed = true; $('resetBtn').textContent = 'Tap again to clear everything';
    setTimeout(() => { resetArmed = false; $('resetBtn').textContent = 'Clear progress and start over'; }, 4000);
    return;
  }
  resetArmed = false; $('resetBtn').textContent = 'Clear progress and start over';
  try { localStorage.removeItem(KEY); } catch { /* fine */ }
  closeMenu();
  startRun(PRESETS.Strider);
  toast('Fresh start with the Strider. Tap Edit to build your own.');
});

function refreshMenu() {
  const terr = run ? run.settings.terrain : settings.terrain;
  $('m-terrain').textContent = terr;
  const h = run ? run.history.filter(x => (x.terrain || 'Flat') === terr) : [];
  $('n-gen').textContent = String(run ? run.history.length : 0);
  $('n-best').textContent = bestHere() > 0 ? bestHere().toFixed(1) + ' m' : '–';
  $('n-avg').textContent = h.length ? h[h.length - 1].mean.toFixed(1) + ' m' : '–';
  if (paceTimes.length >= 2) {
    const perMin = (paceTimes.length - 1) / ((paceTimes[paceTimes.length - 1] - paceTimes[0]) / 60000);
    $('n-pace').textContent = (perMin >= 10 ? Math.round(perMin) : perMin.toFixed(1)) + ' / min';
  } else $('n-pace').textContent = '–';
  if (!$('recordsTray').hidden) fillRecords();
  drawChart();
}
function drawChart() {
  const c = $('chart');
  const r = c.getBoundingClientRect();
  if (!r.width) return;
  c.width = r.width * DPR; c.height = r.height * DPR;
  const g = c.getContext('2d');
  const w = c.width, h = c.height, pad = 6 * DPR;
  g.clearRect(0, 0, w, h);
  const terr = run ? run.settings.terrain : settings.terrain;
  const hist = run ? run.history.filter(x => (x.terrain || 'Flat') === terr) : [];
  if (!hist.length) { g.fillStyle = '#a9c7b8'; g.font = `${13 * DPR}px Archivo, system-ui, sans-serif`; g.fillText('Fills in after each generation', pad, h / 2); return; }
  const maxV = Math.max(1, ...hist.map(d => d.best)), minV = Math.min(0, ...hist.map(d => d.mean));
  const X = i => (hist.length === 1 ? w / 2 : pad + (i / (hist.length - 1)) * (w - 2 * pad));
  const Y = v => h - pad - ((v - minV) / (maxV - minV)) * (h - 2 * pad);
  g.strokeStyle = 'rgba(241,232,210,.12)'; g.lineWidth = DPR; g.fillStyle = '#a9c7b8'; g.font = `${11 * DPR}px Archivo, system-ui, sans-serif`;
  for (const v of [0, maxV / 2, maxV]) { g.beginPath(); g.moveTo(pad, Y(v)); g.lineTo(w - pad, Y(v)); g.stroke(); g.fillText(v.toFixed(0) + ' m', pad, Math.max(Y(v) - 3 * DPR, 12 * DPR)); }
  for (const [k, col] of [['mean', '#7fb59d'], ['best', '#ffd166']]) {
    g.strokeStyle = col; g.lineWidth = 2 * DPR; g.lineJoin = 'round';
    g.beginPath(); hist.forEach((d, i) => (i ? g.lineTo(X(i), Y(d[k])) : g.moveTo(X(i), Y(d[k])))); g.stroke();
  }
}

// ---------------------------------------------------------------------------
// Background: tell the worker when the tab is hidden, summarise on return
// ---------------------------------------------------------------------------
let awayFrom = null;
document.addEventListener('visibilitychange', () => {
  const visible = document.visibilityState === 'visible';
  send('visible', { visible });
  if (!visible && run) awayFrom = { gen: run.generation, best: bestHere() };
  if (visible && awayFrom && run) {
    const gens = run.generation - awayFrom.gen;
    if (gens > 0) {
      const now = bestHere();
      toast(`While you were away: ${gens} more generation${gens === 1 ? '' : 's'}. ` +
        (now > awayFrom.best + 0.05 ? `Best went from ${awayFrom.best.toFixed(1)} to ${now.toFixed(1)} m.` : `Best is still ${now.toFixed(1)} m.`), 5000);
    }
    awayFrom = null;
  }
});

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------
let last = performance.now();
function loop(now) {
  const raw = (now - last) / 1000;
  const dt = Math.min(0.05, raw);
  last = now; time += dt;
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  const rect = freeRect();
  // Every frame drives the simulation forward (it keeps running while you
  // edit); only the world view asks for poses back.
  send('tick', { dt: Math.min(0.1, raw), want: mode !== 'edit', at: Date.now() });
  if (frameQueue.length) showFrame(frameQueue.shift());
  if (mode === 'edit') {
    editor.layout(rect);
    editor.draw(ctx, dt);
  } else {
    const live = frame && run && mode === 'evolve' && frame.roundBest > bestHere();
    stage.draw(ctx, rect, W, H, frame, {
      body: run ? run.body : PRESETS.Strider, mode, speed, paused, camDt: Math.min(0.5, raw), time,
      crowd: prefs.crowd, camera: prefs.camera, flagX: live ? frame.roundBest : bestHere(), live,
    }, dt);
  }
  if (run) {
    $('s-gen').textContent = String(run.generation + 1);
    $('s-best').textContent = bestHere() > 0 ? bestHere().toFixed(1) + ' m' : '–';
  }
  if (frame && mode !== 'edit') {
    $('s-now').textContent = (Number.isFinite(frame.leaderDist) ? Math.max(0, frame.leaderDist) : 0).toFixed(1) + ' m';
    $('prog').style.width = Math.min(100, (frame.t / frame.round) * 100) + '%';
  }
  requestAnimationFrame(loop);
}

// ---------------------------------------------------------------------------
// Start: resume a saved run, or start the Strider so something moves at once
// ---------------------------------------------------------------------------
Object.assign(settings, fetchStored('.settings') || {});
Object.assign(prefs, fetchStored('.prefs') || {});
$('crowdBtn').setAttribute('aria-pressed', String(prefs.crowd));
$('camTxt').textContent = prefs.camera === 'follow' ? 'Follow' : 'Overview';
$('camBtn').setAttribute('aria-pressed', String(prefs.camera === 'overview'));
syncSettings(); resize();
// The first tap anywhere enables sound (browsers require a gesture).
addEventListener('pointerdown', () => sound.unlock(), { once: true });

const saved = fetchStored('');
if (saved && saved.version === 3 && saved.population?.length) {
  run = saved;
  Object.assign(settings, saved.settings);
  syncSettings();
  send('resume', { state: saved });
  setMode('evolve');
  toast(`Welcome back. Picked up at generation ${saved.generation + 1}.`, 3500);
} else {
  startRun(PRESETS.Strider);
  setTimeout(() => toast('Tap Edit to design your own creature', 4000), 2500);
}
refreshMenu();
requestAnimationFrame(loop);

// For automated checks.
window.__walker = {
  get mode() { return mode; }, get run() { return run; }, get frame() { return frame; }, editor, stage,
  enterEdit, finishEdit, startRun, cloneBody,
};
