// sim.js
// Physics, terrain and evolution for "Evolve a Walker". No drawing here, so
// the same file runs in the page, in the worker and in Node tests.
//
// A creature is joints (nodes) connected by bones. Each bone is a rigid bar in
// a 2D physics world (planck.js, a port of Box2D). Where bones meet, the joint
// is either a MOTOR, which swings back and forth on its own rhythm, or LOCKED,
// which holds its angle like a weld. A motor's rhythm is:
//     target angle = offset + amplitude · sin(2π · tempo · t + phase)
// Those numbers, one set per motor plus one shared tempo and one shared
// "power" (how hard and fast this creature's motors can drive), are the genes.
// Each generation, every creature walks for a few seconds; the ones that get
// furthest pass their genes on, mixed and slightly mutated.

const pl = () => globalThis.planck;

export const SIM = {
  dt: 1 / 60,
  boneThickness: 0.05,    // m: thin bars, so complex bodies stay readable
  footRadius: 0.058,       // m: feet are the chunkiest part
  density: 22,            // kg/m²
  torque: 4.0,            // stall torque per motor, in N·m for each kg the creature weighs, at 100% power
  maxAngle: Math.PI,      // full swing: a motor may aim anywhere within half a turn each way
  maxSpeed: 15,           // rad/s no-load motor speed at 100% power (about 2.4 turns a second)
  substeps: 2, velIters: 8, posIters: 4,
  chain: false, coreGap: 0,     // ground is solid columns only (see Arena)
  gain: 10,               // how hard a motor chases its target angle
  maxWidth: 2.0,          // m: size cap so nobody wins by building a giant
  maxHeight: 1.5,
  maxBones: 16,
};

// ---------------------------------------------------------------------------
// Seeded random numbers, so a terrain is the same every generation
// ---------------------------------------------------------------------------
export function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}
const gauss = r => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---------------------------------------------------------------------------
// Bodies
// ---------------------------------------------------------------------------

/** Starting shapes. Coordinates in metres, y up; `locks` lists locked joints. */
export const PRESETS = {
  Strider: {
    nodes: [[-0.5, 0.72], [0.5, 0.72], [-0.6, 0.34], [-0.5, 0], [0.6, 0.34], [0.5, 0], [-0.25, 0.34], [0.25, 0.34], [-0.3, 0], [0.3, 0]],
    bones: [[0, 1], [0, 2], [2, 3], [1, 4], [4, 5], [0, 6], [6, 8], [1, 7], [7, 9]], locks: [],
  },
  Inchworm: {
    nodes: [[-0.7, 0], [-0.25, 0.28], [0.25, 0.28], [0.7, 0]],
    bones: [[0, 1], [1, 2], [2, 3]], locks: [],
  },
  Hopper: {
    nodes: [[-0.35, 0.7], [0.35, 0.7], [0.1, 0.35], [0.2, 0], [-0.7, 0.35]],
    bones: [[0, 1], [1, 2], [2, 3], [0, 4]], locks: [],
  },
  Biped: {
    nodes: [[0, 1.1], [0, 0.6], [-0.15, 0.3], [-0.05, 0], [0.15, 0.3], [0.25, 0]],
    bones: [[0, 1], [1, 2], [2, 3], [1, 4], [4, 5]], locks: [],
  },
  Crawler: {
    nodes: [[-0.8, 0.25], [-0.27, 0.25], [0.27, 0.25], [0.8, 0.25], [-0.27, 0], [0.27, 0]],
    bones: [[0, 1], [1, 2], [2, 3], [1, 4], [2, 5]], locks: [],
  },
  Wheelie: {   // a stiff triangle body with two swinging legs
    nodes: [[-0.4, 0.45], [0.4, 0.45], [0, 0.8], [-0.55, 0], [0.55, 0]],
    bones: [[0, 1], [1, 2], [2, 0], [0, 3], [1, 4]], locks: [2],
  },
};

export function cloneBody(b) {
  return { nodes: b.nodes.map(p => [...p]), bones: b.bones.map(x => [...x]), locks: [...(b.locks || [])] };
}

/** Joints implied by a body: at each node the first bone links to each other bone. */
export function jointsOf(body) {
  const at = body.nodes.map(() => []);
  body.bones.forEach(([a, b], i) => { at[a].push(i); at[b].push(i); });
  const locks = new Set(body.locks || []);
  const out = [];
  at.forEach((list, node) => {
    for (let k = 1; k < list.length; k++) out.push({ node, a: list[0], b: list[k], locked: locks.has(node) });
  });
  return out;
}
export const motorsOf = body => jointsOf(body).filter(j => !j.locked);

