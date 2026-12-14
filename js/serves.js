/* TT Match phone app - serve pictures (port of the laptop's serve_paths.py).
 *
 * The serve of every point, found in the ball tracking, and per game all of a player's serves
 * drawn on top of each other - to see the serve variations (where they start, how high and how
 * far they travel, which ones won the point).
 *
 * Each serve is marked by what happened next:
 *   normal        player's colour - solid = the server won the point, dashed = lost it
 *   return_error  gold line       - the server won: the return didn't come back over the net
 *   ace           gold stars      - the server won: the serve bounced once on each side and then twice
 *                                   there or on past the end, never touched by the other player
 *                                   (only when the camera saw those bounces)
 *   fault         skulls          - the server lost: the serve itself failed (net / not on the table)
 *
 * One camera sees the ball in 2D only: the paths are as the camera sees them, not where the ball
 * bounced on the table. Serves the tracker didn't see well are left out.
 *
 * Flights here: {t: [...], x: [...], y: [...]} in ball-tracking units (geometry.ball), t in seconds.
 * Works in the page and in the analysis worker (the drawing part only in the page). */
(function (root) {
  "use strict";
  const S = {};
  const MIN_DX = 110.0, JOIN = 0.25, PAUSE = 1.5, REPLY = 1.2, MIN_YVAR = 15.0;
  S.KIND_TEXT = { normal: "", return_error: "return missed", ace: "ACE", fault: "serve fault" };
  S.KINDS = ["normal", "return_error", "ace", "fault"];

  const last = (a) => a[a.length - 1];
  const ptp = (a) => Math.max(...a) - Math.min(...a);

  /** Leave out bursts of many 'flights' starting at once (a person close to the camera). */
  S.dropCrowds = function (tracks, fps, crowd, win) {
    crowd = crowd || 10; win = win || 0.5;
    if (tracks.length <= crowd) return tracks;
    const st = tracks.map((t) => t[0][0] / fps);
    const order = st.slice().sort((a, b) => a - b);
    const bad = new Array(tracks.length).fill(false);
    for (const s of order) {
      const sel = st.map((v) => v >= s && v < s + win);
      if (sel.filter(Boolean).length > crowd) sel.forEach((b, i) => { if (b) bad[i] = true; });
    }
    return tracks.filter((t, i) => !bad[i]);
  };

  /** ball_flights tracks ([[f, x, y], ...]) -> flights {t, x, y} */
  S.flightsFromTracks = (tracks, fps) => tracks.map((tr) => ({ t: tr.map((p) => p[0] / fps), x: tr.map((p) => +p[1]), y: tr.map((p) => +p[2]) }));
  /** ball candidates [[f, x, y], ...] -> {t, x, y} */
  S.candsOf = (C, fps) => ({ t: C.map((p) => p[0] / fps), x: C.map((p) => +p[1]), y: C.map((p) => +p[2]) });

  /** Flights between t0 and t1 that cross a good part of the table, joined where the tracker split
   * one flight in two: [{t, x, y, d}], in time order (d = +1: to the right). */
  S.shots = function (flights, t0, t1) {
    const sel = flights.filter((f) => f.t[0] >= t0 - 0.05 && last(f.t) <= t1 + 0.05).sort((a, b) => a.t[0] - b.t[0]);
    const out = [];
    for (const f of sel) {
      const d = last(f.x) > f.x[0] ? 1 : -1;
      const o = out[out.length - 1];
      if (o && o.d === d && f.t[0] <= last(o.t) + JOIN && (f.x[0] - last(o.x)) * d > -40) {
        if (f.t[0] < last(o.t)) {                 // two tracks of the same moment: keep the longer one
          if (Math.abs(last(f.x) - f.x[0]) > Math.abs(last(o.x) - o.x[0])) out[out.length - 1] = { t: f.t, x: f.x, y: f.y, d };
        } else {                                  // the same flight going on after a bounce
          out[out.length - 1] = { t: o.t.concat(f.t), x: o.x.concat(f.x), y: o.y.concat(f.y), d };
        }
        continue;
      }
      out.push({ t: f.t, x: f.x, y: f.y, d });
    }
    return out.filter((s) => Math.abs(last(s.x) - s.x[0]) >= MIN_DX);
  };

  function bursts(sh) {
    const groups = [];
    let end = -1e9;
    for (const s of sh) {
      if (!groups.length || s.t[0] - end > PAUSE) groups.push([]);
      groups[groups.length - 1].push(s);
      end = Math.max(end, last(s.t));
    }
    return groups;
  }
  const fromEnd = (x0, d, zone) => (d > 0 && x0 <= zone[0]) || (d < 0 && x0 >= zone[1]);

  /** Did the ball come back towards the server soon after the serve ended? */
  S.cameBack = function (cands, tEnd, xEnd, d) {
    if (!cands) return false;
    const tt = [], far = [];
    for (let i = 0; i < cands.t.length; i++) {
      const t = cands.t[i], x = cands.x[i];
      if (t >= tEnd - 0.05 && t <= tEnd + 0.8 && Math.abs(x - xEnd) <= 160) { tt.push(t); far.push(x * d); }
    }
    if (tt.length < 3) return false;
    let i = 0;
    for (let j = 1; j < far.length; j++) if (far[j] > far[i]) i = j;
    for (let j = 0; j < tt.length; j++) if (tt[j] > tt[i] + 0.04 && tt[j] <= tt[i] + 0.5 && far[j] <= far[i] - 60) return true;
    return false;
  };

  /** Was a ball seen going the server's way again soon after tFrom (the rally went on)? */
  S.rallyWentOn = function (flights, tFrom, d, upto, minDx, behind) {
    upto = upto === undefined ? 1.5 : upto; minDx = minDx === undefined ? 40 : minDx;
    return flights.some((f) => tFrom - 0.05 <= f.t[0] && f.t[0] <= tFrom + upto && (last(f.x) - f.x[0]) * d >= minDx &&
      (behind === undefined || behind === null || (f.x[0] - behind) * d < -30));
  };

  /** The serve of the point played between t0 and t1, or null. */
  S.findServe = function (flights, t0, t1, serverDir, zone, alone, cands) {
    if (alone === undefined) alone = true;
    const groups = bursts(S.shots(flights, t0, t1));
    for (let gi = groups.length - 1; gi >= 0; gi--) {
      const grp = groups[gi];
      for (let i = 0; i < grp.length; i++) {
        const s = grp[i];
        if (s.d !== serverDir || !fromEnd(s.x[0], s.d, zone)) continue;
        if (grp.some((o) => o.d !== s.d && s.t[0] - 1.0 <= last(o.t) && last(o.t) <= s.t[0] - 0.05)) continue;
        const rest = grp.slice(i + 1);
        if (rest.some((o) => o.d !== s.d && -0.4 <= o.t[0] - last(s.t) && o.t[0] - last(s.t) <= REPLY)) {
          const ret = rest.find((o) => o.d !== s.d);
          return { t: s.t, x: s.x, y: s.y, after: rest.length, dir: s.d, ret_end: +last(ret.x), touched: true,
                   rally_on: rest.length >= 2 || S.rallyWentOn(flights, +last(ret.t), s.d) };
        }
      }
      if (grp.length >= 2) return null;
    }
    if (!alone) return null;
    for (const grp of groups) {
      const s = grp[0];
      if (s.d === serverDir && fromEnd(s.x[0], s.d, zone) && ptp(s.y) >= MIN_YVAR) {
        const te = last(s.t);
        let touched = flights.some((f) => te - 0.4 <= f.t[0] && f.t[0] <= te + REPLY &&
          (last(f.x) - f.x[0]) * s.d <= -25 && -0.4 <= f.t[0] - te && f.t[0] - te <= REPLY);
        touched = touched || S.cameBack(cands, te, last(s.x), s.d);
        const on = S.rallyWentOn(flights, te + 0.4, s.d, 2.1, 40, last(s.x));
        return { t: s.t, x: s.x, y: s.y, after: 0, dir: s.d, ret_end: null, touched: touched || on, rally_on: on };
      }
    }
    return null;
  };

  /** Where a ball path bounces (x): in the picture the ball comes down and goes up again. */
  S.bounceXs = function (x, y, minDrop) {
    minDrop = minDrop === undefined ? 3.0 : minDrop;
    const out = [];
    let lastI = -9;
    for (let i = 1; i < y.length - 1; i++) {
      const before = y.slice(Math.max(0, i - 3), i), after = y.slice(i + 1, i + 4);
      if (y[i] >= Math.max(...before) && y[i] >= Math.max(...after) && y[i] - Math.min(...before) >= minDrop &&
          y[i] - Math.min(...after) >= minDrop && i - lastI > 2) { out.push(+x[i]); lastI = i; }
    }
    return out;
  };

  function halves(sv, zone) {
    const le = zone[2], re = zone[3];
    const net = (le + re) / 2, L = Math.max(re - le, 1.0), d = sv.dir || 1;
    const farEnd = d > 0 ? re : le;
    const bx = S.bounceXs(sv.x, sv.y);
    const own = bx.filter((b) => (b - net) * d < -0.02 * L && (b - farEnd) * d > -1.05 * L);
    const other = bx.filter((b) => (b - net) * d > 0.02 * L && (b - farEnd) * d < 0.03 * L);
    return [own, other, (last(sv.x) - farEnd) * d / L];
  }

  S.aceSeen = function (sv, zone) {
    if (sv.touched || zone.length < 4 || S.bounceXs(sv.x, sv.y).length < 2) return false;
    const [own, other, past] = halves(sv, zone);
    return own.length > 0 && other.length > 0 && (other.length >= 2 || past >= 0.08);
  };

  S.faultSeen = function (sv, zone) {
    if (zone.length < 4 || sv.touched) return false;
    const [, other, past] = halves(sv, zone);
    if (other.length) return false;
    if (past >= 0.08) return true;
    const le = zone[2], re = zone[3], net = (le + re) / 2, L = Math.max(re - le, 1.0);
    const x = sv.x, y = sv.y, n = x.length;
    if (n >= 4 && Math.abs(x[n - 1] - net) < 0.06 * L) {
      const dx = Math.abs(x[n - 1] - x[n - 4]), dy = y[n - 1] - y[n - 4];
      return dy > 2 * dx;
    }
    return false;
  };

  S.kindOf = function (sv, won, zone) {
    if (sv.rally_on) return "normal";
    if (sv.after === 0) {
      if (won) return S.aceSeen(sv, zone) ? "ace" : "return_error";
      return S.faultSeen(sv, zone) ? "fault" : "normal";
    }
    if (sv.after === 1 && won && sv.ret_end !== null && sv.ret_end !== undefined && zone.length >= 4) {
      const le = zone[2], re = zone[3], net = (le + re) / 2, L = re - le;
      if ((sv.ret_end - net) * -sv.dir < 0.15 * L) return "return_error";
    }
    return "normal";
  };

  /** For each game, what the clearly seen serves say: {game: [swap, stay]}. */
  S.endsStory = function (points, flights, zone) {
    const votes = {};
    for (const pt of points) {
      const same = S.findServe(flights, pt.t0, pt.t1, pt.dir, zone, false) !== null;
      const other = S.findServe(flights, pt.t0, pt.t1, -pt.dir, zone, false) !== null;
      if (!votes[pt.game]) votes[pt.game] = [[0, 0], [0, 0]];
      const v = votes[pt.game][pt.post ? 1 : 0];
      if (same !== other) v[same ? 0 : 1]++;
    }
    const out = {};
    for (const g of Object.keys(votes)) {
      const [pre, post] = votes[g];
      let best = [false, false];
      for (const [sw, st] of [[true, false], [false, true], [true, true]]) {
        if (st && !(post[0] + post[1])) continue;
        const pro = (sw ? pre[1] : pre[0]) + (sw !== st ? post[1] : post[0]);
        const con = (sw ? pre[0] : pre[1]) + (sw !== st ? post[0] : post[1]);
        const bPro = (best[0] ? pre[1] : pre[0]) + (best[0] !== best[1] ? post[1] : post[0]);
        if (con < (pre[1] + post[1]) && pro >= 3 && pro >= 2 * con + 1 && pro > bPro) best = [sw, st];
      }
      out[g] = best;
    }
    return out;
  };

  /** points: [{game, server, dir, won_by_server, score, t0, t1, post, stayed, k}] one per point
   * -> {game: {players: {0: [serves, served], 1: [...]}, swapped, stayed, first}} */
  S.gameServes = function (points, flights, zone, cands) {
    const story = S.endsStory(points, flights, zone);
    const out = {};
    for (let pt of points) {
      const g = pt.game;
      const [sw, st] = story[g] || [false, false];
      if (sw) pt = Object.assign({}, pt, { server: 1 - pt.server, dir: -pt.dir, won_by_server: !pt.won_by_server });
      if (st && pt.post) pt = Object.assign({}, pt, { dir: -pt.dir });
      if (!out[g]) out[g] = { players: { 0: [[], 0], 1: [[], 0] }, swapped: sw, stayed: st, first: pt.server };
      const gd = out[g];
      if (pt.stayed) gd.stayed = gd.stayed || !!pt.post;
      const [lst, served] = gd.players[pt.server];
      const sv = S.findServe(flights, pt.t0, pt.t1, pt.dir, zone, true, cands);
      if (sv !== null) {
        const won = pt.won_by_server;
        Object.assign(sv, { won, score: pt.score, kind: S.kindOf(sv, won, zone), point: [pt.t0, pt.t1], k: pt.k });
        lst.push(sv);
      }
      gd.players[pt.server] = [lst, served + 1];
    }
    return out;
  };

  /** Your own markings (changed by hand) put back on freshly found serves. marks: [{t, kind}] */
  S.keepMarks = function (data, marks) {
    if (!marks || !marks.length) return data;
    for (const gd of Object.values(data)) for (const [lst] of Object.values(gd.players)) for (const sv of lst) {
      const m = marks.find((o) => Math.abs(o.t - sv.t[0]) < 0.5);
      if (m) { sv.kind = m.kind; sv.by_you = true; }
    }
    return data;
  };

  /** (left x limit for a serve from the left, right limit for one from the right, left end, right end) */
  S.serveZone = function (corners, ball, part) {
    part = part === undefined ? 0.55 : part;
    const xs = corners.map((c) => (c[0] - ball.bx0) * ball.W / ball.cw).sort((a, b) => a - b);
    const le = (xs[0] + xs[1]) / 2, re = (xs[2] + xs[3]) / 2, L = re - le;
    return [le + part * L, re - part * L, le, re];
  };

  S.titleOf = (g) => `Serves in game ${g}`;

  // ------------------------------------------------------------------ drawing (page only)
  const BLUE_RED = ["#1565c0", "#c62828"], GOLD = "#ecb214", DARK = "#2d2d2d";
  S.BLUE_RED = BLUE_RED; S.GOLD = GOLD;

  function along(pts, every) {
    const out = [];
    let carry = every * 0.6;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [px, py] = pts[i], [qx, qy] = pts[i + 1];
      const L = Math.hypot(qx - px, qy - py);
      let pos = carry;
      while (pos < L) { out.push([px + (qx - px) * pos / L, py + (qy - py) * pos / L]); pos += every; }
      carry = pos - L;
    }
    return out;
  }
  function poly(g, pts, colour, width, dash) {
    g.save();
    g.strokeStyle = colour; g.lineWidth = width; g.lineJoin = "round"; g.lineCap = dash ? "butt" : "round";
    if (dash) g.setLineDash(dash);
    g.beginPath();
    pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.stroke();
    g.restore();
  }
  S.star = function (g, cx, cy, r) {
    g.save();
    g.beginPath();
    for (let k = 0; k < 10; k++) {
      const a = -Math.PI / 2 + k * Math.PI / 5, rr = k % 2 === 0 ? r : r * 0.45;
      const x = cx + rr * Math.cos(a), y = cy + rr * Math.sin(a);
      k ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.closePath();
    g.fillStyle = GOLD; g.fill();
    g.strokeStyle = DARK; g.lineWidth = Math.max(1, r / 12); g.stroke();
    g.restore();
  };
  S.skull = function (g, cx, cy, r) {
    const P = (px, py) => [cx + px * r, cy + py * r];
    const bone = "#f5f2ee", ink = "#191919";
    g.save();
    const head = (grow, col) => {
      g.fillStyle = col;
      g.beginPath();
      const [hx, hy] = P(0, -0.18);
      g.ellipse(hx, hy, r * 0.82 + grow, r * 0.74 + grow, 0, 0, Math.PI * 2);
      g.fill();
      const jaw = [P(-0.46, 0.25), P(0.46, 0.25), P(0.40, 0.88), P(-0.40, 0.88)];
      g.beginPath();
      g.moveTo(jaw[0][0] - grow, jaw[0][1]); g.lineTo(jaw[1][0] + grow, jaw[1][1]);
      g.lineTo(jaw[2][0] + grow, jaw[2][1] + grow); g.lineTo(jaw[3][0] - grow, jaw[3][1] + grow);
      g.closePath(); g.fill();
    };
    head(Math.max(1.2, r * 0.14), ink);
    head(0, bone);
    g.fillStyle = ink;
    for (const sx of [-0.34, 0.34]) { const [ex, ey] = P(sx, -0.12); g.beginPath(); g.ellipse(ex, ey, r * 0.25, r * 0.29, 0, 0, Math.PI * 2); g.fill(); }
    const n = [P(0, 0.16), P(-0.12, 0.38), P(0.12, 0.38)];
    g.beginPath(); g.moveTo(...n[0]); g.lineTo(...n[1]); g.lineTo(...n[2]); g.closePath(); g.fill();
    g.strokeStyle = ink; g.lineWidth = Math.max(1, r / 11);
    for (const sx of [-0.2, 0, 0.2]) { g.beginPath(); g.moveTo(...P(sx, 0.55)); g.lineTo(...P(sx, 0.86)); g.stroke(); }
    g.restore();
  };

  /** One serve path (pts in canvas pixels). u = size unit (1 = the laptop picture's sizes). */
  S.drawServe = function (g, pts, col, sv, number, bold, u) {
    const kind = sv.kind || "normal", w = bold ? 2 : 0;
    const U = (v) => v * u;
    const dash = [U(14), U(10)];
    if (kind === "return_error") {
      poly(g, pts, DARK, U(8 + w)); poly(g, pts, GOLD, U(5 + w));
    } else if (kind === "ace") {
      poly(g, pts, DARK, U(5 + w)); poly(g, pts, GOLD, U(3 + w));
      for (const [x, y] of along(pts, U(46))) S.star(g, x, y, U(12 + w));
    } else if (kind === "fault") {
      poly(g, pts, "#fff", U(7 + w), dash); poly(g, pts, col, U(3 + w), dash);
      for (const [x, y] of along(pts, U(52))) S.skull(g, x, y, U(11 + w));
    } else if (sv.won) {
      poly(g, pts, "#fff", U(7 + w)); poly(g, pts, col, U(3 + w));
    } else {
      poly(g, pts, "#fff", U(7 + w), dash); poly(g, pts, col, U(3 + w), dash);
    }
    g.save();
    g.fillStyle = col; g.beginPath(); g.arc(pts[0][0], pts[0][1], U(5 + w), 0, Math.PI * 2); g.fill();
    const [ex, ey] = pts[pts.length - 1];
    g.fillStyle = "#fff"; g.beginPath(); g.arc(ex, ey, U(11 + w), 0, Math.PI * 2); g.fill();
    g.strokeStyle = kind === "return_error" || kind === "ace" ? GOLD : col; g.lineWidth = U(2); g.stroke();
    g.fillStyle = col; g.font = `bold ${Math.round(U(13 + w))}px system-ui, sans-serif`; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(String(number), ex, ey + U(0.5));
    g.restore();
  };

  /** The table picture cropped around the ball-tracking area, paler, at width Wpx.
   * bg: canvas/ImageBitmap of the empty table (any size, same view as the video). */
  S.panelBase = function (bg, ball, video, Wpx) {
    const s = bg.width / video.w;
    const mx = 0.04 * ball.cw, my = 0.08 * ball.ch;
    const x0 = Math.max(0, Math.floor((ball.bx0 - mx) * s)), y0 = Math.max(0, Math.floor((ball.by0 - my) * s));
    const x1 = Math.min(bg.width, Math.floor((ball.bx0 + ball.cw + mx) * s)), y1 = Math.min(bg.height, Math.floor((ball.by0 + ball.ch + my) * s));
    const k = Wpx / (x1 - x0), H = Math.round((y1 - y0) * k);
    const c = document.createElement("canvas"); c.width = Wpx; c.height = H;
    const g = c.getContext("2d");
    g.imageSmoothingQuality = "high";
    g.drawImage(bg, x0, y0, x1 - x0, y1 - y0, 0, 0, Wpx, H);
    g.fillStyle = "rgba(235,235,235,0.45)"; g.fillRect(0, 0, Wpx, H);
    const toPanel = (x, y) => [((ball.bx0 + x * ball.cw / ball.W) * s - x0) * k, ((ball.by0 + y * ball.ch / ball.H) * s - y0) * k];
    return { canvas: c, toPanel, W: Wpx, H };
  };

  /** All of one player's serves of a game on the table picture. highlight = index of a serve to show
   * on its own (the others pale). -> {canvas, hits: [[i, pts]]} */
  S.drawPanel = function (base, lst, p, u, highlight) {
    const c = document.createElement("canvas"); c.width = base.W; c.height = base.H;
    const g = c.getContext("2d");
    g.drawImage(base.canvas, 0, 0);
    const col = BLUE_RED[p], hits = [];
    const paths = lst.map((sv) => sv.x.map((x, j) => base.toPanel(x, sv.y[j])));
    if (highlight !== null && highlight !== undefined) g.globalAlpha = 0.3;
    lst.forEach((sv, i) => {
      if (paths[i].length < 2) return;
      hits.push([i, paths[i]]);
      if (i !== highlight) S.drawServe(g, paths[i], col, sv, i + 1, false, u);
    });
    g.globalAlpha = 1;
    if (highlight !== null && highlight !== undefined && paths[highlight] && paths[highlight].length >= 2)
      S.drawServe(g, paths[highlight], col, lst[highlight], highlight + 1, true, u);
    return { canvas: c, hits };
  };

  /** The serve nearest to (x, y) in a panel, within reach px -> index or -1 */
  S.hitTest = function (hits, x, y, reach) {
    let best = -1, bd = reach;
    for (const [i, pts] of hits) {
      for (let j = 0; j + 1 < pts.length; j++) {
        const [ax, ay] = pts[j], [bx, by] = pts[j + 1];
        const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
        const t = L2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2)) : 0;
        const d = Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
        if (d < bd) { bd = d; best = i; }
      }
    }
    return best;
  };

  S.notes = function (game, names) {
    const n = [];
    if (game.swapped) n.push(`In this game ${names[game.first]} served first (the rules say the other player): the pictures show who really served.`);
    if (game.stayed) n.push("The players did not change ends at 5 points (seen on the serves): the pictures show who really served.");
    return n;
  };
  S.items = (lst) => lst.map((sv, i) => {
    const extra = S.KIND_TEXT[sv.kind || "normal"];
    return `${i + 1}: ${sv.score} ${sv.won ? "won" : "lost"}` + (extra ? ` (${extra})` : "");
  });

  /** The whole picture of a game as one image (to save or send), like the laptop's. */
  S.picture = function (bg, ball, video, game, names, title) {
    const PW = 1000, base = S.panelBase(bg, ball, video, PW);
    const font = (px, bold) => `${bold ? "bold " : ""}${px}px system-ui, sans-serif`;
    const wrap = (items, maxW, g) => {
      const lines = [];
      let cur = "";
      for (const it of items) {
        const t = cur ? cur + "    " + it : it;
        if (cur && g.measureText(t).width > maxW) { lines.push(cur); cur = it; } else cur = t;
      }
      if (cur) lines.push(cur);
      return lines;
    };
    const meas = document.createElement("canvas").getContext("2d");
    meas.font = font(17);
    const notes = S.notes(game, names);
    const blocks = [];
    blocks.push({ h: 52 + 26 * notes.length, draw: (g, y) => {
      g.fillStyle = "#141414"; g.font = font(28, true); g.fillText(title, 16, y + 36);
      g.fillStyle = "#be6e00"; g.font = font(15);
      notes.forEach((t, i) => g.fillText(t, 16, y + 64 + 26 * i));
    } });
    for (const p of [0, 1]) {
      const [lst, served] = game.players[p];
      const col = BLUE_RED[p];
      blocks.push({ h: 96, draw: (g, y) => {
        g.fillStyle = col; g.fillRect(0, y, 8, 96);
        g.font = font(23, true); g.fillText(`${names[p]}  -  ${lst.length} of ${served} serves found`, 18, y + 30);
        S.legend(g, 18, y + 58, col, 1, font(16));
        g.fillStyle = "#6e6e6e"; g.font = font(14);
        g.fillText("dot = where the serve was hit,  numbered circle = where the camera lost the ball", 18, y + 88);
      } });
      const panel = S.drawPanel(base, lst, p, 1, null);
      blocks.push({ h: base.H, draw: (g, y) => g.drawImage(panel.canvas, 0, y) });
      const lines = wrap(S.items(lst), PW - 36, meas);
      if (!lines.length) lines.push("no serve found");
      blocks.push({ h: 14 + 24 * lines.length, draw: (g, y) => {
        g.fillStyle = "#3c3c3c"; g.font = font(17);
        lines.forEach((t, j) => g.fillText(t, 18, y + 24 + 24 * j));
      } });
      blocks.push({ h: 14, draw: () => {} });
    }
    blocks.push({ h: 40, draw: (g, y) => {
      g.fillStyle = "#6e6e6e"; g.font = font(15);
      g.fillText("Paths as the camera sees them (one camera): height and length of each serve, not where it bounced.", 16, y + 25);
    } });
    const H = blocks.reduce((s, b) => s + b.h, 0);
    const c = document.createElement("canvas"); c.width = PW; c.height = H;
    const g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, PW, H);
    g.textBaseline = "alphabetic";
    let y = 0;
    for (const b of blocks) { g.save(); b.draw(g, y); g.restore(); y += b.h; }
    return c;
  };

  /** One marking's sample (34 units long) starting at (x, y): line, dash, gold, star or skull */
  S.symbol = function (g, what, x, y, col, u) {
    const pts = [[x, y], [x + 34 * u, y]];
    if (what === "line") poly(g, pts, col, 3 * u);
    else if (what === "dash") poly(g, pts, col, 3 * u, [10 * u, 6 * u]);
    else if (what === "gold") { poly(g, pts, DARK, 8 * u); poly(g, pts, GOLD, 5 * u); }
    else if (what === "star") { poly(g, pts, GOLD, 3 * u); S.star(g, x + 17 * u, y, 10 * u); }
    else { poly(g, pts, col, 3 * u, [10 * u, 6 * u]); S.skull(g, x + 17 * u, y - u, 10 * u); }
  };

  /** Key to the markings, drawn with the real symbols, from (x, y) -> width used */
  S.legend = function (g, x, y, col, u, fontCss) {
    const x0 = x;
    g.save();
    g.font = fontCss;
    g.textBaseline = "middle";
    for (const [label, what] of [["won", "line"], ["lost", "dash"], ["won - return missed", "gold"], ["ACE - not touched", "star"], ["serve fault", "skull"]]) {
      S.symbol(g, what, x, y, col, u);
      g.fillStyle = "#464646";
      g.fillText(label, x + 42 * u, y + 1);
      x += 42 * u + g.measureText(label).width + 24 * u;
    }
    g.restore();
    return x - x0;
  };

  root.TTServes = S;
})(typeof self !== "undefined" ? self : this);
