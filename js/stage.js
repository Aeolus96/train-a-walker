// stage.js
// Draws the world while evolution runs: terrain, distance posts, the best
// flag, the creatures with their turning motors, and the "game feel" layer:
// a puff of dust when a foot lands, a shock ring, a little camera shake on
// hard landings, confetti and a banner when a record falls.

import { SIM, groundY } from './sim.js';
import { drawGear, drawBolt } from './editor.js';

const PALETTE = {
  sky: '#0e3b2c', hill: '#12452f', hill2: '#175339',
  Flat: { top: '#e9dcb8', fill: '#f1e8d2', deep: '#e2d5b1' },
  Hills: { top: '#c9d98f', fill: '#efe5c6', deep: '#ddd0a8' },
  Stairs: { top: '#d9d4c7', fill: '#ece8de', deep: '#cfc8b8' },
  Rubble: { top: '#b9a888', fill: '#d9ccb0', deep: '#bfae8d' },
};
const DUST = { Flat: '#e8dab4', Hills: '#d8d39a', Stairs: '#e4e0d4', Rubble: '#c8b68f' };
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

function mix(a, b, t) {
  const pa = [1, 3, 5].map(i => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map(i => parseInt(b.slice(i, i + 2), 16));
  return `rgb(${pa.map((v, i) => Math.round(v + (pb[i] - v) * t)).join(',')})`;
}

export class Stage {
  constructor(sound) {
    this.sound = sound;
    this.cam = { x: 0, y: 0, scale: 100, vx: 0, vy: 0, vs: 0, tx: 0, ts: 100, snap: true };
    this.parts = [];          // dust and confetti
    this.rings = [];          // shock rings where feet land
    this.shake = 0;
    this.banner = null;       // { text, sub, t, life, color }
    this.layout = null; this.terrain = null; this.which = null;
    this.recordShownFor = -1; // generation that already celebrated a live record
  }

  setLayout(layout, terrain, which, generation, visibleChange) {
    this.layout = layout; this.terrain = terrain; this.which = which;
    this.cam.snap = true;
    this.rings = [];
    if (which === 'evolve' && visibleChange && generation > 0) {
      this.showBanner(`Generation ${generation + 1}`, null, '#f1e8d2', 1.2);
      this.sound.whoosh();
    }
  }

  showBanner(text, sub, color, life = 1.8) { this.banner = { text, sub, color, t: 0, life }; }

  celebrate(x, y) {
    for (let i = 0; i < 90; i++) {
      const a = Math.random() * Math.PI - Math.PI;   // upward half
      const v = 2 + Math.random() * 4;
      this.parts.push({ kind: 'confetti', x, y, vx: Math.cos(a) * v * 0.6, vy: -Math.sin(a) * v, life: 2 + Math.random(), max: 3,
        size: 0.03 + Math.random() * 0.03, rot: Math.random() * 6, spin: (Math.random() - 0.5) * 14,
        color: ['#ffd166', '#ff7f50', '#f1e8d2', '#7fd1b9', '#ff5d8f'][i % 5] });
    }
  }

  /** Turn physics contact events into effects. */
  impacts(events, frame, speed, crowdOn, rect) {
    const dust = DUST[this.terrain?.name] || DUST.Flat;
    const fast = speed === 'max' || speed > 4;
    for (const [x, y, v, c, isFoot] of events) {
      const lead = c === (this.focus ?? frame.leader);
      if (!lead && (fast || !crowdOn || speed > 1)) continue;
      const k = Math.min(1, v / 3);
      const n = fast ? (lead && k > 0.4 ? 1 : 0) : lead ? (k < 0.3 ? 1 : 2 + Math.round(k * 3)) : (Math.random() < 0.4 ? 1 : 0);
      for (let i = 0; i < n; i++) {
        const a = Math.PI * (0.1 + Math.random() * 0.8);
        const sp = (0.3 + Math.random() * 1.2) * (0.5 + k);
        this.parts.push({ kind: 'dust', x: x + (Math.random() - 0.5) * 0.08, y: y + 0.01, vx: Math.cos(a) * sp * (Math.random() < 0.5 ? -1 : 1), vy: Math.sin(a) * sp * 0.8,
          life: 0.3 + Math.random() * 0.4, max: 0.7, size: (lead ? 0.016 : 0.012) + Math.random() * 0.018 * (0.5 + k), color: dust, alpha: lead ? 0.55 : 0.18 });
      }
      if (!lead || fast) continue;
      if (isFoot && k > 0.35) this.rings.push({ x, y, t: 0, life: 0.3, k });
      if (!reduceMotion && v > 2.2) this.shake = Math.min(7, this.shake + v * (isFoot ? 1.1 : 1.8));
      const sx = (x - this.cam.x) * this.cam.scale / Math.max(1, rect.w / 2);
      if (!fast) this.sound.footstep(isFoot ? k : Math.min(1, k * 1.4), sx);
    }
  }

  drawRulers(ctx, rect, sx, sy, s, left, right, cam) {
    const font = Math.round(Math.max(11, Math.min(14, rect.h * 0.03)));
    const band = font + 14, axis = Math.max(34, font * 3);
    ctx.save();
    ctx.font = `700 ${font}px Archivo, system-ui, sans-serif`;
    // Distance ruler along the top.
    ctx.fillStyle = 'rgba(8,26,19,.55)';
    ctx.fillRect(rect.x, rect.y, rect.w, band);
    const major = Math.max(1, niceStep(80 / s)), minor = major / (major >= 5 && major / 5 * s >= 8 ? 5 : 2);
    ctx.fillStyle = 'rgba(241,232,210,.45)';
    for (let m = Math.ceil(Math.max(left, 0) / minor) * minor; m <= right; m += minor) {
      const isMajor = Math.abs(m / major - Math.round(m / major)) < 1e-6;
      ctx.fillRect(Math.round(sx(m)) - 0.5, rect.y + band - (isMajor ? 8 : 4), 1, isMajor ? 8 : 4);
    }
    ctx.fillStyle = 'rgba(241,232,210,.9)'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (let m = Math.ceil(Math.max(left, 0) / major) * major; m <= right; m += major) {
      const X = sx(m);
      if (X < rect.x + axis + 16 || X > rect.x + rect.w - 16) continue;
      ctx.fillText(+m.toFixed(1) + ' m', X, rect.y + band / 2 - 2);
    }
    // Height axis on the left: metres above the start line's ground.
    const top = rect.y + band, bottom = rect.y + rect.h;
    ctx.fillStyle = 'rgba(8,26,19,.55)';
    ctx.fillRect(rect.x, top, axis, bottom - top);
    const hMajor = Math.max(0.5, niceStep(45 / s));
    const yHi = cam.y + (top - (rect.y + rect.h / 2)) / -s, yLo = cam.y - (bottom - (rect.y + rect.h / 2)) / s;
    ctx.textAlign = 'right';
    for (let h = Math.ceil(yLo / hMajor) * hMajor; h <= yHi; h += hMajor) {
      const Y = sy(h);
      if (Y < top + font * 1.9 || Y > bottom - 6) continue;
      ctx.fillStyle = 'rgba(241,232,210,.45)'; ctx.fillRect(rect.x + axis - 6, Math.round(Y) - 0.5, 6, 1);
      ctx.fillStyle = 'rgba(241,232,210,.9)'; ctx.fillText(+h.toFixed(1) + (Math.abs(h) < 1e-9 ? '' : ''), rect.x + axis - 9, Y);
    }
    ctx.fillStyle = 'rgba(241,232,210,.6)'; ctx.textAlign = 'center';
    ctx.fillText('m', rect.x + axis / 2, top + font * 0.9);
    ctx.restore();
  }

  draw(ctx, rect, W, H, frame, info, dt) {
    const { cam } = this;
    const L = this.layout, T = this.terrain;
    ctx.fillStyle = PALETTE.sky;
    ctx.fillRect(0, 0, W, H);
    if (!L || !T || !frame || frame.poses.length < 3) return;
    const P = frame.poses;

    // --- camera ---------------------------------------------------------
    // Each creature's box (from its bone ends) and centre.
    const boxes = L.map(c => {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, sum = 0, wsum = 0;
      for (let i = 0; i < c.halves.length; i++) {
        const o = (c.first + i) * 3, x = P[o], y = P[o + 1], a = P[o + 2], h = c.halves[i];
        const dx = Math.cos(a) * h, dy = Math.sin(a) * h;
        x0 = Math.min(x0, x - Math.abs(dx)); x1 = Math.max(x1, x + Math.abs(dx));
        y0 = Math.min(y0, y - Math.abs(dy)); y1 = Math.max(y1, y + Math.abs(dy));
        sum += x * h; wsum += h;      // bone mass goes with length
      }
      const r = SIM.footRadius;
      return { x0: x0 - r, x1: x1 + r, y0: y0 - r, y1: y1 + r, cx: sum / wsum };
    });
    // The creature the camera follows (and draws as the leader). It only
    // changes when another one has been clearly ahead for a moment, so the
    // view doesn't hop back and forth between two close creatures.
    if (cam.snap || !(this.focus < L.length)) { this.focus = Math.min(frame.leader, L.length - 1); this.switchT = 0; }
    const lead = Math.min(frame.leader, L.length - 1);
    if (lead !== this.focus && boxes[lead].cx - boxes[this.focus].cx > 0.75) {
      this.switchT += dt;
      if (this.switchT > 0.5) { this.focus = lead; this.switchT = 0; }
    } else this.switchT = 0;
    const F = boxes[this.focus];
    this.lastBox = F;

    const body = info.body;
    const xs = body.nodes.map(n => n[0]), ys = body.nodes.map(n => n[1]);
    const cw = Math.max(0.6, Math.max(...xs) - Math.min(...xs)), ch = Math.max(0.5, Math.max(...ys) - Math.min(...ys));
    const followScale = Math.max(rect.w / 16, Math.min(rect.h * 0.26 / ch, rect.w * 0.2 / cw));
    const overview = info.camera === 'overview' && info.mode !== 'watch';
    const cdt = Math.min(0.1, info.camDt);
    const H2 = rect.h / 2, W2 = rect.w / 2;
    let tx, ty, ts;
    if (overview) {
      // Fit the crowd's width and height: from the start line (or a window
      // behind the front) to the furthest creature or the flag. Creatures that
      // fell behind the start are ignored, and the window grows at once but
      // shrinks slowly, so the zoom doesn't pump.
      const front = Math.max(4, ...boxes.map(b => b.x1), info.flagX ? info.flagX + 2.5 : 0) + 2.5;
      const back = Math.max(-1.5, front - rect.w / 22);       // never fewer than 22 px per metre
      let y0 = Infinity, y1 = -Infinity;
      for (const b of boxes) if (b.cx >= back && b.cx <= front) { y0 = Math.min(y0, b.y0); y1 = Math.max(y1, b.y1); }
      for (let x = back; x <= front; x += 0.5) { const g = groundY(T.pts, x); y0 = Math.min(y0, g); y1 = Math.max(y1, g); }
      const want = { x0: back, x1: front + 0.12 * (front - back), y0: y0 - 0.4, y1: y1 + 0.6 };
      // Each edge of the framed window glides on its own spring: quickly when
      // it has to grow (so nobody leaves the picture), slowly when it can
      // shrink. The camera then shows exactly this window, with no second
      // layer of smoothing to fight it.
      const o = this.ov || (this.ov = { ...want, v: { x0: 0, x1: 0, y0: 0, y1: 0 } });
      if (cam.snap) { Object.assign(o, want); o.v = { x0: 0, x1: 0, y0: 0, y1: 0 }; }
      else if (!this.wasOverview) {
        // Switching from follow: start the window from what's on screen now,
        // so the view eases out instead of jumping.
        const sw = (rect.w - 20) / cam.scale, sh = (rect.h - 50) / cam.scale, yc = cam.y - 15 / cam.scale;
        Object.assign(o, { x0: cam.x - sw / 2, x1: cam.x + sw / 2, y0: yc - sh / 2, y1: yc + sh / 2, v: { x0: 0, x1: 0, y0: 0, y1: 0 } });
      }
      const edge = (k, grow) => {
        const wv = grow ? 3.2 : 0.8;
        const f = 1 + 2 * cdt * wv, hoo = cdt * wv * wv, det = 1 / (f + cdt * hoo);
        const pos = o[k], vel = o.v[k];
        o[k] = (f * pos + cdt * vel + cdt * hoo * want[k]) * det;
        o.v[k] = (vel + hoo * (want[k] - pos)) * det;
      };
      edge('x1', want.x1 > o.x1); edge('x0', want.x0 < o.x0); edge('y1', want.y1 > o.y1); edge('y0', want.y0 < o.y0);
      if (o.x1 - o.x0 > rect.w / 22) o.x0 = o.x1 - rect.w / 22;
      ts = Math.min(followScale, (rect.w - 20) / (o.x1 - o.x0), (rect.h - 50) / (o.y1 - o.y0));
      // Vertically, sit the scene near the bottom when there is spare height
      // (instead of floating it mid-screen over empty ground).
      const vis = (rect.h - 50) / ts, span = o.y1 - o.y0;
      const margin = Math.min(0.12 * vis, Math.max(0, (vis - span) / 2));
      tx = (o.x0 + o.x1) / 2; ty = o.y0 - margin + vis / 2 + 15 / ts;   // the 15 px clears the ruler band
    } else {
      this.ov = null;
      // Follow: keep the creature 45% across. Vertically, keep the ground
      // under it (or the creature's lowest point, if it's down in a pit)
      // about 70% down the view, but rise with it when it jumps.
      ts = followScale;
      tx = F.cx + 0.05 * rect.w / ts;
      const floor = Math.min(groundY(T.pts, F.cx), F.y0 + 0.02);
      ty = floor + 0.2 * rect.h / ts;
      const topRoom = (H2 - 40) / ts;                        // keep the top 40 px clear for the ruler
      if (F.y1 > ty + topRoom) ty = F.y1 - topRoom;
    }
    if (cam.snap) { cam.x = cam.tx = tx; cam.y = cam.ty = ty; cam.scale = cam.ts = ts; cam.vx = cam.vy = cam.vs = 0; cam.snap = false; }
    if (!overview && this.wasOverview) { cam.tx = cam.x; cam.ty = cam.y; cam.vx = cam.vy = cam.vs = 0; }
    this.wasOverview = overview;
    // Smooth the targets first (a gait bobs the body every step), then move
    // the camera on critically damped springs, so it glides without overshoot.
    cam.tx += (tx - cam.tx) * (1 - Math.exp(-cdt * (overview ? 6 : 5)));
    cam.ty += (ty - cam.ty) * (1 - Math.exp(-cdt * (overview ? 4 : 3)));
    cam.ts = ts;
    const spring = (pos, vel, target, w) => {
      const f = 1 + 2 * cdt * w, hoo = cdt * w * w, hhoo = cdt * hoo;
      const det = 1 / (f + hhoo);
      return [(f * pos + cdt * vel + hhoo * target) * det, (vel + hoo * (target - pos)) * det];
    };
    const w = info.speed === 'max' ? 6 : overview ? 4.5 : 4;
    if (overview) { cam.x = tx; cam.y = ty; cam.scale = ts; cam.tx = tx; cam.ty = ty; }
    else {
      [cam.x, cam.vx] = spring(cam.x, cam.vx, cam.tx, w);
      [cam.y, cam.vy] = spring(cam.y, cam.vy, cam.ty, w * 0.8);
      [cam.scale, cam.vs] = spring(cam.scale, cam.vs, cam.ts, 2);
    }
    // Follow: the creature can never leave the view.
    if (!overview) {
      const mx = (W2 - 30) / cam.scale, myTop = (H2 - 40) / cam.scale, myBot = (H2 - 12) / cam.scale;
      if (F.x1 > cam.x + mx) cam.x = F.x1 - mx;
      if (F.x0 < cam.x - mx) cam.x = F.x0 + mx;
      if (F.y1 > cam.y + myTop) cam.y = F.y1 - myTop;
      if (F.y0 < cam.y - myBot) cam.y = F.y0 + myBot;
    }

    this.shake *= Math.exp(-dt * 12);
    const shx = this.shake > 0.2 ? (Math.random() - 0.5) * this.shake : 0;
    const shy = this.shake > 0.2 ? (Math.random() - 0.5) * this.shake : 0;
    const cxs = rect.x + W2, cys = rect.y + H2;
    const sx = x => cxs + (x - cam.x) * cam.scale + shx;
    const sy = y => cys - (y - cam.y) * cam.scale + shy;
    const s = cam.scale;
    // The world is drawn below the top controls only; the fixed ruler sits
    // along its top edge.
    ctx.save();
    ctx.beginPath(); ctx.rect(0, rect.y, W, H - rect.y); ctx.clip();

    // --- background hills, drifting slower than the ground
    for (const [col, par, amp, base] of [[PALETTE.hill, 0.15, 0.09, 0.56], [PALETTE.hill2, 0.4, 0.06, 0.64]]) {
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.moveTo(0, H);
      for (let x = 0; x <= W + 16; x += 16) {
        const wx = x / s + cam.x * par;
        ctx.lineTo(x, rect.y + rect.h * base - rect.h * amp * (Math.sin(wx * 0.8) * 0.6 + Math.sin(wx * 0.31 + 1) * 0.8));
      }
      ctx.lineTo(W, H); ctx.fill();
    }

    // --- terrain
    const left = cam.x - (cxs + 60) / s, right = cam.x + (W - cxs + 60) / s;
    const pal = PALETTE[T.name] || PALETTE.Flat;
    // Points on screen, plus one on each side so long flat segments still draw.
    let i0 = 0, i1 = T.pts.length - 1;
    while (i0 < i1 && T.pts[i0 + 1][0] < left) i0++;
    while (i1 > i0 && T.pts[i1 - 1][0] > right) i1--;
    const vis = T.pts.slice(i0, i1 + 1);
    if (vis.length > 1) {
      ctx.beginPath();
      ctx.moveTo(sx(vis[0][0]), H + 20);
      for (const [x, y] of vis) ctx.lineTo(sx(x), sy(y));
      ctx.lineTo(sx(vis[vis.length - 1][0]), H + 20);
      ctx.closePath();
      ctx.fillStyle = pal.fill; ctx.fill();
      // A darker soil band just under the surface, clipped to the ground.
      ctx.save(); ctx.clip();
      ctx.strokeStyle = pal.deep; ctx.lineWidth = Math.max(8, s * 0.24); ctx.lineJoin = 'miter'; ctx.miterLimit = 3;
      ctx.beginPath();
      vis.forEach(([x, y], i) => (i ? ctx.lineTo(sx(x), sy(y)) : ctx.moveTo(sx(x), sy(y))));
      ctx.stroke();
      ctx.restore();
      // Surface line.
      ctx.strokeStyle = pal.top; ctx.lineWidth = Math.max(3, s * 0.035); ctx.lineJoin = T.name === 'Stairs' ? 'miter' : 'round';
      ctx.beginPath();
      vis.forEach(([x, y], i) => (i ? ctx.lineTo(sx(x), sy(y)) : ctx.moveTo(sx(x), sy(y))));
      ctx.stroke();
      if (T.name === 'Stairs') {
        ctx.strokeStyle = 'rgba(11,31,24,.18)'; ctx.lineWidth = 2;
        for (let i = 1; i < vis.length; i++) {
          if (Math.abs(vis[i][0] - vis[i - 1][0]) < 1e-4) {
            const top = Math.max(vis[i][1], vis[i - 1][1]);
            ctx.beginPath(); ctx.moveTo(sx(vis[i][0]), sy(top)); ctx.lineTo(sx(vis[i][0]), sy(top) + s * 0.12); ctx.stroke();
          }
        }
      }
    }
    // Overhead slabs (rubble): stone blocks hanging in the air.
    for (const [x0, x1, y0, y1] of T.blocks || []) {
      if (x1 < left - 1 || x0 > right + 1) continue;
      const X0 = sx(x0), X1 = sx(x1), Yt = sy(y1), Yb = sy(y0);
      ctx.fillStyle = '#7d735f'; ctx.fillRect(X0, Yt, X1 - X0, Yb - Yt);
      ctx.fillStyle = '#a89c82'; ctx.fillRect(X0, Yt, X1 - X0, Math.max(2, s * 0.03));
      ctx.fillStyle = 'rgba(11,31,24,.35)'; ctx.fillRect(X0, Yb - Math.max(2, s * 0.025), X1 - X0, Math.max(2, s * 0.025));
      ctx.strokeStyle = 'rgba(11,31,24,.25)'; ctx.lineWidth = 1;
      for (let bx = x0 + 0.6; bx < x1 - 0.2; bx += 0.6) { ctx.beginPath(); ctx.moveTo(sx(bx), Yt + 3); ctx.lineTo(sx(bx), Yb - 3); ctx.stroke(); }
    }
    // Rocks (rubble).
    for (const rock of T.rocks) {
      if (rock[0][0] > right + 1 || rock[0][0] < left - 1) continue;
      ctx.fillStyle = '#8f8470';
      ctx.beginPath(); rock.forEach(([x, y], i) => (i ? ctx.lineTo(sx(x), sy(y)) : ctx.moveTo(sx(x), sy(y)))); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = '#b7ab92'; ctx.lineWidth = Math.max(1.5, s * 0.015);
      ctx.beginPath();
      // Highlight only the upward-facing edges.
      for (let i = 0; i < rock.length; i++) {
        const a = rock[i], b = rock[(i + 1) % rock.length];
        if (b[0] < a[0]) { ctx.moveTo(sx(a[0]), sy(a[1])); ctx.lineTo(sx(b[0]), sy(b[1])); }
      }
      ctx.stroke();
    }

    // --- ground pegs: a small one every metre, a taller one every 5 m.
    // (The numbers live on the fixed ruler along the top of the view.)
    const font = Math.round(Math.max(13, Math.min(22, s * 0.14)));
    if (s > 9) for (let m = Math.max(0, Math.ceil(left)); m <= right; m++) {
      const gy = sy(groundY(T.pts, m)), big = m % 5 === 0;
      ctx.fillStyle = big ? 'rgba(11,31,24,.55)' : 'rgba(11,31,24,.28)';
      ctx.fillRect(sx(m) - (big ? 2 : 1), gy - 1, big ? 4 : 2, big ? Math.max(8, s * 0.09) : Math.max(4, s * 0.04));
    }

    // --- best flag (moves with a live record)
    if (info.flagX > 0.3 && info.mode === 'evolve') {
      const live = info.live;
      const x = info.flagX, gy = sy(groundY(T.pts, x));
      const pole = s * 1.1;
      ctx.strokeStyle = live ? '#ffd166' : '#f1e8d2'; ctx.lineWidth = Math.max(3, s * 0.025);
      ctx.beginPath(); ctx.moveTo(sx(x), gy); ctx.lineTo(sx(x), gy - pole); ctx.stroke();
      const label = (live ? 'New best ' : 'Best ') + x.toFixed(1) + ' m';
      ctx.font = `800 ${font}px Archivo, system-ui, sans-serif`;
      const tw = ctx.measureText(label).width + font;
      const wave = Math.sin(info.time * 4) * font * 0.15;
      ctx.fillStyle = live ? '#ffd166' : '#ff7f50';
      ctx.beginPath();
      ctx.moveTo(sx(x), gy - pole);
      ctx.lineTo(sx(x) + tw, gy - pole + wave);
      ctx.lineTo(sx(x) + tw - font * 0.5, gy - pole + font * 0.8 + wave);
      ctx.lineTo(sx(x) + tw, gy - pole + font * 1.6 + wave);
      ctx.lineTo(sx(x), gy - pole + font * 1.6);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#0b1f18'; ctx.textAlign = 'left';
      ctx.fillText(label, sx(x) + font * 0.4, gy - pole + font * 1.12 + wave * 0.5);
    }

    // --- the creatures: crowd faint and simple, leader in full detail
    const motorAt = (ci, mi) => [frame.motors[(L[ci].mfirst + mi) * 2], frame.motors[(L[ci].mfirst + mi) * 2 + 1]];
    const drawCreature = (ci, lead) => {
      const c = L[ci];
      // Work out each joint's position from the bone ends that meet there,
      // then draw every bone joint to joint. Even if the physics lets a joint
      // stretch for a moment, the drawing never shows a gap.
      const nodes = new Float64Array(c.nodeCount * 2), cnt = new Uint8Array(c.nodeCount);
      c.bones.forEach(([na, nb], i) => {
        const o = (c.first + i) * 3, x = P[o], y = P[o + 1], a = P[o + 2], h = c.halves[i];
        const dx = Math.cos(a) * h, dy = Math.sin(a) * h;
        nodes[na * 2] += x - dx; nodes[na * 2 + 1] += y - dy; cnt[na]++;
        nodes[nb * 2] += x + dx; nodes[nb * 2 + 1] += y + dy; cnt[nb]++;
      });
      for (let n = 0; n < c.nodeCount; n++) if (cnt[n]) { nodes[n * 2] /= cnt[n]; nodes[n * 2 + 1] /= cnt[n]; }
      const NX = n => sx(nodes[n * 2]), NY = n => sy(nodes[n * 2 + 1]);
      // Sizes follow the zoom exactly, so proportions stay the same in overview.
      const boneW = Math.max(1, SIM.boneThickness * s * 1.1);
      ctx.lineCap = 'round';
      const path = () => { ctx.beginPath(); for (const [na, nb] of c.bones) { ctx.moveTo(NX(na), NY(na)); ctx.lineTo(NX(nb), NY(nb)); } };
      if (lead) { ctx.strokeStyle = '#0b1f18'; ctx.lineWidth = boneW + Math.max(1.5, s * 0.025); path(); ctx.stroke(); }
      ctx.strokeStyle = lead ? '#ff7f50' : 'rgba(255,154,117,.28)'; ctx.lineWidth = boneW;
      path(); ctx.stroke();
      const fr = Math.max(1.5, SIM.footRadius * s);
      ctx.fillStyle = lead ? '#0b1f18' : 'rgba(11,31,24,.3)';
      for (const n of c.footNodes) { ctx.beginPath(); ctx.arc(NX(n), NY(n), fr, 0, Math.PI * 2); ctx.fill(); }
      if (!lead) return 0;
      // Locked joints as bolts, motors as round rotors that turn with the
      // joint angle and warm up the harder they drive.
      const jr = Math.max(2.5, 0.042 * s);
      for (const n of c.lockNodes) drawBolt(ctx, NX(n), NY(n), jr * 0.9, '#c9d6cf');
      let effort = 0;
      c.motorNodes.forEach((n, mi) => {
        const a = P[(c.first + c.motors[mi][0]) * 3 + 2];
        const [ang, spd] = motorAt(ci, mi);
        const e = Math.min(1, Math.abs(spd) / 8);
        effort += e;
        drawGear(ctx, NX(n), NY(n), jr, mix('#ffe7a3', '#ff8a5c', e), -(a + ang));
      });
      return c.motorNodes.length ? effort / c.motorNodes.length : 0;
    };
    if (info.crowd) for (let i = 0; i < L.length; i++) if (i !== this.focus) drawCreature(i, false);
    const effort = drawCreature(this.focus, true);
    this.sound.motor(info.paused ? 0 : effort);

    // Centre marker: distance is measured at the creature's centre of mass.
    {
      const cxw = this.focus === frame.leader && Number.isFinite(frame.comX) ? frame.comX : F.cx;
      const gx = sx(cxw), gy = sy(groundY(T.pts, cxw)) + 4;
      ctx.fillStyle = '#ff7f50';
      ctx.beginPath(); ctx.moveTo(gx, gy); ctx.lineTo(gx - 8, gy + 12); ctx.lineTo(gx + 8, gy + 12); ctx.closePath(); ctx.fill();
    }

    // --- rings, dust and confetti
    this.rings = this.rings.filter(r => (r.t += dt) < r.life);
    for (const r of this.rings) {
      const q = r.t / r.life;
      ctx.strokeStyle = `rgba(241,232,210,${(1 - q) * 0.8})`; ctx.lineWidth = 2 + r.k * 2;
      ctx.beginPath(); ctx.ellipse(sx(r.x), sy(r.y), (0.05 + q * (0.18 + r.k * 0.15)) * s, (0.015 + q * 0.04) * s, 0, 0, Math.PI * 2); ctx.stroke();
    }
    this.parts = this.parts.filter(p => (p.life -= dt) > 0);
    for (const p of this.parts) {
      if (p.kind === 'dust') { p.vy -= 2.5 * dt; p.vx *= Math.exp(-dt * 3); p.vy *= Math.exp(-dt * 2); p.size += dt * 0.03; }
      else { p.vy -= 6 * dt; p.vx *= Math.exp(-dt * 1.5); p.rot += p.spin * dt; }
      p.x += p.vx * dt; p.y += p.vy * dt;
      const fade = Math.min(1, p.life / (p.max * 0.5));
      if (p.kind === 'dust') {
        ctx.fillStyle = p.color; ctx.globalAlpha = fade * (p.alpha || 0.8);
        ctx.beginPath(); ctx.arc(sx(p.x), sy(p.y), p.size * s, 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.save(); ctx.globalAlpha = fade; ctx.translate(sx(p.x), sy(p.y)); ctx.rotate(p.rot);
        ctx.fillStyle = p.color; ctx.fillRect(-p.size * s / 2, -p.size * s / 4, p.size * s, p.size * s / 2); ctx.restore();
      }
      ctx.globalAlpha = 1;
    }

    // --- fixed rulers: distance along the top of the view, height on the left.
    ctx.restore();
    this.drawRulers(ctx, rect, sx, sy, s, left, right, cam);

    // --- banner (new generation, new record)
    if (this.banner) {
      const b = this.banner;
      b.t += dt;
      if (b.t > b.life) this.banner = null;
      else {
        const inn = Math.min(1, b.t / 0.18), out = Math.min(1, (b.life - b.t) / 0.3);
        const a = Math.min(inn, out), pop = 0.85 + 0.15 * (reduceMotion ? 1 : Math.min(1, b.t / 0.18));
        ctx.save();
        ctx.globalAlpha = a;
        ctx.translate(rect.x + rect.w / 2, rect.y + rect.h * 0.22);
        ctx.scale(pop, pop);
        const f = Math.round(Math.max(22, Math.min(46, rect.h * 0.07)));
        ctx.font = `900 ${f}px Archivo, system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.lineWidth = 6; ctx.strokeStyle = 'rgba(11,31,24,.8)'; ctx.strokeText(b.text, 0, 0);
        ctx.fillStyle = b.color; ctx.fillText(b.text, 0, 0);
        if (b.sub) {
          ctx.font = `700 ${Math.round(f * 0.45)}px Archivo, system-ui, sans-serif`;
          ctx.fillStyle = '#f1e8d2'; ctx.fillText(b.sub, 0, f * 0.75);
        }
        ctx.restore();
      }
    }
    return { sx, sy };
  }
}

/** Nice tick spacing: the smallest of 1, 2, 5 × 10^n that is at least `min` metres. */
function niceStep(min) {
  const p = Math.pow(10, Math.floor(Math.log10(min)));
  for (const m of [1, 2, 5, 10]) if (m * p >= min) return m * p;
  return 10 * p;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