export function bounds(body) {
  const used = new Set(body.bones.flat());
  const pts = body.nodes.filter((_, i) => used.has(i));
  if (!pts.length) return { minX: 0, maxX: 0, minY: 0, maxY: 0, w: 0, h: 0 };
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const b = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  return { ...b, w: b.maxX - b.minX, h: b.maxY - b.minY };
}

/**
 * Everything that stops a body from being evolved, as { text, nodes, bones }
 * so the editor can highlight the culprits. null means it is fine.
 */
export function validateBody(body) {
  if (body.bones.length < 2) return { text: 'Your creature needs at least two bones. Drag out from a joint to add one.' };
  if (body.bones.length > SIM.maxBones) return { text: `Keep it to ${SIM.maxBones} bones or fewer.` };
  const short = body.bones.findIndex(([a, b]) => Math.hypot(body.nodes[b][0] - body.nodes[a][0], body.nodes[b][1] - body.nodes[a][1]) < 0.08);
  if (short >= 0) return { text: 'One bone is too short. Pull its joints apart.', bones: [short] };
  const used = new Set(body.bones.flat());
  const loose = body.nodes.map((_, i) => i).filter(i => !used.has(i));
  if (loose.length) return { text: 'There is a joint with no bones. Erase it or connect it.', nodes: loose };
  // Connected?
  const seen = new Set([body.bones[0][0]]);
  const stack = [body.bones[0][0]];
  while (stack.length) {
    const n = stack.pop();
    for (const [a, b] of body.bones) {
      const o = a === n ? b : b === n ? a : -1;
      if (o >= 0 && !seen.has(o)) { seen.add(o); stack.push(o); }
    }
  }
  const apart = [...used].filter(n => !seen.has(n));
  if (apart.length) return { text: 'Some bones are not joined to the rest. Connect them into one body.', nodes: apart };
  if (!motorsOf(body).length) return { text: 'Your creature has no motors, so it cannot move. Tap a locked joint with the Joint tool to make it a motor.' };
  const bb = bounds(body);
  if (bb.w > SIM.maxWidth + 1e-6 || bb.h > SIM.maxHeight + 1e-6) return { text: `Keep it inside the ${SIM.maxWidth} by ${SIM.maxHeight} m frame.` };
  return null;
}

/** Drop unused nodes, renumber, and centre the body on x = 0. */
export function tidyBody(body) {
  const used = [...new Set(body.bones.flat())].sort((a, b) => a - b);
  const map = new Map(used.map((n, i) => [n, i]));
  const nodes = used.map(n => [...body.nodes[n]]);
  const cx = (Math.min(...nodes.map(n => n[0])) + Math.max(...nodes.map(n => n[0]))) / 2;
  return {
    nodes: nodes.map(([x, y]) => [+(x - cx).toFixed(3), +y.toFixed(3)]),
    bones: body.bones.map(([a, b]) => [map.get(a), map.get(b)]),
    locks: (body.locks || []).filter(n => map.has(n)).map(n => map.get(n)),
  };
}

// ---------------------------------------------------------------------------
// Genomes: one tempo, plus amplitude / phase / offset for every motor
// ---------------------------------------------------------------------------

export function randomGenome(body, r) {
  return {
    body: cloneBody(body),
    freq: 0.6 + r() * 1.4,
    power: 0.5 + r() * 0.5,
    motors: motorsOf(body).map(() => ({ amp: 0.3 + r() * 1.7, phase: r() * Math.PI * 2, offset: (r() - 0.5) * 1.6 })),
  };
}
export const cloneGenome = g => JSON.parse(JSON.stringify(g));

/** Uniform crossover: each motor's rhythm comes from one parent or the other. */
/** Genomes saved before the power gene existed count as fairly strong. */
export const genePower = g => (Number.isFinite(g.power) ? g.power : 0.8);

function crossover(a, b, r) {
  return {
    body: cloneBody(a.body),
    freq: r() < 0.5 ? a.freq : b.freq,
    power: r() < 0.5 ? genePower(a) : genePower(b),
    motors: a.motors.map((m, i) => ({ ...(r() < 0.5 ? m : b.motors[i]) })),
  };
}

