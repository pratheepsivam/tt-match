/* TT Match phone app - finding the table automatically.
 * A port of the laptop app's table_detect.py, using OpenCV.js (the same image library):
 *   - a flat, dark top framed by distinct white edge lines,
 *   - a thin white centre line along its length,
 *   - the net's white top tape straight above one end (a low camera sees only the near half:
 *     the far corners then come from the table's size, 2.74 x 1.525 m).
 * Input: an "empty hall" picture (the median of 15 frames: people move, the table doesn't).
 */
(function (root) {
  "use strict";
  const T = {};
  T.WORK_W = 1280;
  T.SURE = 0.5;
  const TABLE_W = 1.525, TABLE_L = 2.74;
  const LEVELS = [3, 5, 7, 9];
  let cv = null;

  // ------------------------------------------------------------------ helpers
  const hyp = Math.hypot;
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
  const mul = (a, k) => [a[0] * k, a[1] * k];
  const norm = (a) => hyp(a[0], a[1]);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
  /** numpy's rint: halves go to the even number */
  function rint(x) {
    const f = Math.floor(x), d = x - f;
    if (d > 0.5) return f + 1;
    if (d < 0.5) return f;
    return f % 2 === 0 ? f : f + 1;
  }
  const pyRound = rint;     // Python's round() on floats also rounds halves to even
  function linspace(a, b, n) { const o = []; for (let i = 0; i < n; i++) o.push(n === 1 ? a : a + (b - a) * i / (n - 1)); return o; }

  function ptsMat(pts, int32) {
    const flat = [];
    for (const p of pts) flat.push(int32 ? rint(p[0]) : p[0], int32 ? rint(p[1]) : p[1]);
    return cv.matFromArray(pts.length, 1, int32 ? cv.CV_32SC2 : cv.CV_32FC2, flat);
  }
  function isConvex(q) {
    const m = ptsMat(q, true);
    const r = cv.isContourConvex(m);
    m.delete();
    return r;
  }
  function contourArea(q) {
    const m = ptsMat(q, false);
    const r = cv.contourArea(m);
    m.delete();
    return r;
  }
  function fitLine(pts) {
    const m = ptsMat(pts, false), line = new cv.Mat();
    cv.fitLine(m, line, cv.DIST_HUBER, 0, 0.01, 0.01);
    const d = line.data32F;
    const r = { p: [d[2], d[3]], d: [d[0], d[1]] };
    m.delete(); line.delete();
    return r;
  }
  function perspective(src, dst) {
    const a = ptsMat(src, false), b = ptsMat(dst, false);
    const M = cv.getPerspectiveTransform(a, b);
    const h = Array.from(M.data64F);
    a.delete(); b.delete(); M.delete();
    return (p) => { const w = h[6] * p[0] + h[7] * p[1] + h[8];
      return [(h[0] * p[0] + h[1] * p[1] + h[2]) / w, (h[3] * p[0] + h[4] * p[1] + h[5]) / w]; };
  }
  const UNIT = [[0, 0], [1, 0], [1, 1], [0, 1]];

  // ------------------------------------------------------------------ lines
  class Img {
    constructor(W, H) { this.W = W; this.H = H; }
    at(mask, x, y) { return x >= 0 && x < this.W && y >= 0 && y < this.H && mask[y * this.W + x] > 0; }
  }

  function cover(I, mask, a, b, reach = 2, t0 = 0.1, t1 = 0.9, n = 40) {
    const d = sub(b, a), L = norm(d);
    if (L < 1) return 0.0;
    const nr = [-d[1] / L, d[0] / L];
    let hits = 0;
    for (const t of linspace(t0, t1, n)) {
      for (let o = -reach; o <= reach; o++) {
        const x = rint(a[0] + d[0] * t + o * nr[0]), y = rint(a[1] + d[1] * t + o * nr[1]);
        if (I.at(mask, x, y)) { hits++; break; }
      }
    }
    return hits / n;
  }

  function linePoints(I, white, a, b, reach = 8, t0 = 0.12, t1 = 0.88, n = 40) {
    const d = sub(b, a), L = norm(d);
    if (L < 1) return [];
    const u = [d[0] / L, d[1] / L], nr = [-u[1], u[0]];
    const pts = [];
    for (const t of linspace(t0, t1, n)) {
      const p = [a[0] + d[0] * t, a[1] + d[1] * t];
      const hit = [];
      for (let o = -reach; o <= reach; o++) hit.push(I.at(white, rint(p[0] + o * nr[0]), rint(p[1] + o * nr[1])));
      if (!hit.some((h) => h)) continue;
      const runs = [];
      let start = null;
      for (let k = 0; k < hit.length; k++) {
        const h = hit[k];
        if (h && start === null) start = k;
        if ((!h || k === hit.length - 1) && start !== null) {
          const end = h ? k : k - 1;
          runs.push(((start - reach) + (end - reach)) / 2);
          start = null;
        }
      }
      let c = runs[0];
      for (const r of runs) if (Math.abs(r) < Math.abs(c)) c = r;
      pts.push([p[0] + nr[0] * c, p[1] + nr[1] * c]);
    }
    return pts;
  }

  function intersect(p1, d1, p2, d2) {
    const a = d1[0], b = -d2[0], c = d1[1], d = -d2[1];
    const det = a * d - b * c;
    if (Math.abs(det) < 1e-9) return null;
    const rx = p2[0] - p1[0], ry = p2[1] - p1[1];
    const s = (rx * d - b * ry) / det;
    return [p1[0] + s * d1[0], p1[1] + s * d1[1]];
  }

  function refineQuad(I, white, quad) {
    const lines = [];
    for (let i = 0; i < 4; i++) {
      const a = quad[i], b = quad[(i + 1) % 4];
      const pts = linePoints(I, white, a, b);
      if (pts.length >= 16) { const l = fitLine(pts); lines.push([l.p, l.d]); }
      else { const d = sub(b, a), L = Math.max(norm(d), 1); lines.push([a, [d[0] / L, d[1] / L]]); }
    }
    const out = [];
    for (let i = 0; i < 4; i++) {
      const l0 = lines[(i + 3) % 4], l1 = lines[i];
      const p = intersect(l0[0], l0[1], l1[0], l1[1]);
      if (p === null) return quad;
      out.push(p);
    }
    const xs = quad.map((p) => p[0]);
    const w = Math.max(...xs) - Math.min(...xs);
    let dmax = 0;
    for (let i = 0; i < 4; i++) dmax = Math.max(dmax, Math.abs(out[i][0] - quad[i][0]), Math.abs(out[i][1] - quad[i][1]));
    if (dmax > 0.08 * w) return quad;
    return out;
  }

  function orderFromFar(q, j) {
    const f0 = q[j], f1 = q[(j + 1) % 4], n0 = q[(j + 2) % 4], n1 = q[(j + 3) % 4];
    return n0[0] <= n1[0] ? [n0, n1, f0, f1] : [n1, n0, f1, f0];
  }
  function order(q) {
    let near = 0, best = -Infinity;
    for (let i = 0; i < 4; i++) { const s = q[i][1] + q[(i + 1) % 4][1]; if (s > best) { best = s; near = i; } }
    return orderFromFar(q, (near + 2) % 4);
  }

  // ------------------------------------------------------------------ table features
  function netSupport(I, white, a, b) {
    const L = norm(sub(b, a));
    let best = 0.0;
    for (const k of linspace(0.04, 0.22, 19)) {
      const off = [0, -k * L];
      best = Math.max(best, cover(I, white, add(a, off), add(b, off), 2));
    }
    return best;
  }

  function centreLine(I, thin, q) {
    const H = perspective(UNIT, q);
    const diag = norm(sub(q[0], q[2]));
    const reach = Math.max(2, Math.trunc(pyRound(0.006 * diag)));
    const sup = (pair, u) => {
      const pts = pair === 0 ? [[u, 0], [u, 1]] : [[0, u], [1, u]];
      return cover(I, thin, H(pts[0]), H(pts[1]), reach, 0.12, 0.88);
    };
    let best = [0.0, null];
    for (const pair of [0, 1]) {
      const mid = Math.max(...linspace(0.38, 0.62, 13).map((u) => sup(pair, u)));
      const off = Math.max(...[0.2, 0.25, 0.75, 0.8].map((u) => sup(pair, u)));
      const s = mid - off;
      if (s > best[0]) best = [s, pair];
    }
    return best;
  }

  function fitLineNear(I, mask, a, b, reach) {
    const pts = linePoints(I, mask, a, b, reach);
    if (pts.length < 14) return null;
    const l = fitLine(pts);
    return [l.p, l.d];
  }

  function walk(I, white, frm, to, maxLen) {
    const d = sub(to, frm), L = norm(d);
    if (L < 1) return to;
    const u = [d[0] / L, d[1] / L], nr = [-u[1], u[0]];
    let last = to, miss = 0;
    for (let s = 1; s < Math.trunc(maxLen); s++) {
      const p = [to[0] + u[0] * s, to[1] + u[1] * s];
      let hit = false;
      for (const o of [-1, 0, 1]) if (I.at(white, rint(p[0] + nr[0] * o), rint(p[1] + nr[1] * o))) { hit = true; break; }
      if (hit) { last = p; miss = 0; } else { miss++; if (miss > 3) break; }
    }
    return last;
  }

  function mendSides(I, q, white, thin, centrePair) {
    q = q.map((p) => p.slice());
    const cov = [0, 1, 2, 3].map((i) => cover(I, white, q[i], q[(i + 1) % 4], 3));
    const Lnear = norm(sub(q[0], q[1]));
    for (const i of [1, 3]) {
      const j = (i + 2) % 4;
      if (cov[j] < 0.6 || cov[0] < 0.6) continue;
      const nearCorner = i === 3 ? q[0] : q[1];
      const nearOther = i === 3 ? q[1] : q[0];
      const corner = walk(I, white, nearOther, nearCorner, 0.5 * Lnear);
      if (norm(sub(corner, nearCorner)) < Math.max(6.0, 0.03 * Lnear)) continue;
      const H = perspective(UNIT, q);
      const A = H([0.5, 0]), B = H([0.5, 1]);
      const cl = fitLineNear(I, thin, A, B, Math.max(4, Math.trunc(0.02 * norm(sub(q[0], q[1])))));
      const other = fitLineNear(I, white, q[j], q[(j + 1) % 4], 3);
      if (cl === null || other === null || centrePair === null) continue;
      const Vp = intersect(cl[0], cl[1], other[0], other[1]);
      if (Vp === null) continue;
      const farA = q[2], farB = q[3];
      const farCorner = intersect(corner, sub(Vp, corner), farA, sub(farB, farA));
      if (farCorner === null) continue;
      const nw = q.map((p) => p.slice());
      if (i === 3) { nw[0] = corner; nw[3] = farCorner; } else { nw[1] = corner; nw[2] = farCorner; }
      const newCov = cover(I, white, nw[i], nw[(i + 1) % 4], 3);
      if (newCov >= Math.max(0.5, cov[i] + 0.15) && isConvex(nw)) { q = nw; cov[i] = newCov; }
    }
    return q;
  }

  /** median of uint8-valued samples per channel (exact, numpy style: even counts average the middle two) */
  function medianLab(samples) {
    const out = [];
    for (let c = 0; c < 3; c++) {
      const v = samples.map((s) => s[c]).sort((x, y) => x - y), m = v.length >> 1;
      out.push(v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2);
    }
    return out;
  }

  function pushSide(I, q, i, white, lab, inner) {
    const a = q[i], b = q[(i + 1) % 4];
    const d = sub(b, a), L = norm(d);
    if (L < 10) return null;
    let nr = [-d[1] / L, d[0] / L];
    const qm = [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4];
    if (dot(nr, sub(mul(add(a, b), 0.5), qm)) < 0) nr = [-nr[0], -nr[1]];
    for (let o = 4; o < Math.trunc(Math.min(90, 0.3 * L)); o++) {
      if (cover(I, white, add(a, mul(nr, o)), add(b, mul(nr, o)), 1) < 0.5) continue;
      const samples = [];
      let n = 0;
      for (const t of linspace(0.15, 0.85, 15)) for (const f of [0.3, 0.5, 0.7]) {
        n++;
        const x = rint(a[0] + d[0] * t + nr[0] * o * f), y = rint(a[1] + d[1] * t + nr[1] * o * f);
        if (x >= 0 && x < I.W && y >= 0 && y < I.H) { const k = (y * I.W + x) * 3; samples.push([lab[k], lab[k + 1], lab[k + 2]]); }
      }
      if (samples.length / n < 0.8) return null;
      const col = medianLab(samples);
      if (hyp(col[0] - inner[0], col[1] - inner[1], col[2] - inner[2]) > 16) return null;
      const p = add(a, mul(nr, o));
      const prev = [q[(i + 3) % 4], sub(q[i], q[(i + 3) % 4])];
      const nxt = [q[(i + 1) % 4], sub(q[(i + 2) % 4], q[(i + 1) % 4])];
      const c0 = intersect(prev[0], prev[1], p, d);
      const c1 = intersect(p, d, nxt[0], nxt[1]);
      if (c0 === null || c1 === null) return null;
      const out = q.map((pp) => pp.slice());
      out[i] = c0; out[(i + 1) % 4] = c1;
      return out;
    }
    return null;
  }

  function innerStats(ctx, q) {
    const { I, lab, linesD } = ctx;
    const W = I.W, H = I.H;
    const m = cv.Mat.zeros(H, W, cv.CV_8U);
    const poly = ptsMat(q, true), mv = new cv.MatVector();
    mv.push_back(poly);
    cv.fillPoly(m, mv, new cv.Scalar(1));
    const k5 = cv.Mat.ones(5, 5, cv.CV_8U);
    cv.erode(m, m, k5);
    k5.delete(); poly.delete(); mv.delete();
    const md = m.data;
    const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
    const s = [0, 0, 0], s2 = [0, 0, 0];
    let n = 0;
    const xs = q.map((p) => p[0]), ys = q.map((p) => p[1]);
    const x0 = Math.max(0, Math.floor(Math.min(...xs)) - 1), x1 = Math.min(W - 1, Math.ceil(Math.max(...xs)) + 1);
    const y0 = Math.max(0, Math.floor(Math.min(...ys)) - 1), y1 = Math.min(H - 1, Math.ceil(Math.max(...ys)) + 1);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const i = y * W + x;
      if (!md[i] || linesD[i]) continue;
      n++;
      for (let c = 0; c < 3; c++) { const v = lab[i * 3 + c]; hist[c][v]++; s[c] += v; s2[c] += v * v; }
    }
    m.delete();
    if (n < 50) return { inner: null, std: 99.0, n: 0 };
    const med = [], sd = [];
    for (let c = 0; c < 3; c++) {
      const h = hist[c];
      const want = (k) => { let acc = 0; for (let v = 0; v < 256; v++) { acc += h[v]; if (acc > k) return v; } return 255; };
      med.push(n % 2 ? want((n - 1) / 2) : (want(n / 2 - 1) + want(n / 2)) / 2);
      const mean = s[c] / n;
      sd.push(Math.sqrt(Math.max(0, s2[c] / n - mean * mean)));
    }
    return { inner: med, std: (sd[0] + sd[1] + sd[2]) / 3, n };
  }

  function examine(ctx, quad) {
    const { I, white, thin, lab } = ctx;
    const W = I.W, H = I.H;
    let q = refineQuad(I, white, quad);
    q = order(q);
    let st = innerStats(ctx, q);
    if (st.inner === null) return null;
    for (let it = 0; it < 2; it++) {
      let moved = false;
      for (let i = 0; i < 4; i++) {
        if (cover(I, white, q[i], q[(i + 1) % 4], 3) >= 0.5) continue;
        const q2 = pushSide(I, q, i, white, lab, st.inner);
        if (q2 !== null) { q = order(refineQuad(I, white, q2)); moved = true; }
      }
      if (!moved) break;
    }
    if (contourArea(q) < 0.001 * W * H || !isConvex(q)) return null;
    st = innerStats(ctx, q);
    if (st.inner === null) return null;
    let [centre, pair] = centreLine(I, thin, q);
    let allowed = [0, 1, 2, 3];
    if (pair === 0 && centre >= 0.3) allowed = [0, 2]; else if (pair === 1 && centre >= 0.3) allowed = [1, 3];
    let netS = -1, netI = 0;
    for (const i of allowed) {     // max() over (support, side) pairs: ties go to the higher side number
      const s = netSupport(I, white, q[i], q[(i + 1) % 4]);
      if (s > netS || (s === netS && i > netI)) { netS = s; netI = i; }
    }
    let half = false, net = null;
    if (netS >= 0.6) {
      const opp = (netI + 2) % 4;
      if (q[netI][1] + q[(netI + 1) % 4][1] < q[opp][1] + q[(opp + 1) % 4][1]) { q = orderFromFar(q, netI); half = true; }
    }
    const [c2, p2] = centreLine(I, thin, q);
    if (c2 >= 0.3 && p2 === 0) {
      q = mendSides(I, q, white, thin, p2);
      centre = Math.max(centre, centreLine(I, thin, q)[0]);
    }
    const sides = [0, 1, 2, 3].map((i) => cover(I, white, q[i], q[(i + 1) % 4], 3));
    let outline = q;
    if (half) {
      sides[2] = 1.0;
      const Hm = perspective([[0, 0], [TABLE_W, 0], [TABLE_W, TABLE_L / 2], [0, TABLE_L / 2]], q);
      outline = [q[0], q[1], Hm([TABLE_W, TABLE_L]), Hm([0, TABLE_L])];
      net = [q[3], q[2]];
    }
    const nWhite = sides.filter((s) => s >= 0.5).length;
    const std = st.std;
    const flat = std <= 8 ? 1.0 : Math.max(0.2, 1 - (std - 8) / 15);
    const conf = flat * Math.pow(nWhite / 4, 1.5) * (centre >= 0.3 ? 1.0 : 0.35);
    return { quad: q, outline, net, half_hidden: half, conf, centre, n_white: nWhite,
             sides: sides.map((s) => Math.round(s * 100) / 100), net_s: netS, std, area: contourArea(q) };
  }

  // ------------------------------------------------------------------ candidate areas
  function levels(ctx, rgba) {
    const { I } = ctx;
    const W = I.W, H = I.H;
    const src = cv.matFromImageData(rgba);
    const rgb = new cv.Mat(), blur = new cv.Mat(), labM = new cv.Mat(), gray = new cv.Mat();
    cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB);
    cv.GaussianBlur(rgb, blur, new cv.Size(3, 3), 0);
    cv.cvtColor(blur, labM, cv.COLOR_RGB2Lab);
    ctx.lab = new Uint8Array(labM.data);
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    // white lines: tophat 9x9 > 20 and gray > 120;  thin lines: tophat 5x5 > 8
    const th9 = new cv.Mat(), th5 = new cv.Mat();
    const k9 = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(9, 9));
    const k5 = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
    cv.morphologyEx(gray, th9, cv.MORPH_TOPHAT, k9);
    cv.morphologyEx(gray, th5, cv.MORPH_TOPHAT, k5);
    const g = gray.data, t9 = th9.data, t5 = th5.data;
    const n = W * H;
    const white = new Uint8Array(n), thin = new Uint8Array(n);
    for (let i = 0; i < n; i++) { white[i] = t9[i] > 20 && g[i] > 120 ? 1 : 0; thin[i] = t5[i] > 8 ? 1 : 0; }
    ctx.white = white; ctx.thin = thin;
    // lines dilated 3x3 (left out of the table-top colour)
    const both = new cv.Mat(H, W, cv.CV_8U);
    const bd = both.data;
    for (let i = 0; i < n; i++) bd[i] = (white[i] || thin[i]) ? 1 : 0;
    const k3 = cv.Mat.ones(3, 3, cv.CV_8U), bothD = new cv.Mat();
    cv.dilate(both, bothD, k3);
    ctx.linesD = new Uint8Array(bothD.data);
    // edges
    const g5 = new cv.Mat(), edges = new cv.Mat();
    cv.GaussianBlur(gray, g5, new cv.Size(5, 5), 0);
    cv.Canny(g5, edges, 40, 100);
    const lines = new cv.Mat(H, W, cv.CV_8U);
    const ld = lines.data, ed = edges.data;
    for (let i = 0; i < n; i++) ld[i] = (white[i] || ed[i] > 0) ? 1 : 0;
    const lab = ctx.lab;
    const out = [];
    for (const k of LEVELS) {
      const kk = cv.Mat.ones(k, k, cv.CV_8U), wall = new cv.Mat(), free = new cv.Mat(H, W, cv.CV_8U);
      cv.dilate(lines, wall, kk);
      const wd = wall.data, fd = free.data;
      for (let i = 0; i < n; i++) fd[i] = wd[i] ? 0 : 1;
      const lb = new cv.Mat(), stats = new cv.Mat(), cen = new cv.Mat();
      const nc = cv.connectedComponentsWithStats(free, lb, stats, cen, 4, cv.CV_32S);
      const L = new Int32Array(lb.data32S);
      const S = stats.data32S, Cn = cen.data64F;
      const keep = new Int32Array(nc).fill(-1), comps = [];
      for (let i = 1; i < nc; i++) {
        const area = S[i * 5 + 4];
        if (area < 0.0012 * W * H || area > 0.25 * W * H) continue;
        keep[i] = comps.length;
        comps.push({ id: i, box: [S[i * 5], S[i * 5 + 1], S[i * 5 + 2], S[i * 5 + 3]], area,
                     s: [0, 0, 0], s2: [0, 0, 0], cx: Cn[i * 2] / W, cy: Cn[i * 2 + 1] / H });
      }
      for (let i = 0; i < n; i++) {
        const c = keep[L[i]];
        if (c < 0) continue;
        const o = comps[c];
        for (let ch = 0; ch < 3; ch++) { const v = lab[i * 3 + ch]; o.s[ch] += v; o.s2[ch] += v * v; }
      }
      for (const o of comps) {
        o.mean = o.s.map((v) => v / o.area);
        o.std = o.s2.map((v, ch) => Math.sqrt(Math.max(0, v / o.area - o.mean[ch] * o.mean[ch]))).reduce((a, b) => a + b) / 3;
      }
      out.push({ lb: L, comps });
      kk.delete(); wall.delete(); free.delete(); lb.delete(); stats.delete(); cen.delete();
    }
    [src, rgb, blur, labM, gray, th9, th5, k9, k5, both, k3, bothD, g5, edges, lines].forEach((m) => m.delete());
    return out;
  }

  function grow(ctx, seed, comps, lb) {
    const { I } = ctx;
    const W = I.W, H = I.H;
    const near = Math.max(3, Math.trunc(0.02 * W));
    const union = new cv.Mat(H, W, cv.CV_8U, new cv.Scalar(0));
    const ud = union.data;
    let [x, y, w, h] = seed.box;
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) if (lb[yy * W + xx] === seed.id) ud[yy * W + xx] = 1;
    let ub = [x, y, x + w, y + h];
    const used = new Set([seed.id]);
    const kn = cv.Mat.ones(near, near, cv.CV_8U);
    let changed = true;
    while (changed) {
      changed = false;
      let grown = null;
      for (const c of comps) {
        if (used.has(c.id) || c.std > 12 || hyp(c.mean[0] - seed.mean[0], c.mean[1] - seed.mean[1], c.mean[2] - seed.mean[2]) > 14) continue;
        const [cx, cy, cw, ch] = c.box;
        if (cx > ub[2] + near || cx + cw < ub[0] - near || cy > ub[3] + near || cy + ch < ub[1] - near) continue;
        if (grown === null) { grown = new cv.Mat(); cv.dilate(union, grown, kn); }
        const gd = grown.data;
        let touch = false;
        for (let yy = cy; yy < cy + ch && !touch; yy++) for (let xx = cx; xx < cx + cw; xx++) {
          const i = yy * W + xx;
          if (lb[i] === c.id && gd[i]) { touch = true; break; }
        }
        if (touch) {
          for (let yy = cy; yy < cy + ch; yy++) for (let xx = cx; xx < cx + cw; xx++) { const i = yy * W + xx; if (lb[i] === c.id) ud[i] = 1; }
          ub = [Math.min(ub[0], cx), Math.min(ub[1], cy), Math.max(ub[2], cx + cw), Math.max(ub[3], cy + ch)];
          used.add(c.id);
          changed = true;
          grown.delete(); grown = null;
        }
      }
      if (grown !== null) grown.delete();
    }
    kn.delete();
    return { union, used };
  }

  function quadOf(hull) {
    const peri = cv.arcLength(hull, true);
    for (const eps of linspace(0.01, 0.12, 23)) {
      const ap = new cv.Mat();
      cv.approxPolyDP(hull, ap, eps * peri, true);
      if (ap.rows === 4) {
        const d = ap.data32S, q = [[d[0], d[1]], [d[2], d[3]], [d[4], d[5]], [d[6], d[7]]];
        ap.delete();
        return q;
      }
      ap.delete();
    }
    return null;
  }

  function candidates(ctx, rgba, roi, seedsPerLevel = 8) {
    const { I } = ctx;
    const W = I.W, H = I.H;
    const lv = levels(ctx, rgba);
    const out = [];
    for (const { lb, comps } of lv) {
      let pool = comps;
      if (roi) pool = comps.filter((c) => roi[0] <= c.cx * W && c.cx * W <= roi[2] && roi[1] <= c.cy * H && c.cy * H <= roi[3]);
      pool = pool.filter((c) => c.std < 12);
      const key = (c) => -Math.sqrt(c.area) * Math.exp(-(((c.cy - 0.55) / 0.35) ** 2));
      pool = pool.map((c, i) => [key(c), i, c]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
      const done = new Set();
      for (const seed of pool.slice(0, seedsPerLevel)) {
        if (done.has(seed.id)) continue;
        const { union, used } = grow(ctx, seed, comps, lb);
        used.forEach((u) => done.add(u));
        const cnts = new cv.MatVector(), hier = new cv.Mat();
        cv.findContours(union, cnts, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_NONE);
        union.delete(); hier.delete();
        if (cnts.size() === 0) { cnts.delete(); continue; }
        const all = [];
        for (let i = 0; i < cnts.size(); i++) { const c = cnts.get(i); const d = c.data32S; for (let k = 0; k < d.length; k++) all.push(d[k]); c.delete(); }
        cnts.delete();
        const ptsM = cv.matFromArray(all.length / 2, 1, cv.CV_32SC2, all), hull = new cv.Mat();
        cv.convexHull(ptsM, hull, false, true);
        const quad = quadOf(hull);
        ptsM.delete(); hull.delete();
        if (quad === null) continue;
        const res = examine(ctx, quad);
        if (res !== null) out.push(res);
      }
    }
    return out;
  }

  function pickScore(c, W, H, roi) {
    const q = c.quad;
    let size = Math.sqrt(Math.min(1.5, (c.area / (W * H)) / 0.02));
    const xs = q.map((p) => p[0]), ys = q.map((p) => p[1]);
    const edge = (Math.min(...xs) < 3 || Math.min(...ys) < 3 || Math.max(...xs) > W - 4 || Math.max(...ys) > H - 4) ? 0.6 : 1.0;
    let where;
    if (!roi) {
      const cx = xs.reduce((a, b) => a + b) / 4 / W, cy = ys.reduce((a, b) => a + b) / 4 / H;
      where = Math.exp(-(((cy - 0.55) / 0.3) ** 2)) * Math.exp(-(((cx - 0.5) / 0.45) ** 2));
    } else {
      const pts = q.concat(c.outline);
      const x0 = Math.min(Math.max(Math.min(...pts.map((p) => p[0])), 0), W), y0 = Math.min(Math.max(Math.min(...pts.map((p) => p[1])), 0), H);
      const x1 = Math.min(Math.max(Math.max(...pts.map((p) => p[0])), 0), W), y1 = Math.min(Math.max(Math.max(...pts.map((p) => p[1])), 0), H);
      const iw = Math.max(0, Math.min(x1, roi[2]) - Math.max(x0, roi[0])), ih = Math.max(0, Math.min(y1, roi[3]) - Math.max(y0, roi[1]));
      const inter = iw * ih, uni = (x1 - x0) * (y1 - y0) + (roi[2] - roi[0]) * (roi[3] - roi[1]) - inter;
      where = inter / Math.max(uni, 1);
      size = 1.0;
    }
    return c.conf * size * edge * where;
  }

  /** rgba: ImageData of the empty-hall picture (WORK_W wide). -> table in its pixels, or null. */
  T.findTable = function (rgba, roi) {
    if (!cv) throw new Error("OpenCV is not loaded");
    const I = new Img(rgba.width, rgba.height);
    const ctx = { I };
    const cands = candidates(ctx, rgba, roi || null);
    if (!cands.length) return null;
    let best = cands[0], bs = pickScore(best, I.W, I.H, roi);
    for (const c of cands.slice(1)) { const s = pickScore(c, I.W, I.H, roi); if (s > bs) { best = c; bs = s; } }
    if (best.conf < 0.08) return null;
    const xs = best.quad.map((p) => p[0]), ys = best.quad.map((p) => p[1]);
    return { quad: best.quad, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], score: best.conf,
             outline: best.outline, net: best.net, half_hidden: best.half_hidden,
             why: { centre: best.centre, n_white: best.n_white, sides: best.sides, net: best.net_s, std: best.std },
             candidates: cands.length };
  };

  /** The table in video pixels (detect_table): corners, outline, net, box (whole pixels), score. */
  T.detect = function (bg, videoW, videoH, roi) {
    const sx = videoW / bg.width, sy = videoH / bg.height;
    const roiS = roi ? [roi[0] / sx, roi[1] / sy, roi[2] / sx, roi[3] / sy] : null;
    const res = T.findTable(bg, roiS);
    if (res === null) return { corners: null, box: null, outline: null, net: null, score: 0.0 };
    const vid = (pts) => (pts === null ? null : pts.map((p) => [p[0] * sx, p[1] * sy]));
    const [x0, y0, x1, y1] = res.box;
    return { corners: vid(res.quad), outline: vid(res.outline), net: vid(res.net),
             box: [Math.trunc(x0 * sx), Math.trunc(y0 * sy), Math.trunc(x1 * sx), Math.trunc(y1 * sy)],
             score: res.score, why: res.why };
  };

  /** Median of a list of ImageData frames, pixel by pixel (the empty-hall picture). */
  T.medianFrame = function (frames) {
    const W = frames[0].width, H = frames[0].height, n = frames.length, k = n >> 1;
    const out = new Uint8ClampedArray(W * H * 4), v = new Uint8Array(n);
    const datas = frames.map((f) => f.data);
    for (let i = 0; i < W * H * 4; i++) {
      if ((i & 3) === 3) { out[i] = 255; continue; }
      for (let j = 0; j < n; j++) v[j] = datas[j][i];
      // insertion sort of n (15) values
      for (let a = 1; a < n; a++) { const x = v[a]; let b = a - 1; while (b >= 0 && v[b] > x) { v[b + 1] = v[b]; b--; } v[b + 1] = x; }
      out[i] = n % 2 ? v[k] : (v[k - 1] + v[k]) >> 1;
    }
    return new ImageData(out, W, H);
  };

  /** Load OpenCV.js once (resolves to true when it is ready). Never resolve WITH the OpenCV module:
   * it has a then() of its own, and a promise would keep calling it. */
  let loading = null;
  T.load = function (url) {
    if (cv) return Promise.resolve(true);
    if (loading) return loading;
    loading = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = url || "lib/opencv.js";
      s.async = true;
      s.onerror = () => { loading = null; reject(new Error("Could not load OpenCV.js")); };
      s.onload = () => {
        const c = root.cv;
        if (!c) { reject(new Error("OpenCV.js did not start")); return; }
        const done = (m) => { cv = m; resolve(true); };
        if (c.Mat) done(c);
        else if (c instanceof Promise) c.then((m) => done(m && m.Mat ? m : root.cv));
        else c.onRuntimeInitialized = () => done(root.cv);
      };
      document.head.appendChild(s);
    });
    return loading;
  };
  T.ready = () => !!cv;

  root.TTTable = T;
})(typeof self !== "undefined" ? self : this);
