// worker.js
// The evolution engine, on its own thread so the page stays smooth and
// evolution keeps going while you edit, or while the tab is hidden.
//
// Visible: the worker runs on its own clock at the chosen speed and, when the
// page asks ("tick"), sends the latest bone poses, motor angles and foot
// landings to draw.
// Hidden: nothing is drawn, so it runs flat out in short slices ("turbo"),
// yielding between slices so it still hears messages.
// Either way, after every generation it sends the whole run state, which the
// page saves so a reload picks up where it left off.

import * as planck from '../lib/planck.min.mjs';
globalThis.planck = planck;
import { SIM, rng, randomGenome, nextGeneration, makeTerrain, Arena, cloneGenome } from './sim.js';

const DEFAULTS = { terrain: 'Flat', pop: 24, rate: 1, round: 12, background: true, power: 0.7 };

let S = null;                 // the run: everything worth saving
let arena = null, terrain = null;
let rand = rng(1);
let speed = 1, paused = false, visible = true;
let watchArena = null, watchGenome = null, watchTerrain = null;
let turboRunning = false;

function newRun(body, settings) {
  return {
    version: 3,
    settings: { ...DEFAULTS, ...settings },
    body,
    population: [],
    generation: 0,
    history: [],            // [{ best, mean }] per generation
    bestEver: null,
    bestEverDist: 0,
    bestByTerrain: {},      // best distance on each ground type
    records: [],            // [{ gen, dist, genome, terrain }] whenever the record jumped
    seed: (Math.random() * 1e9) | 0,
  };
}

function buildArena() {
  if (!terrain || terrain.name !== S.settings.terrain) terrain = makeTerrain(S.settings.terrain, S.seed % 1000);
  arena = new Arena(S.population, terrain, { events: true, power: S.settings.power });
  postMessage({ type: 'layout', which: 'evolve', layout: arena.layout(), terrain, generation: S.generation });
}

function endGeneration() {
  const fit = arena.scores();
  const best = Math.max(...fit);
  const mean = fit.reduce((a, b) => a + b, 0) / fit.length;
  S.history.push({ best: +best.toFixed(3), mean: +mean.toFixed(3), terrain: arena.terrain.name });   // the ground this round ran on
  // Records are kept per ground type, so switching to rubble doesn't compare
  // against a flat-ground best.
  const terr = arena.terrain.name;
  S.bestByTerrain = S.bestByTerrain || {};
  const prev = S.bestByTerrain[terr] || 0;
  let record = null;
  if (best > S.bestEverDist) { S.bestEverDist = best; S.bestEver = cloneGenome(S.population[fit.indexOf(best)]); }
  if (best > prev + 1e-6) {
    S.bestByTerrain[terr] = best;
    if (prev <= 0 || best > prev * 1.05) {
      record = { gen: S.generation + 1, dist: +best.toFixed(2), genome: cloneGenome(S.population[fit.indexOf(best)]), terrain: terr };
      S.records.push(record);
      if (S.records.length > 15) S.records.splice(1, 1);   // keep the first and the 14 latest
    }
  }
  let next = nextGeneration(S.population, fit, rand, S.settings.rate);
  while (next.length < S.settings.pop) next.push(randomGenome(S.body, rand));
  S.population = next.slice(0, S.settings.pop);
  S.generation++;
  buildArena();
  postMessage({ type: 'generation', generation: S.generation, best, mean, record, state: S, turbo: !visible, at: performance.now() });
}

function stepOnce() {
  if (watchArena) {
    watchArena.step();
    if (watchArena.t >= S.settings.round * 1.5) startWatch(watchGenome, watchTerrain);   // loop the replay
    return;
  }
  arena.step();
  if (arena.t >= S.settings.round) endGeneration();
}

function sendFrame() {
  const a = watchArena || arena;
  if (!a) return;
  const { poses, motors, events } = a.snapshot();
  const lead = a.leader();
  postMessage({
    type: 'frame', which: watchArena ? 'watch' : 'evolve', t: a.t, round: S.settings.round * (watchArena ? 1.5 : 1),
    poses, motors, events, leader: lead.index, leaderDist: lead.dist, roundBest: lead.roundBest, comX: lead.comX,
  }, [poses.buffer, motors.buffer]);
}