function mutate(g, r, rate) {
  const p = 0.25 * rate;
  if (r() < p) g.freq = clamp(g.freq + gauss(r) * 0.15 * rate, 0.3, 3);
  if (r() < p) g.power = clamp(genePower(g) + gauss(r) * 0.12 * rate, 0.2, 1);
  for (const m of g.motors) {
    if (r() < p) m.amp = clamp(m.amp + gauss(r) * 0.3 * rate, 0, Math.PI);
    if (r() < p) m.phase = (m.phase + gauss(r) * 0.7 * rate + Math.PI * 4) % (Math.PI * 2);
    if (r() < p) m.offset = clamp(m.offset + gauss(r) * 0.3 * rate, -Math.PI, Math.PI);
  }
  return g;
}

/** Next generation: best two survive, the rest are mutated children of the better half. */
export function nextGeneration(genomes, fitness, r, rate = 1) {
  const ranked = genomes.map((g, i) => i).sort((a, b) => fitness[b] - fitness[a]).map(i => genomes[i]);
  const half = ranked.slice(0, Math.max(2, Math.ceil(ranked.length / 2)));
  const pick = () => {
    let best = Math.floor(r() * half.length);
    for (let k = 0; k < 2; k++) best = Math.min(best, Math.floor(r() * half.length));   // best of three
    return half[best];
  };
  const next = [cloneGenome(ranked[0]), cloneGenome(ranked[1] || ranked[0])];
  while (next.length < genomes.length) {
    const child = r() < 0.7 ? crossover(pick(), pick(), r) : cloneGenome(pick());
    next.push(mutate(child, r, rate));
  }
  return next;
}

// ---------------------------------------------------------------------------
// Terrain: a ground line (any x spacing, vertical steps allowed) plus rocks
// ---------------------------------------------------------------------------

export const TERRAINS = ['Flat', 'Hills', 'Stairs', 'Rubble'];
const END = 260;

function hull(points) {   // convex hull, monotone chain
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of p.reverse()) { while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

/**
 * Cut a small 45° bevel into every sharp outward corner (the lip of a step,
 * the edge of a pit). A perfectly sharp corner can catch a leg right at its
 * joint, with one bone on each face, and pry the joint apart; a bevel lets the
 * leg slide off instead, as it would on a real worn step.
 */
function bevel(pts, size) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i], [cx, cy] = pts[i + 1];
    const l1 = Math.hypot(bx - ax, by - ay), l2 = Math.hypot(cx - bx, cy - by);
    const cross = (bx - ax) * (cy - by) - (by - ay) * (cx - bx);
    const turn = Math.abs(cross) / (l1 * l2 || 1);          // sin of the turn angle
    if (cross < 0 && turn > 0.5 && l1 > 1e-4 && l2 > 1e-4) {   // an outward corner of at least 30°
      const c = Math.min(size, l1 / 3, l2 / 3);
      out.push([+(bx - (bx - ax) / l1 * c).toFixed(4), +(by - (by - ay) / l1 * c).toFixed(4)]);
      out.push([+(bx + (cx - bx) / l2 * c).toFixed(4), +(by + (cy - by) / l2 * c).toFixed(4)]);
    } else out.push(pts[i]);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

