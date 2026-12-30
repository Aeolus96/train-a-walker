// editor.js
// The creature workbench, built for fingers first.
//
//   Build  - drag OUT of a joint to grow a bone. Let go on empty space to make
//            a new joint there, or on another joint to connect the two.
//            A plain tap never adds anything, so stray touches are harmless.
//            On an empty bench, drag anywhere to lay the first bone.
//   Move   - drag joints around.
//   Erase  - tap or swipe across joints and bones to delete them.
//   Joint  - tap a joint where bones meet to switch it between a motor (gear,
//            it swings) and locked (bolt, it holds its angle).
//
// Everything stays inside a fixed size frame, so no creature can win just by
// being enormous.

import { SIM, PRESETS, cloneBody, validateBody } from './sim.js';

const C = { bench: '#0c3427', grid: 'rgba(241,232,210,.06)', grid5: 'rgba(241,232,210,.13)', ground: '#f1e8d2',
  bone: '#ff7f50', foot: '#0b1f18', gear: '#ffd166', bolt: '#c9d6cf', ink: '#0b1f18', bad: '#ff4d3d', frame: 'rgba(241,232,210,.55)' };
const SNAP = 0.05;
const snap = v => Math.round(v / SNAP) * SNAP;
const HALF_W = SIM.maxWidth / 2;

export const TOOL_HINTS = {
  build: 'Drag out of a joint to grow a bone',
  move: 'Drag a joint to move it',
  erase: 'Tap or swipe across parts to erase them',
  joint: 'Tap a joint to switch motor ⟷ locked',
};

export class Editor {
  constructor(canvas, onChange) {
    this.canvas = canvas;
    this.onChange = onChange;
    this.body = cloneBody(PRESETS.Strider);
    this.tool = 'build';
    this.undoStack = []; this.redoStack = [];
    this.drag = null;          // current gesture
    this.flash = null;         // { nodes, bones, until } parts to highlight after an error
    this.hint = '';            // a short one-off message that overrides the tool hint
    this.t = 0;
    canvas.addEventListener('pointerdown', e => this.down(e));
    canvas.addEventListener('pointermove', e => this.move(e));
    canvas.addEventListener('pointerup', e => this.up(e));
    canvas.addEventListener('pointercancel', () => { this.drag = null; });
  }
  active() { return this.canvas.dataset.mode === 'edit'; }

  // ---- view: fit the size frame (plus a margin) into the free rectangle
  layout(rect) {
    this.rect = rect;
    this.scale = Math.min(rect.w / (SIM.maxWidth + 1.0), rect.h / (SIM.maxHeight + 0.75));
    this.ox = rect.x + rect.w / 2;
    this.oy = rect.y + rect.h - 0.3 * this.scale;
  }
  sx(x) { return this.ox + x * this.scale; }
  sy(y) { return this.oy - y * this.scale; }
  toWorld(px, py) {
    return [Math.max(-HALF_W, Math.min(HALF_W, snap((px - this.ox) / this.scale))),
            Math.max(0, Math.min(SIM.maxHeight, snap((this.oy - py) / this.scale)))];
  }

  // ---- history
  snapshot() { return JSON.stringify(this.body); }
  push() { this.undoStack.push(this.snapshot()); if (this.undoStack.length > 100) this.undoStack.shift(); this.redoStack = []; }
  undo() { if (!this.undoStack.length) return; this.redoStack.push(this.snapshot()); this.body = JSON.parse(this.undoStack.pop()); this.changed(); }
  redo() { if (!this.redoStack.length) return; this.undoStack.push(this.snapshot()); this.body = JSON.parse(this.redoStack.pop()); this.changed(); }
  load(body, record = true) { if (record) this.push(); this.body = cloneBody(body); this.fit(); this.changed(); }
  clear() { this.push(); this.body = { nodes: [], bones: [], locks: [] }; this.tool = 'build'; this.changed(); }
  setTool(t) { this.tool = t; this.hint = ''; this.changed(); }
  changed() { this.onChange?.(this); }
  problem() { return validateBody(this.body); }

  /** Pull any joint that sits outside the frame back inside it. */
  fit() {
    this.body.nodes = this.body.nodes.map(([x, y]) => [Math.max(-HALF_W, Math.min(HALF_W, x)), Math.max(0, Math.min(SIM.maxHeight, y))]);
  }

