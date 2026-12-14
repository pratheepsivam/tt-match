/* TT Match phone app - finding the ball, the serves and the points.
 * A line-for-line port of the laptop app's rally_core.py (same rules, same numbers), so the phone
 * cuts the same clips. Runs in the page and in the analysis worker (no DOM used here).
 *
 * Coordinates: the camera frame is cropped to the area around the table (plus where the servers toss
 * the ball, above it) and scaled so the table is about NORM_TABLE_W pixels wide - the detector's
 * constants are in those pixels. Time: frame index f at 30 frames a second (t = f / 30).
 */
(function (root) {
  "use strict";
  const V = {};

  // ------------------------------------------------------------------ constants (rally_core.py)
  V.NORM_TABLE_W = 617.0;
  const DIFF_THR = 22;
  const AREA_MIN = 12, AREA_MAX = 260, DIM_MAX = 32;
  const V_MIN = 3, V_MAX = 80;
  const MIN_PTS = 4, MIN_DISP = 60;
  const MIN_LEN = 4, DT_MAX = 1.6, CLUSTER_GAP = 2.0;
  V.FPS = 30;

  const PLAY_SPEED = 9.0;      // slower 'flights' are people moving, not the ball in play
  const SERVE_QUIET = 1.3;     // seconds without play before a serve
  const SERVE_REPLY = 1.6;     // the receiver hits the serve back within this
  const TOSS_BEFORE = 1.8;     // a toss this long (or less) before the serve
  const TOSS_RISE = 0.05;      // the ball goes up at least this much (x the table box width): ~15 cm
  const LEAD_IN_GAP = 1.0;     // a no-reply "serve" this soon before a serve was only the ball sent back
  const TOSS_QUIET = 0.7;      // no ball hit over the table this long before a toss
  const READY_TO_HIT = 1.3;    // ball resting in the server's palm -> the serve's hit
  const READY_TO_TOP = 0.7;    // ... -> the top of the toss
  const READY_NO_TOSS = 2.0;   // no toss seen: start earlier
  const END_RUN_ON = 0.6;      // a flight this soon after the last shot is that shot flying on / bouncing
  const END_KEEP = 0.3;        // a clip always runs at least this long past the point's last shot
  const SLOW_SPEED = 15.0, FLAT_RISE = 0.02;   // slow and level: someone walking
  V.READY_TO_HIT = READY_TO_HIT;

  V.defaultSettings = () => ({ sensitivity: "more", pad_before: 0.5, pad_after: 1.0, merge_gap: 1.0,
                               ball_color: "white" });

  // ------------------------------------------------------------------ small helpers
  const hypot = Math.hypot;
  function median(a) {
    if (!a.length) return 0;
    const s = Array.from(a).sort((x, y) => x - y), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function ptp(a) { let lo = Infinity, hi = -Infinity; for (const v of a) { if (v < lo) lo = v; if (v > hi) hi = v; } return hi - lo; }
  const round3 = (x) => Math.round(x * 1000) / 1000;
  const round2 = (x) => Math.round(x * 100) / 100;
  V.median = median;

  // ------------------------------------------------------------------ where to look (ball_box, _crop_geom, tall_region)
  /** table = [x0, y0, x1, y1] box of the table top seen; corners = its 4 corners (video px). */
  V.ballBox = function (table, W, H, corners) {
    const [tx0, ty0, tx1, ty1] = table;
    const tw = tx1 - tx0;
    let extL = 0.10 * tw, extR = 0.10 * tw;
    if (corners && corners.length === 4) {
      const edges = [0, 1, 2, 3].map((i) => [corners[i], corners[(i + 1) % 4]]);
      let nearI = 0, best = -Infinity;
      for (let i = 0; i < 4; i++) { const s = edges[i][0][1] + edges[i][1][1]; if (s > best) { best = s; nearI = i; } }
      const nm = [(edges[nearI][0][0] + edges[nearI][1][0]) / 2, (edges[nearI][0][1] + edges[nearI][1][1]) / 2];
      const fe = edges[(nearI + 2) % 4];
      const fm = [(fe[0][0] + fe[1][0]) / 2, (fe[0][1] + fe[1][1]) / 2];
      const dx = (fm[0] - nm[0]) / Math.max(tw, 1);
      if (Math.abs(dx) < 0.1) { extL = extR = 0.05 * tw; }
      else {
        const far = 0.39 * Math.abs(dx) * tw;
        if (dx > 0) { extR = far; extL = -0.055 * tw; } else { extR = -0.055 * tw; extL = far; }
      }
    }
    let bx0 = tx0 - extL, bx1 = tx1 + extR;
    let by0 = ty0 - 0.193 * tw, by1 = ty1 + 0.0065 * tw;
    bx0 = Math.max(0, Math.trunc(bx0)); by0 = Math.max(0, Math.trunc(by0));
    bx1 = Math.min(W, Math.trunc(bx1)); by1 = Math.min(H, Math.trunc(by1));
    return [bx0, by0, bx1, by1];
  };

  V.cropGeom = function (W0, H0, table, corners) {
    const [bx0, by0, bx1, by1] = V.ballBox(table, W0, H0, corners);
    const tw = table[2] - table[0];
    const S = Math.max(tw / V.NORM_TABLE_W, 0.25);
    const cw = Math.floor((bx1 - bx0) / 2) * 2, ch = Math.floor((by1 - by0) / 2) * 2;
    const W = Math.max(Math.floor(Math.trunc(cw / S) / 2) * 2, 16), H = Math.max(Math.floor(Math.trunc(ch / S) / 2) * 2, 16);
    return { bx0, by0, cw, ch, W, H, S };
  };

  V.tallRegion = function (W0, H0, table, corners, outline) {
    const [bx0, by0, bx1, by1] = V.ballBox(table, W0, H0, corners);
    const tw = table[2] - table[0];
    const xs = outline ? outline.map((p) => p[0]) : [bx0, bx1];
    const x0 = Math.trunc(Math.max(0, Math.min(bx0, Math.min(...xs) - 0.15 * tw)));
    const x1 = Math.trunc(Math.min(W0, Math.max(bx1, Math.max(...xs) + 0.15 * tw)));
    const y0 = Math.trunc(Math.max(0, by0 - 0.40 * tw));
    return [x0, y0, x1, by1];
  };

  /** Everything the frame grabber and the finder need: the region to read from each camera frame
   * (video px) and the size it is scaled to, plus the ball region inside it. */
  V.geometry = function (W0, H0, det) {
    const g = V.cropGeom(W0, H0, det.box, det.corners);
    let rx0 = g.bx0, ry0 = g.by0, rcw = g.cw, rch = g.ch, RW = g.W, RH = g.H;
    if (det.outline) {
      const t = V.tallRegion(W0, H0, det.box, det.corners, det.outline);
      rx0 = t[0]; ry0 = t[1];
      rcw = Math.floor((t[2] - rx0) / 2) * 2; rch = Math.floor((t[3] - ry0) / 2) * 2;
      RW = Math.max(Math.floor(Math.trunc(rcw / g.S) / 2) * 2, 16);
      RH = Math.max(Math.floor(Math.trunc(rch / g.S) / 2) * 2, 16);
    }
    return { W0, H0, box: det.box, corners: det.corners, outline: det.outline, net: det.net, ball: g,
             region: { x: rx0, y: ry0, w: rcw, h: rch, W: RW, H: RH }, tall: !!det.outline };
  };

  // ------------------------------------------------------------------ the ball in each frame (BallFinder)
  function colourOk(r, g, b, sat, colour) {
    if (colour === "orange") return r >= 140 && r - b >= 60 && 0.3 * r <= g && g <= 0.85 * r;
    return Math.min(b, g, r) >= 130 && sat <= 60;
  }

  /** Finds ball-like moving blobs, one frame at a time: a bright thing present in the middle of 3
   * frames only = a fast-moving ball. Frames are RGBA, already cropped and scaled (geometry.region). */
  class BallFinder {
    constructor(W, H, colour) {
      this.W = W; this.H = H; this.colour = colour || "white";
      this.g2 = null; this.g1 = null; this.c1 = null; this.f1 = -1;
      this.labels = new Int32Array(W * H);
      this.parent = new Int32Array(W * H + 1);
      this.bw = new Uint8Array(W * H);
    }
    gray(rgba) {
      const n = this.W * this.H, g = new Uint8Array(n);
      for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = (rgba[j] * 4899 + rgba[j + 1] * 9617 + rgba[j + 2] * 1868 + 8192) >> 14;
      return g;
    }
    /** rgba: Uint8ClampedArray W*H*4; f: frame index. Returns the blobs found in the PREVIOUS frame
     * (the middle one of the three): [[f, x, y], ...] in region pixels. */
    feed(rgba, f) {
      const g = this.gray(rgba), out = [];
      const { g2, g1, c1 } = this;
      if (g2 !== null) this._find(g2, g1, g, c1, this.f1, out);
      this.g2 = g1; this.g1 = g; this.c1 = rgba; this.f1 = f;
      return out;
    }
    _find(g2, g1, g, c1, fmid, out) {
      const W = this.W, H = this.H, n = W * H, bw = this.bw;
      let any = false;
      for (let i = 0; i < n; i++) {
        const a = g1[i] - g2[i], b = g1[i] - g[i];
        const m = Math.min(a < 0 ? 0 : a, b < 0 ? 0 : b);
        const on = m > DIFF_THR ? 1 : 0;
        bw[i] = on; if (on) any = true;
      }
      if (!any) return;
      // connected components, 8-connectivity (two passes with union-find), with stats
      const lab = this.labels, par = this.parent;
      let next = 1;
      par[0] = 0;
      const find = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
      const unite = (a, b) => { a = find(a); b = find(b); if (a !== b) { if (a < b) par[b] = a; else par[a] = b; } };
      for (let y = 0; y < H; y++) {
        const row = y * W;
        for (let x = 0; x < W; x++) {
          const i = row + x;
          if (!bw[i]) { lab[i] = 0; continue; }
          let l = 0;
          if (x > 0 && bw[i - 1]) l = lab[i - 1];
          if (y > 0) {
            const up = i - W;
            if (x > 0 && bw[up - 1]) { const k = lab[up - 1]; if (l) unite(l, k); else l = k; }
            if (bw[up]) { const k = lab[up]; if (l) unite(l, k); else l = k; }
            if (x < W - 1 && bw[up + 1]) { const k = lab[up + 1]; if (l) unite(l, k); else l = k; }
          }
          if (!l) { l = next++; par[l] = l; }
          lab[i] = l;
        }
      }
      const comps = new Map();
      for (let y = 0; y < H; y++) {
        const row = y * W;
        for (let x = 0; x < W; x++) {
          const i = row + x;
          if (!bw[i]) continue;
          const r = find(lab[i]);
          lab[i] = r;
          let c = comps.get(r);
          if (!c) { c = { n: 0, sx: 0, sy: 0, x0: x, y0: y, x1: x, y1: y, cr: 0, cg: 0, cb: 0, sat: 0 }; comps.set(r, c); }
          c.n++; c.sx += x; c.sy += y;
          if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
          const j = i * 4, R = c1[j], G = c1[j + 1], B = c1[j + 2];
          c.cr += R; c.cg += G; c.cb += B; c.sat += Math.max(R, G, B) - Math.min(R, G, B);
        }
      }
      for (const c of comps.values()) {
        const ar = c.n, bwid = c.x1 - c.x0 + 1, bhei = c.y1 - c.y0 + 1;
        const mx = Math.max(bwid, bhei), mn = Math.min(bwid, bhei);
        if (ar < AREA_MIN || ar > AREA_MAX || mx > DIM_MAX || mx > 2.6 * mn + 2 || ar < 0.35 * bwid * bhei) continue;
        if (colourOk(c.cr / ar, c.cg / ar, c.cb / ar, c.sat / ar, this.colour)) out.push([fmid, c.sx / ar, c.sy / ar]);
      }
    }
  }
  V.BallFinder = BallFinder;

  /** Blobs found in the region -> (main = in ball-region coordinates, inside it; tall = video px). */
  V.splitBlobs = function (geo, blobs) {
    const r = geo.region, b = geo.ball, main = [], tall = [];
    for (const [f, x, y] of blobs) {
      const X = r.x + x * (r.w / r.W), Y = r.y + y * (r.h / r.H);
      tall.push([f, X, Y]);
      const xm = (X - b.bx0) * (b.W / b.cw), ym = (Y - b.by0) * (b.H / b.ch);
      if (xm >= 0 && xm < b.W && ym >= 0 && ym < b.H) main.push([f, xm, ym]);
    }
    return { main, tall };
  };

  // ------------------------------------------------------------------ ball flights (link_tracks, ball_flights)
  /** C: [[f, x, y], ...] sorted by f. Greedy tracker with a constant-velocity model. */
  /** Live, a slow phone skips camera frames: V.missedBetween(a, b) (set by the worker) says how many
   * frames between a and b were never looked at. A track may jump those - they couldn't show the
   * ball - so the "no more than 2 frames apart" rule counts only frames that were analysed. With
   * every frame analysed (practice videos, the laptop app) this is the same rule as before. */
  V.missedBetween = null;
  V.linkTracks = function (C) {
    const done = [];
    let active = [];
    let i = 0;
    const missed = V.missedBetween;
    while (i < C.length) {
      const f = C[i][0];
      const pts = [];
      while (i < C.length && C[i][0] === f) { pts.push([C[i][1], C[i][2]]); i++; }
      const used = new Array(pts.length).fill(false);
      const keep = [];
      for (const tr of active) {
        const [lf, lx, ly] = tr[tr.length - 1];
        const gap = f - lf;
        const seenGap = missed && gap > 2 && gap <= 8 ? gap - missed(lf, f) : gap;
        if (seenGap > 2) { done.push(tr); continue; }
        let best = -1, bd = 1e9;
        for (let k = 0; k < pts.length; k++) {
          if (used[k]) continue;
          const [x, y] = pts[k];
          if (tr.length === 1) {
            const d = hypot(x - lx, y - ly);
            if (4 * gap <= d && d <= V_MAX * gap && d < bd) { best = k; bd = d; }
          } else {
            const [pf, px, py] = tr[tr.length - 2];
            const vx = (lx - px) / (lf - pf), vy = (ly - py) / (lf - pf);
            const d = hypot(x - (lx + vx * gap), y - (ly + vy * gap));
            const sp = hypot(x - lx, y - ly) / gap;
            if (d <= 5 + 0.5 * hypot(vx, vy) * gap && V_MIN <= sp && sp <= V_MAX && d < bd) { best = k; bd = d; }
          }
        }
        if (best >= 0) { used[best] = true; tr.push([f, pts[best][0], pts[best][1]]); }
        keep.push(tr);
      }
      for (let k = 0; k < pts.length; k++) if (!used[k]) keep.push([[f, pts[k][0], pts[k][1]]]);
      active = keep;
    }
    return done.concat(active);
  };

  V.ballFlights = function (C) {
    const out = [];
    for (const tr of V.linkTracks(C)) {
      if (tr.length < MIN_PTS) continue;
      const a = tr[0], b = tr[tr.length - 1];
      if (hypot(b[1] - a[1], b[2] - a[2]) >= MIN_DISP) out.push(tr);
    }
    return out;
  };

  // ------------------------------------------------------------------ the table's ends (table_ends)
  V.tableEnds = function (outline, net) {
    const q = outline;
    const pairs = [[[q[0], q[1]], [q[2], q[3]]], [[q[1], q[2]], [q[3], q[0]]]];
    let score;
    if (net && net.length === 2) {
      let nd = [net[1][0] - net[0][0], net[1][1] - net[0][1]];
      const L = Math.max(hypot(nd[0], nd[1]), 1e-6); nd = [nd[0] / L, nd[1] / L];
      score = (p) => { const d = [p[0][1][0] - p[0][0][0], p[0][1][1] - p[0][0][1]]; const l = Math.max(hypot(d[0], d[1]), 1e-6);
        return Math.abs((d[0] / l) * nd[0] + (d[1] / l) * nd[1]); };
    } else {
      score = (p) => p.reduce((s, e) => s + Math.abs(e[1][1] - e[0][1]) / Math.max(hypot(e[1][0] - e[0][0], e[1][1] - e[0][1]), 1e-6), 0);
    }
    const ends = score(pairs[0]) >= score(pairs[1]) ? pairs[0] : pairs[1];
    const m = ends.map((e) => [(e[0][0] + e[1][0]) / 2, (e[0][1] + e[1][1]) / 2]);
    const [e0, e1] = m[0][0] <= m[1][0] ? [m[0], m[1]] : [m[1], m[0]];
    let netU = 0.5;
    if (net && net.length === 2) {
      const nm = [(net[0][0] + net[1][0]) / 2, (net[0][1] + net[1][1]) / 2];
      const d = [e1[0] - e0[0], e1[1] - e0[1]];
      const u = ((nm[0] - e0[0]) * d[0] + (nm[1] - e0[1]) * d[1]) / Math.max(d[0] * d[0] + d[1] * d[1], 1e-6);
      netU = Math.min(0.8, Math.max(0.2, u));
    }
    return { e0, e1, netU };
  };

  // ------------------------------------------------------------------ tosses (find_tosses)
  /** T = blobs [[f, X, Y]] in video px (the tall region). -> [[time of the top, end 0/1], ...] */
  V.findTosses = function (T, fps, table, e0, e1, netU) {
    if (!T || !T.length) return [];
    const tw = Math.max(table[2] - table[0], 1);
    const S = Math.max(tw / V.NORM_TABLE_W, 0.25);
    const d = [e1[0] - e0[0], e1[1] - e0[1]], dd = Math.max(d[0] * d[0] + d[1] * d[1], 1e-6);
    const ax = [d[0] / dd, d[1] / dd];
    const vert = [];
    for (const t of V.linkTracks(T.map((p) => [p[0], p[1] / S, p[2] / S]))) {
      if (t.length < 4) continue;
      const X = t.map((p) => p[1] * S), Y = t.map((p) => p[2] * S);
      const dy = Math.max(...Y) - Math.min(...Y);
      if (dy < 0.03 * tw || (Math.max(...X) - Math.min(...X)) > 0.6 * dy) continue;
      let k = 0; for (let j = 1; j < Y.length; j++) if (Y[j] < Y[k]) k = j;
      vert.push([t[0][0], t[t.length - 1][0], t[k][0], X[0], X[X.length - 1], X[k], Y[k], Math.max(...Y),
                 (Y[0] - Y[k]) / tw, (Y[Y.length - 1] - Y[k]) / tw]);
    }
    vert.sort((a, b) => a[0] - b[0]);
    const out = [];
    for (let i = 0; i < vert.length; i++) {
      const [f0, f1, fk, X0, X1, Xk, Yk, Ybot, rise, fall] = vert[i];
      if (rise < TOSS_RISE) continue;
      let ok = fall >= 0.04;
      if (!ok && fall < 0.02) {
        for (const g of vert.slice(i + 1)) {
          if (g[0] - f1 > 0.6 * fps) break;
          if (g[0] >= f1 && Math.abs(g[3] - X1) <= 0.10 * tw && Math.abs(g[6] - Yk) <= 0.12 * tw && g[9] >= 0.04 && g[8] < 0.02) { ok = true; break; }
        }
      }
      if (!ok) continue;
      const u = (Xk - e0[0]) * ax[0] + (Ybot - e0[1]) * ax[1];
      const end = u < netU - 0.25 ? 0 : u > netU + 0.25 ? 1 : null;
      if (end !== null) out.push([fk / fps, end]);
    }
    return out;
  };

  // ------------------------------------------------------------------ points (find_points)
  /** tracks: ball flights (ball-region coords); geo: geometry; T: tall blobs (video px).
   * -> [{t0, t1, serve, toss, alts, toss_t, hit, end, shots}], one per point. */
  V.findPoints = function (tracks, fps, geo, T, sensitivity) {
    const b = geo.ball;
    const toPx = (x, y) => [b.bx0 + x * (b.cw / b.W), b.by0 + y * (b.ch / b.H)];
    const { e0, e1, netU } = V.tableEnds(geo.outline, geo.net);
    const d = [e1[0] - e0[0], e1[1] - e0[1]], dd = Math.max(d[0] * d[0] + d[1] * d[1], 1e-6);
    const ax = [d[0] / dd, d[1] / dd];
    const tlen = Math.max(hypot(d[0], d[1]), 1.0);
    const fl = [];
    for (const tr of tracks) {
      const U = [], Ys = [];
      for (const p of tr) { const [X, Y] = toPx(p[1], p[2]); U.push((X - e0[0]) * ax[0] + (Y - e0[1]) * ax[1]); Ys.push(Y); }
      const steps = [];
      for (let k = 1; k < tr.length; k++) steps.push(hypot(tr[k][1] - tr[k - 1][1], tr[k][2] - tr[k - 1][2]) / Math.max(tr[k][0] - tr[k - 1][0], 1));
      const sp = median(steps);
      fl.push({ t0: tr[0][0] / fps, t1: tr[tr.length - 1][0] / fps, n: tr.length, u0: U[0], u1: U[U.length - 1],
                sp: sp * fps / 30.0, d: U[U.length - 1] > U[0] ? 1 : -1, yr: ptp(Ys) / tlen });
    }
    fl.sort((a, c) => a.t0 - c.t0);
    const fast = fl.filter((f) => f.sp >= PLAY_SPEED);
    const play = fast.filter((f) => fast.filter((g) => g !== f && Math.abs(g.t0 - f.t0) < 0.35 && g.d === f.d && Math.abs(g.u0 - f.u0) < 0.35).length < 2);
    const tosses = (T && geo.tall) ? V.findTosses(T, fps, geo.box, e0, e1, netU) : [];
    const zn = netU * 0.5, zf = netU + (1 - netU) * 0.5;
    const endOf = (u) => (u < zn ? 0 : u > zf ? 1 : null);
    const local = (f) => { const e = endOf(f.u0); return Math.abs(f.u1 - f.u0) < 0.25 && e !== null && e === endOf(f.u1); };
    const leaves = (f, e) => !local(f) && endOf(f.u0) === e && ((f.d > 0) === (e === 0)) && Math.abs(f.u1 - f.u0) >= 0.12;
    const walking = (f) => { const off = Math.max(f.u0, f.u1) < 0.05 || Math.min(f.u0, f.u1) > 0.95;
      return f.sp < SLOW_SPEED && (f.yr < FLAT_RISE || off); };
    const tossBefore = (f) => { const ts = tosses.filter((x) => f.t0 - TOSS_BEFORE <= x[0] && x[0] <= f.t0 + 0.3 && leaves(f, x[1]));
      return ts.length ? ts[ts.length - 1] : null; };
    const serveOf = (i) => {
      const f = play[i];
      const e = endOf(f.u0);
      if (e === null || !leaves(f, e)) return null;
      const tz = tossBefore(f);
      const quietFrom = tz !== null ? tz[0] - TOSS_QUIET : f.t0 - SERVE_QUIET;
      for (let k = 0; k < i; k++) { const g = play[k]; if (!local(g) && g.t1 > quietFrom) return null; }
      if (tz !== null) return [e, tz[0]];
      const later = play.slice(i + 1).filter((g) => g.t0 <= f.t1 + SERVE_REPLY);
      const reply = later.some((g) => g.d !== f.d && !local(g));
      const carry = later.some((g) => g.d === f.d && g.t0 <= f.t1 + 0.5 && (g.u1 - netU) * f.d > 0);
      return (reply || carry) ? [e, null] : null;
    };
    const clusters = [];
    for (let i = 0; i < play.length; i++) {
      const f = play[i];
      const sv = serveOf(i);
      const last = clusters.length ? clusters[clusters.length - 1] : null;
      const svJoin = !!(last && sv !== null && last.serve === null && last.fl.every(local) && f.t0 - last.t1 <= 1.0);
      if (last && ((f.t0 - last.t1 <= CLUSTER_GAP && sv === null) || svJoin)) {
        last.fl.push(f);
        last.t1 = Math.max(last.t1, f.t1);
        if (svJoin) { last.serve = sv; last.hit = f.t0; }
      } else {
        clusters.push({ fl: [f], t0: f.t0, t1: f.t1, serve: sv, hit: sv !== null ? f.t0 : null });
      }
    }
    const crowdMax = { more: 10, balanced: 8, less: 5 }[sensitivity] || 8;
    const out = [];
    for (const c of clusters) {
      const lf = c.fl.filter((f) => f.n >= MIN_LEN);
      let alts = 0;
      for (let k = 1; k < lf.length; k++) { const dt = lf[k].t0 - lf[k - 1].t0; if (lf[k - 1].d !== lf[k].d && dt >= 0.25 && dt <= DT_MAX) alts++; }
      const spread = lf.length ? lf[lf.length - 1].t0 - lf[0].t0 : 0.0;
      const st = c.fl.map((f) => f.t0);
      let crowd = 0;
      for (const s of st) { const k = st.filter((x) => s <= x && x < s + 0.5).length; if (k > crowd) crowd = k; }
      let [serve, tossT] = c.serve !== null ? c.serve : [null, null];
      let hit = c.hit;
      if (serve === null) {
        for (const f of c.fl.slice(0, 3)) {
          const tz = tossBefore(f);
          if (tz !== null) { serve = tz[1]; tossT = tz[0]; hit = f.t0; break; }
        }
      }
      const toss = tossT !== null;
      const cr = c.fl.filter((f) => !local(f));
      const shots = cr.filter((f) => !walking(f));
      let end;
      if (!shots.length) end = c.t1;
      else {
        end = Math.max(...shots.map((f) => f.t1));
        const e2 = end;
        for (const f of c.fl) if (f.t0 <= e2 + END_RUN_ON && !(f.sp < SLOW_SPEED && f.yr < FLAT_RISE)) end = Math.max(end, f.t1);
      }
      const crossing = cr.length > 0;
      let ok = alts >= 1 || (serve !== null && crossing);
      if (sensitivity === "more" && lf.length >= 3 && spread >= 1.0) ok = true;
      if (sensitivity === "less" && alts < 2 && lf.length < 4 && !toss) ok = false;
      if (ok && crowd <= crowdMax) {
        out.push({ t0: round3(c.t0), t1: round3(c.t1), serve, toss, alts, toss_t: tossT === null ? null : round3(tossT),
                   hit: hit === null ? null : round3(hit), end: round3(end), shots: shots.length });
      }
    }
    return out;
  };

  // ------------------------------------------------------------------ clips (make_point_segments, clip_start ...)
  V.sureEnd = END_KEEP;
  V.clipStart = function (p, s) {
    const a = p.t0 - s.pad_before;
    const hit = p.hit !== null && p.hit !== undefined ? p.hit : p.t0;
    const ready = p.toss_t !== null && p.toss_t !== undefined ? Math.min(hit - READY_TO_HIT, p.toss_t - READY_TO_TOP) : hit - READY_NO_TOSS;
    return Math.min(a, ready - s.pad_before);
  };
  V.pointEnd = (p) => (p.end !== undefined ? p.end : p.t1);
  V.surePoint = (h) => !!(h && h.serve !== null && h.serve !== undefined && ((h.alts || 0) >= 1 || h.toss));

  /** points -> {segs: [[a, b]], heads}: one clip per point; a clip never runs on into the next serve. */
  V.makePointSegments = function (points, duration, s) {
    const segs = [], heads = [], reach = [];
    let last = null;
    for (const p of points) {
      let a = Math.max(0.0, V.clipStart(p, s));
      let b = Math.min(duration, V.pointEnd(p) + s.pad_after);
      const aJoin = p.t0 - s.pad_before;
      const r = Math.min(duration, p.t1 + s.pad_after);
      const L = segs.length;
      if (L && aJoin - reach[L - 1] <= s.merge_gap && p.serve === null) {
        if (p.shots === undefined || p.shots) segs[L - 1][1] = Math.max(segs[L - 1][1], b);
        reach[L - 1] = Math.max(reach[L - 1], r);
      } else if (L && heads[L - 1] === last && p.t0 - last.t1 < LEAD_IN_GAP &&
                 (!V.surePoint(last) || ((last.alts || 0) === 0 && last.serve === p.serve))) {
        segs[L - 1][1] = Math.max(segs[L - 1][1], b);
        reach[L - 1] = Math.max(reach[L - 1], r);
        const floor = L > 1 ? segs[L - 2][1] : 0.0;
        segs[L - 1][0] = Math.max(floor, Math.min(segs[L - 1][0], a));
        heads[L - 1] = p;
      } else {
        if (L) {
          const real = p.serve !== null && (p.toss_t !== null || (p.alts || 0) >= 2);
          if (segs[L - 1][1] > a && real) segs[L - 1][1] = Math.max(segs[L - 1][0] + 0.5, a, segs[L - 1][1] - s.pad_after + END_KEEP);
          a = Math.max(a, segs[L - 1][1]);
          b = Math.max(b, a + 0.5);
        }
        segs.push([a, b]); reach.push(r); heads.push(p);
      }
      last = p;
    }
    return { segs: segs.map(([a, b]) => [round2(a), round2(b)]), heads };
  };

  /** The whole chain for a finished recording: blobs -> points -> clips. */
  V.analyse = function (main, tall, geo, duration, s) {
    const tracks = V.ballFlights(main);
    const pts = V.findPoints(tracks, V.FPS, geo, tall, s.sensitivity);
    const { segs, heads } = V.makePointSegments(pts, duration, s);
    return { tracks, points: pts, segs, heads };
  };

  // ------------------------------------------------------------------ live: the clip for one tap
  /** After a tap at time tapT (seconds), the point it scored: the last point that started before the
   * tap, after the previous tap's point. -> {a, b, point} (clip from a to b), or a fallback window. */
  const TAP_GAP = 0.8;
  V.TAP_GAP = TAP_GAP;
  V.clipForTap = function (main, tall, geo, s, tapT, prevEnd, now, prevPointEnd) {
    const from = Math.max(0, (prevEnd === null || prevEnd === undefined ? tapT - 40 : prevEnd - 3));
    const f0 = Math.floor(from * V.FPS), f1 = Math.ceil(now * V.FPS);
    const M = main.filter((p) => p[0] >= f0 && p[0] <= f1), T = tall.filter((p) => p[0] >= f0 - 60 && p[0] <= f1);
    const tracks = V.ballFlights(M);
    const pts = V.findPoints(tracks, V.FPS, geo, T, s.sensitivity);
    const { segs, heads } = V.makePointSegments(pts, now, s);
    // the clip whose point started before the tap (latest), and isn't before the previous clip's end.
    // A "point" that began less than TAP_GAP before the tap can't be the one that was just won (the
    // ball sent back to the server, or the next serve already starting): only if there is nothing else.
    // Of those, the one that was already over at the tap (a late tap can come after the next serve);
    // and not a scrap of play just after a real point (the ball knocked back): that one only if sure.
    const cands = [];
    for (let i = 0; i < segs.length; i++) {
      const h = heads[i];
      const start = h.hit !== null && h.hit !== undefined ? h.hit : h.t0;
      if (segs[i][1] <= (prevEnd || 0) + 0.2 || start > tapT + 0.3) continue;
      cands.push({ i, start, end: V.pointEnd(h), sure: V.surePoint(h) });
    }
    const early = cands.filter((c) => c.start <= tapT - TAP_GAP);
    const isOver = (c) => c.end <= tapT + 0.3;
    let pick = null;
    if (early.length) {
      pick = early[early.length - 1];
      const before = early.slice(0, -1).reverse();
      if (!isOver(pick)) {
        // still going at the tap: a late tap, the next point already under way - if a sure point
        // ended just before it, that's the one (else it's a quick tap and the ball ran on a little)
        const o = before.find(isOver);
        if (o && o.sure) pick = o;
      } else if (!pick.sure) {
        // a scrap of play just after a real point (the ball knocked back to the server)
        const s = before.find((c) => c.sure && isOver(c));
        if (s && pick.start - s.end < 3.0) pick = s;
      }
    } else if (cands.length) pick = cands[cands.length - 1];
    const best = pick ? pick.i : -1;
    if (best < 0) return { a: Math.max(prevEnd || 0, tapT - 7), b: tapT + 0.3, point: null, found: false };
    let [a, b] = segs[best];
    // a rally still going on well after the tap was the next point starting: stop near the tap
    if (b > tapT + 1.5) b = Math.max(a + 0.5, tapT + 0.3);
    // don't start inside the previous POINT; the previous clip's tail (its seconds after the point)
    // may overlap this one's ready-to-serve moment - the app then shortens the previous clip.
    // Where the previous point ended is looked at again now: at its own tap the next serve's first
    // ball may have looked like part of it.
    let floor, prevSeen = null;
    if (best > 0) { prevSeen = V.pointEnd(heads[best - 1]); floor = prevSeen + END_KEEP; }
    else floor = prevPointEnd !== null && prevPointEnd !== undefined ? prevPointEnd + END_KEEP : (prevEnd || 0);
    // ...and the previous point can't have ended after this one's server got ready
    const hb = heads[best], st = hb.hit !== null && hb.hit !== undefined ? hb.hit : hb.t0;
    floor = Math.min(floor, st - READY_TO_HIT);
    a = Math.max(a, floor);
    if (b < a + 0.5) b = a + 0.5;
    return { a, b, point: heads[best], found: true, sure: V.surePoint(heads[best]), prevSeen };
  };

  root.TTVision = V;
})(typeof self !== "undefined" ? self : this);