export function makeTerrain(name, seed = 11) {
  const r = rng(seed);
  const pts = [[-8, 0], [1.6, 0]];
  const rocks = [], blocks = [];   // blocks: [x0, x1, bottom, top] slabs overhead
  let x = 1.6, y = 0;
  const push = (nx, ny) => { x = nx; y = ny; pts.push([+x.toFixed(3), +y.toFixed(3)]); };

  if (name === 'Hills') {
    // Rolling hills that grow taller further out: up to ~1.6 m high.
    for (let gx = 1.85; gx <= END; gx += 0.25) {
      const k = gx - 1.6;
      const amp = Math.min(1.6, 0.35 + k * 0.03);
      push(gx, amp * 0.5 * (1 - Math.cos(k * 0.55)) + 0.18 * Math.sin(k * 1.4) * Math.min(1, k / 4));
    }
  } else if (name === 'Stairs') {
    // Flights of real steps going up and down, separated by landings.
    // Risers start around knee height for a small creature and get taller
    // further out: 18 cm at first, up to 45 cm.
    while (x < END) {
      const far = Math.min(1, x / 50);
      const up = y < 0.4 ? true : y > 4 ? false : r() < 0.6;
      const n = 2 + Math.floor(r() * 4);
      for (let i = 0; i < n && x < END; i++) {
        const rise = (0.18 + r() * (0.1 + 0.17 * far)) * (up ? 1 : -1);
        push(x, y + rise);                            // vertical riser
        push(x + 0.4 + r() * (0.8 - 0.3 * far), y);   // tread
      }
      push(x + 0.8 + r() * 1.4, y);                   // landing
    }
  } else if (name === 'Rubble') {
    // The hardest ground: a random mix of every kind of obstacle, getting
    // rougher further out. Rough rocky stretches, steep hills, broken
    // staircases, runs of trenches, wide gaps, tall ledges, and slabs hanging
    // overhead that cap how high a creature can jump (and how tall it can be).
    const pit = (w, d) => {
      push(x + 0.04, y - d);
      push(x + w, y + (r() - 0.5) * 0.06);
      push(x + 0.04, y + d + (r() - 0.5) * 0.04);
    };
    const rough = (len, far) => {
      const end = x + len;
      while (x < end) push(x + 0.15 + r() * 0.3, clamp(y + (r() - 0.5) * (0.14 + 0.16 * far), -0.8, 5));
    };
    let last = '';
    while (x < END) {
      const far = Math.min(1, x / 60);
      const roll = r();
      let kind = x < 4 ? 'rough' :
        roll < 0.2 ? 'rough' : roll < 0.36 ? 'hill' : roll < 0.52 ? 'stairs' : roll < 0.66 ? 'trenches' :
        roll < 0.76 ? 'gap' : roll < 0.84 ? 'ledge' : 'ceiling';
      if (kind === last && kind !== 'rough') kind = 'rough';
      last = kind;
      if (kind === 'rough') rough(1 + r() * 2.5, far);
      else if (kind === 'hill') {
        const len = 2.5 + r() * 4, h = (0.4 + r() * (0.6 + 0.8 * far)) * (y > 2.5 ? -1 : r() < 0.7 ? 1 : -1);
        const x0 = x, y0 = y;
        for (let gx = 0.25; gx <= len; gx += 0.25) push(x0 + gx, y0 + h * 0.5 * (1 - Math.cos(Math.PI * 2 * gx / len)) * (gx / len < 0.5 ? 1 : 1) + (r() - 0.5) * 0.06);
      } else if (kind === 'stairs') {
        const up = y < 0.3 ? true : y > 3 ? false : r() < 0.55;
        const n = 2 + Math.floor(r() * 4);
        for (let i = 0; i < n; i++) {
          push(x, y + (0.15 + r() * (0.15 + 0.15 * far)) * (up ? 1 : -1));
          push(x + 0.3 + r() * 0.5, y + (r() - 0.5) * 0.04);
        }
      } else if (kind === 'trenches') {
        const n = 2 + Math.floor(r() * (2 + 2 * far));
        for (let i = 0; i < n; i++) { pit(0.3 + r() * 0.45, 0.25 + r() * (0.2 + 0.25 * far)); push(x + 0.2 + r() * 0.35, y); }
      } else if (kind === 'gap') {
        pit(0.6 + r() * (0.5 + 0.5 * far), 0.35 + r() * (0.3 + 0.3 * far));
      } else if (kind === 'ledge') {
        push(x, y + (0.4 + r() * (0.2 + 0.25 * far)) * (y > 3 ? -1 : 1));   // a tall single step
        rough(0.6 + r(), far);
      } else {
        // Flat-ish floor with a slab overhead: a low tunnel, or a high lid
        // that stops big jumps.
        const len = 1.2 + r() * (1.5 + 2 * far);
        const x0 = x;
        rough(len, far * 0.3);
        let floor = -Infinity;
        for (const [px, py] of pts) if (px >= x0 - 0.1 && px <= x + 0.1) floor = Math.max(floor, py);
        const low = r() < 0.55;
        const clear = low ? 0.75 + r() * (0.6 - 0.15 * far) : 1.8 + r() * 0.8;
        const thick = 0.25 + r() * 0.35;
        blocks.push([+(x0 + 0.1).toFixed(3), +(x - 0.1).toFixed(3), +(floor + clear).toFixed(3), +(floor + clear + thick).toFixed(3)]);
      }
      // Rocks scattered on top, more and bigger further out.
      for (let k = kind === 'rough' ? 3 : 1; k > 0; k--) if (kind !== 'ceiling' && r() < 0.5 + 0.3 * far) {
        const rad = 0.07 + r() * (0.12 + 0.2 * far);
        const cx = x - r() * 0.4, cy = groundY(pts, cx) + rad * (0.1 + r() * 0.5);
        const corner = [];
        for (let i = 0; i < 7; i++) {
          const a = (i / 7) * Math.PI * 2 + r() * 0.5;
          const rr = rad * (0.65 + r() * 0.35);
          corner.push([cx + Math.cos(a) * rr * 1.25, cy + Math.sin(a) * rr * 0.8]);
        }
        rocks.push(hull(corner).map(([px, py]) => [+px.toFixed(3), +py.toFixed(3)]));
      }
    }
  } else {
    pts.push([END, 0]);
  }
  pts.push([pts[pts.length - 1][0] + 20, pts[pts.length - 1][1]]);
  return { name, seed, pts: bevel(pts, 0.05), rocks, blocks };
}