function startWatch(genome, terrainName) {
  watchGenome = genome; watchTerrain = terrainName;
  if (genome) {
    // Replay on the ground the record was set on.
    const t = terrainName && terrainName !== terrain.name ? makeTerrain(terrainName, S.seed % 1000) : terrain;
    watchArena = new Arena([genome], t, { events: true, power: S.settings.power });
    postMessage({ type: 'layout', which: 'watch', layout: watchArena.layout(), terrain: t });
  } else {
    watchArena = null;
    if (arena) postMessage({ type: 'layout', which: 'evolve', layout: arena.layout(), terrain, generation: S.generation });
  }
}

// --- visible loop -------------------------------------------------------------
// At 1x to 8x the simulation advances by exactly (frame time x speed) on each
// of the page's frames, so motion is even from frame to frame. At Max it runs
// on its own clock as fast as it can. If frames stop arriving (for example a
// slow device), the worker's own clock takes over so evolution never stalls.
let acc = 0, lastPump = 0, lastTick = 0, frameWanted = false, pumpQueued = false;
const channel = new MessageChannel();      // zero-delay wake-ups that timers don't throttle
channel.port1.onmessage = pump;
function schedule(delay) {
  if (pumpQueued) return;
  pumpQueued = true;
  if (delay) setTimeout(() => { pumpQueued = false; pump(); }, delay);
  else channel.port2.postMessage(0);
}
function advanceBy(seconds) {
  acc += seconds * (watchArena ? 1 : speed);
  let n = 0;
  while (acc >= SIM.dt && n < 60) { stepOnce(); acc -= SIM.dt; n++; }
  if (n === 60) acc = 0;
}
function pump() {
  pumpQueued = false;
  if (!S || !visible) return;
  const now = performance.now();
  const elapsed = Math.min(0.1, (now - (lastPump || now)) / 1000);
  lastPump = now;
  const fast = speed === 'max' && !watchArena;
  if (!paused) {
    if (fast) { while (performance.now() - now < 12) stepOnce(); }
    else if (now - lastTick > 250) advanceBy(elapsed);     // no frames lately: keep going on our own
  }
  if (frameWanted) { frameWanted = false; sendFrame(); }
  if (!paused) schedule(fast ? 0 : 40);
}

// --- hidden loop: flat out in ~60 ms slices -----------------------------------
const turboChannel = new MessageChannel();
turboChannel.port1.onmessage = turbo;
function turbo() {
  if (visible || paused || !S || !S.settings.background || watchArena) { turboRunning = false; return; }
  turboRunning = true;
  const t0 = performance.now();
  while (performance.now() - t0 < 60) {
    arena.step();
    if (arena.t >= S.settings.round) endGeneration();
  }
  turboChannel.port2.postMessage(0);
}
function wake() {
  if (!visible) { if (!turboRunning) turbo(); }
  else { lastPump = performance.now(); schedule(0); }
}

onmessage = e => {
  const m = e.data;
  switch (m.type) {
    case 'new':
      S = newRun(m.body, m.settings);
      rand = rng(S.seed);
      terrain = null;
      S.population = Array.from({ length: S.settings.pop }, () => randomGenome(S.body, rand));
      watchArena = null;
      buildArena();
      postMessage({ type: 'state', state: S });
      wake();
      break;
    case 'resume':
      S = m.state;
      S.settings = { ...DEFAULTS, ...S.settings };
      S.settings.power = Math.min(1, Math.max(0.1, S.settings.power ?? 0.7));
      rand = rng(S.seed + S.generation);
      terrain = null; watchArena = null;
      buildArena();
      wake();
      break;
    case 'settings':
      if (S) S.settings = { ...S.settings, ...m.settings };
      if (S) S.settings.power = Math.min(1, Math.max(0.1, S.settings.power ?? 0.7));
      wake();
      break;
    case 'speed': speed = m.speed; wake(); break;
    case 'pause': paused = m.paused; wake(); if (paused) sendFrame(); break;
    case 'visible': visible = m.visible; wake(); break;
    case 'watch': startWatch(m.genome, m.terrain); acc = 0; break;
    case 'tick': {
      if (!S) return;
      lastTick = performance.now();
      const fast = speed === 'max' && !watchArena;
      if (!paused && !fast && Date.now() - (m.at || 0) < 150) advanceBy(Math.min(0.1, m.dt));   // skip stale ticks so a slow device never builds a backlog
      if (!m.want) break;
      if (fast && !paused) { frameWanted = true; schedule(0); } else sendFrame();
      break;
    }
    case 'stop': S = null; arena = null; watchArena = null; break;
  }
};