  /** Show which parts a validation error is about. */
  showProblem(p) {
    this.flash = { nodes: p.nodes || [], bones: p.bones || [], until: this.t + 2.5 };
  }

  degree() {
    const d = this.body.nodes.map(() => 0);
    this.body.bones.forEach(([a, b]) => { d[a]++; d[b]++; });
    return d;
  }

  // ---- hit testing (generous radii for fingers)
  nodeAt(px, py, radius = 26) {
    let best = -1, bestD = radius * radius;
    this.body.nodes.forEach(([x, y], i) => {
      const d = (this.sx(x) - px) ** 2 + (this.sy(y) - py) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  }
  boneAt(px, py, radius = 14) {
    let best = -1, bestD = radius;
    this.body.bones.forEach(([a, b], i) => {
      const ax = this.sx(this.body.nodes[a][0]), ay = this.sy(this.body.nodes[a][1]);
      const qx = this.sx(this.body.nodes[b][0]), qy = this.sy(this.body.nodes[b][1]);
      const l2 = (qx - ax) ** 2 + (qy - ay) ** 2 || 1;
      const t = Math.max(0, Math.min(1, ((px - ax) * (qx - ax) + (py - ay) * (qy - ay)) / l2));
      const d = Math.hypot(px - (ax + t * (qx - ax)), py - (ay + t * (qy - ay)));
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  }
  point(e) { const r = this.canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }

  removeNode(i) {
    this.body.bones = this.body.bones.filter(([a, b]) => a !== i && b !== i).map(([a, b]) => [a > i ? a - 1 : a, b > i ? b - 1 : b]);
    this.body.locks = this.body.locks.filter(n => n !== i).map(n => (n > i ? n - 1 : n));
    this.body.nodes.splice(i, 1);
  }
  /** After erasing bones, drop joints left with nothing attached. */
  pruneLoose() {
    const d = this.degree();
    for (let i = d.length - 1; i >= 0; i--) if (d[i] === 0) this.removeNode(i);
  }

  // ---- gestures
  down(e) {
    if (!this.active() || !e.isPrimary) return;
    this.canvas.setPointerCapture(e.pointerId);
    const [px, py] = this.point(e);
    const n = this.nodeAt(px, py);
    this.hint = '';
    this.drag = { px, py, x: px, y: py, from: n, moved: false, pushed: false, target: -1 };
    if (this.tool === 'erase') { this.push(); this.drag.pushed = true; this.eraseAt(px, py); }
  }
  move(e) {
    if (!this.active() || !this.drag || !e.isPrimary) return;
    const [px, py] = this.point(e);
    const d = this.drag;
    d.x = px; d.y = py;
    if (Math.hypot(px - d.px, py - d.py) > 8) d.moved = true;
    if (this.tool === 'move' && d.moved && d.from >= 0) {
      if (!d.pushed) { this.push(); d.pushed = true; }
      this.body.nodes[d.from] = this.toWorld(px, py);
      this.changed();
    } else if (this.tool === 'build') {
      const t = this.nodeAt(px, py, 30);
      d.target = t !== d.from ? t : -1;
    } else if (this.tool === 'erase') {
      this.eraseAt(px, py);
    }
  }
  up(e) {
    if (!this.active() || !this.drag || !e.isPrimary) return;
    const d = this.drag;
    this.drag = null;
    const [px, py] = this.point(e);
    if (this.tool === 'build') this.finishBuild(d, px, py);
    else if (this.tool === 'joint' && !d.moved) this.toggleJoint(d.from);
    else if (this.tool === 'move' && !d.moved && d.from < 0) this.hint = 'Drag a joint to move it';
    else if (this.tool === 'erase') { this.pruneLoose(); this.changed(); }
  }

  finishBuild(d, px, py) {
    const nodes = this.body.nodes;
    if (!d.moved) {
      // A tap adds nothing. Gently say how to build instead.
      this.hint = nodes.length ? 'Drag out of a joint to grow a bone' : 'Drag across the bench to lay the first bone';
      this.changed(); return;
    }
    if (d.from < 0 && nodes.length) { this.hint = 'Start the drag on a joint'; this.changed(); return; }
    if (this.body.bones.length >= SIM.maxBones) { this.hint = `That is the most bones allowed (${SIM.maxBones})`; this.changed(); return; }
    this.push();
    let a = d.from;
    if (a < 0) { nodes.push(this.toWorld(d.px, d.py)); a = nodes.length - 1; }   // first bone on an empty bench
    let b = d.target >= 0 ? d.target : this.nodeAt(px, py, 30);
    if (b === a) b = -1;
    if (b < 0) {
      const p = this.toWorld(px, py);
      const len = Math.hypot(p[0] - nodes[a][0], p[1] - nodes[a][1]);
      if (len < 0.1) { this.undoStack.pop(); if (d.from < 0) nodes.pop(); this.hint = 'Drag a little further for a bone'; this.changed(); return; }
      nodes.push(p); b = nodes.length - 1;
    }
    if (!this.body.bones.some(([p, q]) => (p === a && q === b) || (p === b && q === a))) this.body.bones.push([a, b]);
    else this.undoStack.pop();
    this.changed();
  }

  eraseAt(px, py) {
    const n = this.nodeAt(px, py, 20);
    if (n >= 0) { this.removeNode(n); this.changed(); return; }
    const b = this.boneAt(px, py, 12);
    if (b >= 0) { this.body.bones.splice(b, 1); this.changed(); }
  }

  toggleJoint(n) {
    if (n < 0) { this.hint = 'Tap a joint where bones meet'; this.changed(); return; }
    if (this.degree()[n] < 2) { this.hint = 'That is a foot. Tap a joint where two or more bones meet.'; this.changed(); return; }
    this.push();
    const i = this.body.locks.indexOf(n);
    if (i >= 0) this.body.locks.splice(i, 1); else this.body.locks.push(n);
    this.changed();
  }

  // ---- drawing
  draw(ctx, dt) {
    this.t += dt;
    const { x, y, w, h } = this.rect;
    const W = ctx.canvas.width, H = ctx.canvas.height;
    ctx.fillStyle = C.bench;
    ctx.fillRect(0, 0, W, H);
    // Grid: 10 cm squares, brighter every 50 cm.
    ctx.lineWidth = 1;
    const x0 = Math.floor((0 - this.ox) / this.scale * 10), x1 = Math.ceil((W - this.ox) / this.scale * 10);
    for (let g = x0; g <= x1; g++) {
      ctx.strokeStyle = g % 5 ? C.grid : C.grid5;
      ctx.beginPath(); ctx.moveTo(this.sx(g / 10), 0); ctx.lineTo(this.sx(g / 10), this.sy(0)); ctx.stroke();
    }
    for (let g = 0; this.sy(g / 10) > 0; g++) {
      ctx.strokeStyle = g % 5 ? C.grid : C.grid5;
      ctx.beginPath(); ctx.moveTo(0, this.sy(g / 10)); ctx.lineTo(W, this.sy(g / 10)); ctx.stroke();
    }
    void x; void y; void w; void h;
    // The size frame.
    ctx.setLineDash([10, 8]); ctx.strokeStyle = C.frame; ctx.lineWidth = 2;
    ctx.strokeRect(this.sx(-HALF_W), this.sy(SIM.maxHeight), SIM.maxWidth * this.scale, SIM.maxHeight * this.scale);
    ctx.setLineDash([]);
    ctx.fillStyle = C.frame;
    ctx.font = '700 12px Archivo, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(`Size limit ${SIM.maxWidth} × ${SIM.maxHeight} m`, this.sx(-HALF_W) + 6, this.sy(SIM.maxHeight) - 8);
    // Ground.
    ctx.fillStyle = C.ground;
    ctx.fillRect(0, this.sy(0), W, H);

    const deg = this.degree();
    const flashing = this.flash && this.t < this.flash.until;
    const pulse = 0.5 + 0.5 * Math.sin(this.t * 10);
    const boneW = Math.max(5, SIM.boneThickness * this.scale);
    const d = this.drag;

    // Bones.
    ctx.lineCap = 'round';
    this.body.bones.forEach(([a, b], i) => {
      const bad = flashing && this.flash.bones.includes(i);
      ctx.strokeStyle = bad ? (pulse > 0.5 ? C.bad : C.bone) : C.bone;
      ctx.lineWidth = boneW;
      ctx.beginPath();
      ctx.moveTo(this.sx(this.body.nodes[a][0]), this.sy(this.body.nodes[a][1]));
      ctx.lineTo(this.sx(this.body.nodes[b][0]), this.sy(this.body.nodes[b][1]));
      ctx.stroke();
    });

    // The bone being pulled out.
    if (d && this.tool === 'build' && d.moved && (d.from >= 0 || !this.body.nodes.length)) {
      const start = d.from >= 0 ? this.body.nodes[d.from] : this.toWorld(d.px, d.py);
      const end = d.target >= 0 ? this.body.nodes[d.target] : this.toWorld(d.x, d.y);
      ctx.strokeStyle = 'rgba(255,127,80,.6)'; ctx.lineWidth = boneW;
      ctx.beginPath(); ctx.moveTo(this.sx(start[0]), this.sy(start[1])); ctx.lineTo(this.sx(end[0]), this.sy(end[1])); ctx.stroke();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.arc(this.sx(end[0]), this.sy(end[1]), d.target >= 0 ? 20 + pulse * 4 : 14, 0, Math.PI * 2); ctx.stroke();
    }

    // Joints: gears for motors, bolts for locked joints, round feet at free ends.
    const locks = new Set(this.body.locks);
    const r = Math.max(9, 0.05 * this.scale);
    this.body.nodes.forEach(([nx, ny], i) => {
      const X = this.sx(nx), Y = this.sy(ny);
      const bad = flashing && this.flash.nodes.includes(i);
      if (deg[i] >= 2) {
        if (locks.has(i)) drawBolt(ctx, X, Y, r * 0.95, C.bolt);
        else drawGear(ctx, X, Y, r, C.gear, Math.sin(this.t * 2 + i) * 0.6);
      } else if (deg[i] === 1) {
        ctx.fillStyle = C.foot;
        ctx.beginPath(); ctx.arc(X, Y, Math.max(10, SIM.footRadius * this.scale), 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.strokeStyle = C.bad; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(X, Y, r, 0, Math.PI * 2); ctx.stroke();
      }
      if (bad) { ctx.strokeStyle = C.bad; ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(X, Y, r + 8 + pulse * 5, 0, Math.PI * 2); ctx.stroke(); }
      if (d && d.from === i) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(X, Y, r + 9, 0, Math.PI * 2); ctx.stroke(); }
    });
  }
}

/** A gear: body, eight teeth and a hub. `angle` turns it. */
export function drawGear(ctx, x, y, r, color, angle) {
  // A round motor: a soft disc with a dark rim and one rotor line that turns
  // with the joint. Simple enough to read at any size.
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = 'rgba(11,31,24,.85)';
  ctx.beginPath(); ctx.arc(0, 0, r * 1.08, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.arc(0, 0, r * 0.86, 0, Math.PI * 2); ctx.fill();
  ctx.rotate(angle);
  ctx.strokeStyle = 'rgba(11,31,24,.8)'; ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(1.2, r * 0.22);
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -r * 0.62); ctx.stroke();
  ctx.fillStyle = 'rgba(11,31,24,.8)';
  ctx.beginPath(); ctx.arc(0, 0, r * 0.22, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

/** A hex bolt for a locked joint. */
export function drawBolt(ctx, x, y, r, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 6; i++) { const a = Math.PI / 6 + (i / 6) * Math.PI * 2; ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); }
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(11,31,24,.7)'; ctx.lineWidth = Math.max(1.5, r * 0.18);
  ctx.beginPath(); ctx.moveTo(x - r * 0.45, y); ctx.lineTo(x + r * 0.45, y); ctx.stroke();
}

/** Small silhouette of a body, for preset and record buttons. */
export function thumbnail(canvas, body, color = '#ff7f50') {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth || 64, h = canvas.clientHeight || 40;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  if (!body.nodes.length) return;
  const xs = body.nodes.map(n => n[0]), ys = body.nodes.map(n => n[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const s = Math.min((w - 12) / Math.max(0.2, maxX - minX), (h - 12) / Math.max(0.2, maxY - minY));
  const X = x => w / 2 + (x - (minX + maxX) / 2) * s, Y = y => h - 6 - (y - minY) * s;
  g.lineCap = 'round'; g.lineWidth = 3; g.strokeStyle = color;
  g.beginPath();
  for (const [a, b] of body.bones) { g.moveTo(X(body.nodes[a][0]), Y(body.nodes[a][1])); g.lineTo(X(body.nodes[b][0]), Y(body.nodes[b][1])); }
  g.stroke();
}