/** Ground height at x (top surface of the ground line; vertical steps take the higher side). */
export function groundY(pts, x) {
  let lo = 0, hi = pts.length - 1;
  if (x <= pts[0][0]) return pts[0][1];
  if (x >= pts[hi][0]) return pts[hi][1];
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (pts[mid][0] <= x) lo = mid; else hi = mid; }
  const [x0, y0] = pts[lo], [x1, y1] = pts[hi];
  if (x1 - x0 < 1e-6) return Math.max(y0, y1);
  return y0 + (y1 - y0) * ((x - x0) / (x1 - x0));
}

// ---------------------------------------------------------------------------
// A generation living in one physics world
// ---------------------------------------------------------------------------

/**
 * Builds every genome into one world. Creatures share a negative collision
 * group, so they pass through each other and only touch the ground: each is
 * judged alone, yet they all walk side by side, which is the fun to watch.
 *
 * Score: the furthest the creature's centre of mass gets during the round.
 * Using the furthest point (not where it ends) means a creature that passes
 * the best flag has beaten it, even if it then falls back.
 */
export class Arena {
  // power: the menu's motor power setting, 1 = the full SIM.torque / maxSpeed.
  constructor(genomes, terrain, { events = false, power = 0.7 } = {}) {
    this.power = power;
    const P = pl();
    this.world = new P.World({ gravity: P.Vec2(0, -10) });
    this.terrain = terrain;
    const ground = this.world.createBody();
    // Duplicate points break a chain, so drop any that repeat.
    const gp = terrain.pts.filter((p, i, a) => i === 0 || Math.hypot(p[0] - a[i - 1][0], p[1] - a[i - 1][1]) > 1e-4);
    if (SIM.chain) ground.createFixture(P.Chain(gp.map(([x, y]) => P.Vec2(x, y)), false), { friction: 1.0, userData: 'ground' });
    // The ground is a row of solid columns, one under each stretch of surface.
    // (A paper-thin surface line let a thin bone get pushed through it at a
    // step's lip, ending up with one bone above and one below, and the joint
    // between them torn apart. Solid ground always pushes a bone back out
    // the way it came in.)
    if (SIM.core !== false) for (let i = 1; i < gp.length; i++) {
      const [x0, y0] = gp[i - 1], [x1, y1] = gp[i];
      if (x1 - x0 < 0.005) continue;                 // vertical risers: the neighbours' sides form the wall
      const base = Math.min(y0, y1) - 1.5;
      ground.createFixture(P.Polygon([P.Vec2(x0, y0 - SIM.coreGap), P.Vec2(x0, base), P.Vec2(x1, base), P.Vec2(x1, y1 - SIM.coreGap)]), { friction: 1.0, userData: 'ground' });
    }
    for (const [x0, x1, y0, y1] of terrain.blocks || []) {
      ground.createFixture(P.Box((x1 - x0) / 2, (y1 - y0) / 2, P.Vec2((x0 + x1) / 2, (y0 + y1) / 2), 0), { friction: 0.8, userData: 'ground' });
    }
    for (const rock of terrain.rocks) {
      ground.createFixture(P.Polygon(rock.map(([x, y]) => P.Vec2(x, y))), { friction: 1.0, userData: 'ground' });
    }
    this.t = 0;
    this.events = events ? [] : null;      // foot landings, for effects in the page
    this.creatures = genomes.map((g, i) => this.build(g, i));
    if (events) {
      this.world.on('begin-contact', c => {
        const fa = c.getFixtureA(), fb = c.getFixtureB();
        const foot = fa.getUserData()?.foot ? fa : fb.getUserData()?.foot ? fb : null;
        const bone = !foot && (fa.getUserData()?.bone ? fa : fb.getUserData()?.bone ? fb : null);
        const f = foot || bone;
        if (!f || this.events.length > 64) return;
        const body = f.getBody();
        const v = body.getLinearVelocity();
        const speed = Math.hypot(v.x, v.y);
        if (speed < (foot ? 0.25 : 0.9)) return;
        const ud = f.getUserData();
        const p = foot ? body.getWorldPoint(ud.local) : body.getPosition();
        this.events.push([p.x, p.y - (foot ? SIM.footRadius : 0), speed, ud.c, foot ? 1 : 0]);
      });
    }
  }

  build(genome, index) {
    const P = pl();
    const { nodes, bones } = genome.body;
    const minY = Math.min(...nodes.map(n => n[1]));
    const lift = groundY(this.terrain.pts, 0) + SIM.footRadius + 0.02 - minY;
    const degree = nodes.map(() => 0);
    bones.forEach(([a, b]) => { degree[a]++; degree[b]++; });

    const halves = [], feet = [];
    const bodies = bones.map(([a, b], bi) => {
      const [ax, ay] = nodes[a], [bx, by] = nodes[b];
      const len = Math.hypot(bx - ax, by - ay);
      const body = this.world.createDynamicBody({ position: P.Vec2((ax + bx) / 2, (ay + by) / 2 + lift), angle: Math.atan2(by - ay, bx - ax) });
      body.createFixture(P.Box(len / 2, SIM.boneThickness / 2), { density: SIM.density, friction: 0.7, filterGroupIndex: -1, userData: { bone: true, c: index } });
      halves.push(len / 2);
      for (const [n, sign] of [[a, -1], [b, 1]]) {
        if (degree[n] !== 1) continue;
        const local = P.Vec2(sign * len / 2, 0);
        body.createFixture(P.Circle(local, SIM.footRadius), { density: SIM.density * 0.6, friction: 1.4, filterGroupIndex: -1, userData: { foot: true, local, c: index } });
        feet.push({ bone: bi, x: local.x });
      }
      body.setAngularDamping(0.4);
      return body;
    });

    const motors = [], locks = [], motorNodes = [], lockNodes = [];
    const footNodes = [];
    bones.forEach(([a, b]) => { for (const n of [a, b]) if (degree[n] === 1) footNodes.push(n); });
    let mi = 0;
    for (const j of jointsOf(genome.body)) {
      const [x, y] = nodes[j.node];
      const anchor = P.Vec2(x, y + lift);
      if (j.locked) {
        const joint = this.world.createJoint(P.WeldJoint({ frequencyHz: 0, dampingRatio: 0 }, bodies[j.a], bodies[j.b], anchor));
        locks.push({ joint, bone: j.a }); lockNodes.push(j.node);
      } else {
        const joint = this.world.createJoint(P.RevoluteJoint({
          enableMotor: true, maxMotorTorque: 0,      // set every step from the motor model
          enableLimit: false,
        }, bodies[j.a], bodies[j.b], anchor));
        motors.push({ joint, gene: genome.motors[mi++], bone: j.a }); motorNodes.push(j.node);
      }
    }
    const c = { genome, bodies, halves, feet, motors, locks, motorNodes, lockNodes, footNodes, startX: 0, best: 0 };
    c.mass = bodies.reduce((s, b) => s + b.getMass(), 0);
    c.startX = this.centerX(c);
    return c;
  }

  centerX(c) {
    let m = 0, x = 0;
    for (const b of c.bodies) { const mm = b.getMass(); m += mm; x += b.getWorldCenter().x * mm; }
    return x / m;
  }

  step() {
    const w = 2 * Math.PI;
    for (const c of this.creatures) {
      // Each motor behaves like a small electric motor: full torque when
      // stalled, falling to nothing at its top speed. Power (the menu setting
      // times this creature's own power gene) scales both.
      // A motor jammed against the ground can pull its own joint apart. When
      // that starts, the creature goes limp for half a second so the joints
      // snap back together instead of tearing further.
      if (c.limp > 0) c.limp--;
      const p = c.limp > 0 ? 0 : this.power * genePower(c.genome);
      const f = c.genome.freq, tmax = SIM.torque * c.mass * p, vmax = Math.max(0.5, SIM.maxSpeed * p);
      for (const m of c.motors) {
        const g = m.gene;
        const target = clamp(g.offset + g.amp * Math.sin(w * f * this.t + g.phase), -SIM.maxAngle, SIM.maxAngle);
        const spin = m.joint.getJointSpeed();
        m.joint.setMotorSpeed(clamp(SIM.gain * (target - m.joint.getJointAngle()), -vmax, vmax));
        m.joint.setMaxMotorTorque(tmax * Math.max(0.05, 1 - Math.abs(spin) / vmax));
      }
    }
    // Two half steps per frame keep joints tight under strong motors.
    for (let k = 0; k < SIM.substeps; k++) this.world.step(SIM.dt / SIM.substeps, SIM.velIters, SIM.posIters);
    this.t += SIM.dt;
    // Track each creature's furthest progress (every few steps is plenty).
    if (Math.round(this.t / SIM.dt) % 4 === 0) {
      for (const c of this.creatures) {
        // A creature jammed so hard that a joint pulls apart stops scoring for
        // the rest of the round, so evolution never rewards physics glitches.
        if (!c.broken) for (const m of c.joints ||= [...c.motors, ...c.locks]) {
          const a = m.joint.getAnchorA(), b = m.joint.getAnchorB();
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          if (d > 0.1 && !(c.limp > 0)) c.limp = 30;
          if (d > 0.2) { c.broken = true; break; }
        }
        if (c.broken) continue;
        const d = this.centerX(c) - c.startX;
        if (Number.isFinite(d) && d > c.best) c.best = d;
      }
    }
  }

  /** Final scores: furthest progress of each creature, in metres. */
  scores() {
    return this.creatures.map(c => {
      const d = this.centerX(c) - c.startX;
      if (Number.isFinite(d) && d > c.best) c.best = d;
      return Number.isFinite(c.best) ? c.best : -99;
    });
  }

  /** What the renderer needs per creature, given bone poses only. */
  layout() {
    let first = 0, mfirst = 0;
    return this.creatures.map(c => {
      const index = new Map(c.bodies.map((b, i) => [b, i]));
      const local = j => { const a = j.getLocalAnchorA(); return [index.get(j.getBodyA()), a.x, a.y]; };
      const out = {
        first, mfirst, halves: c.halves,
        feet: c.feet.map(f => [f.bone, f.x]),
        motors: c.motors.map(m => local(m.joint)),
        locks: c.locks.map(l => local(l.joint)),
        // For drawing bones joint-to-joint: which node each bone end is,
        // and which node each motor, lock and foot sits on.
        bones: c.genome.body.bones,
        nodeCount: c.genome.body.nodes.length,
        motorNodes: c.motorNodes, lockNodes: c.lockNodes, footNodes: c.footNodes,
      };
      first += c.bodies.length; mfirst += c.motors.length;
      return out;
    });
  }

  /** Bone poses [x, y, angle] and motor [angle, speed], packed flat. */
  snapshot() {
    const nb = this.creatures.reduce((n, c) => n + c.bodies.length, 0);
    const nm = this.creatures.reduce((n, c) => n + c.motors.length, 0);
    const poses = new Float32Array(nb * 3), motors = new Float32Array(nm * 2);
    let i = 0, j = 0;
    for (const c of this.creatures) {
      for (const b of c.bodies) { const p = b.getPosition(); poses[i++] = p.x; poses[i++] = p.y; poses[i++] = b.getAngle(); }
      for (const m of c.motors) { motors[j++] = m.joint.getJointAngle(); motors[j++] = m.joint.getMotorSpeed(); }
    }
    const events = this.events ? this.events.splice(0) : [];
    return { poses, motors, events };
  }

  /** The creature furthest along now, plus the best progress anyone made this round. */
  leader() {
    let index = 0, dist = -Infinity, roundBest = 0;
    this.creatures.forEach((c, i) => {
      const d = this.centerX(c) - c.startX;
      if (Number.isFinite(d) && d > dist) { dist = d; index = i; }
      if (c.best > roundBest) roundBest = c.best;
    });
    return { index, dist, roundBest, comX: this.centerX(this.creatures[index]) };
  }
}
