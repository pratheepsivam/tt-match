/* TT Match phone app - table tennis scoring (ITTF Laws 2.11-2.15) and the match report.
 * A port of the laptop app's scoring.py and match_report.py (same rules, same numbers).
 *  - A game: first to 11; from 10-10, first to lead by 2.  A match: best of 5 or 7.
 *  - Service changes every 2 points; from 10-10 every point. The first server of a game receives
 *    first in the next one. Players change ends after each game, and at 5 points in the deciding game.
 *  - The state is always worked out by replaying the points, so undo = remove the last point.
 */
(function (root) {
  "use strict";
  const S = {};

  S.newSetup = (o) => Object.assign({ names: ["Player 1", "Player 2"], best_of: 5, games: [0, 0], points: [0, 0],
    first_server: 0, left_at_game_start: 0, done_games: [], swapped: [], stayed: [] }, o || {});

  const gameWon = (a, b) => (a >= 11 || b >= 11) && Math.abs(a - b) >= 2;
  S.gameWon = gameWon;
  const serverInGame = (first, a, b) => { const n = a + b, turns = n < 20 ? Math.floor(n / 2) : 10 + (n - 20); return turns % 2 === 0 ? first : 1 - first; };

  class Match {
    constructor(setup, history) { this.setup = S.newSetup(setup); this.history = (history || []).slice(); }
    get need() { return Math.floor(this.setup.best_of / 2) + 1; }
    /** The scoreboard after the first `upto` points (all if undefined). justScored: show a just-won
     * game's final score with a GAME tag instead of 0-0 in the next game. */
    view(upto, justScored) {
      const s = this.setup;
      const hist = upto === undefined || upto === null ? this.history : this.history.slice(0, upto);
      const g = s.games.slice();
      let [a, b] = s.points;
      let first = s.first_server, left0 = s.left_at_game_start;
      let gameIdx = g[0] + g[1];
      const done = s.done_games.map((x) => x.slice());
      let winner = null, ended = null;
      for (let i = 0; i < hist.length; i++) {
        if (hist[i] === 0) a++; else b++;
        if (gameWon(a, b)) {
          const w = a > b ? 0 : 1;
          g[w]++;
          done.push([a, b]);
          if (g[w] >= this.need) { winner = w; break; }
          if (justScored && i === hist.length - 1) { ended = w; break; }
          a = b = 0;
          first = 1 - first;
          left0 = 1 - left0;
          gameIdx++;
        }
      }
      const deciding = gameIdx === s.best_of - 1;
      const stayed = (s.stayed || []).includes(gameIdx + 1);
      const left = deciding && Math.max(a, b) >= 5 && !stayed ? 1 - left0 : left0;
      const base = { names: s.names, best_of: s.best_of, game_no: gameIdx + 1, games: g, points: [a, b], left, deciding };
      if (winner !== null || ended !== null) {
        const w = winner !== null ? winner : ended;
        return Object.assign(base, { done_games: done.slice(0, -1), server: null, tag: winner !== null ? "MATCH" : "GAME",
                                     tag_player: w, winner });
      }
      let server = serverInGame(first, a, b);
      if ((s.swapped || []).includes(gameIdx + 1)) server = 1 - server;
      let tag = "", tp = null;
      [[a, b], [b, a]].forEach(([mine, theirs], p) => {
        if (mine >= 10 && mine > theirs) { tp = p; tag = g[p] === this.need - 1 ? "MATCH POINT" : "GAME POINT"; }
      });
      if (!tag && a === b && a >= 10) tag = "DEUCE";
      return Object.assign(base, { done_games: done, server, tag, tag_player: tp, winner: null });
    }
    add(p) { if (this.view().winner === null) { this.history.push(p); return true; } return false; }
    undo() { this.history.pop(); }
    over() { return this.view().winner !== null; }
    toJSON() { return { setup: this.setup, history: this.history }; }
    static fromJSON(d) { return new Match(d.setup, d.history); }
  }
  S.Match = Match;

  /** fit_ends: which story fits the serves seen for one game best -> [swap, stay] */
  S.fitEnds = function (pre, post, needSwap = 2, needStay = 4) {
    const score = (sw, st) => {
      const [a, d] = sw ? [pre[1], pre[0]] : [pre[0], pre[1]];
      const [b, e] = sw !== st ? [post[1], post[0]] : [post[0], post[1]];
      return a + b - d - e;
    };
    const base = score(false, false);
    let best = [false, false];
    for (const h of [[true, false], [false, true], [true, true]]) {
      const need = h[1] ? needStay : needSwap;
      if (score(...h) - base >= need && score(...h) > score(...best)) best = h;
    }
    return best;
  };

  /** fit_serves: make the serve dot (and the ends) follow the serves seen on the video.
   * seen = {k: end the k-th point was served from (0 = left of the picture, 1 = right)}. */
  S.fitServes = function (setup, history, seen) {
    const hist = history.slice();
    const tally = (st) => {
      const m = new Match(st, hist), out = {};
      for (const [ks, e] of Object.entries(seen)) {
        const k = +ks;
        if (k > hist.length || (e !== 0 && e !== 1)) continue;
        const v = m.view(k);
        if (v.server === null) continue;
        const p = e === 0 ? v.left : 1 - v.left;
        const part = v.deciding && Math.max(...v.points) >= 5 ? 1 : 0;
        if (!out[v.game_no]) out[v.game_no] = [[0, 0], [0, 0]];
        out[v.game_no][part][p === v.server ? 0 : 1]++;
      }
      return out;
    };
    let base = Object.assign({}, setup, { swapped: [], stayed: (setup.stayed || []).slice() });
    const g0 = new Match(base, []).view().game_no;
    const T0 = tally(base);
    if (T0[g0]) {
      const [sw, tog] = S.fitEnds(...T0[g0]);
      const stayed = new Set(base.stayed);
      if (tog) { if (stayed.has(g0)) stayed.delete(g0); else stayed.add(g0); }
      base = Object.assign({}, base, { first_server: sw ? 1 - base.first_server : base.first_server, stayed: [...stayed].sort((x, y) => x - y) });
    }
    const swapped = [], stayed = new Set(base.stayed);
    for (const [gs, parts] of Object.entries(tally(base))) {
      const g = +gs;
      if (g === g0) continue;
      const [sw, tog] = S.fitEnds(...parts);
      if (sw) swapped.push(g);
      if (tog) { if (stayed.has(g)) stayed.delete(g); else stayed.add(g); }
    }
    return Object.assign({}, base, { swapped: swapped.sort((x, y) => x - y), stayed: [...stayed].sort((x, y) => x - y) });
  };

  S.scoreLine = function (v) {
    const [n0, n1] = v.names;
    if (v.winner !== null) {
      const games = v.done_games.concat([v.points]).map(([a, b]) => `${a}-${b}`).join(", ");
      return `${v.names[v.winner]} wins ${Math.max(...v.games)}-${Math.min(...v.games)}` + (games ? `  (${games})` : "");
    }
    let t = `${n0} ${v.games[0]}-${v.games[1]} ${n1}, game ${v.game_no}: ${v.points[0]}-${v.points[1]}`;
    if (v.tag === "GAME") t += `  - game to ${v.names[v.tag_player]}`;
    else if (v.tag) t += `  ${v.tag}` + (v.tag_player !== null && v.tag !== "DEUCE" ? ` (${v.names[v.tag_player]})` : "");
    return t;
  };

  // ================================================================== match report (match_report.py)
  const FIRST_K = 4, LINE = 78;
  S.FIRST_K = FIRST_K;

  S.pointRows = function (match, refs) {
    return match.history.map((w, k) => {
      const v = match.view(k);
      return { k, game: v.game_no, winner: w, server: v.server, score: v.points.slice(), ref: refs && k < refs.length ? refs[k] : null };
    });
  };
  const after = (r) => { const [a, b] = r.score; return r.winner === 0 ? [a + 1, b] : [a, b + 1]; };
  S.after = after;
  S.byGame = function (rows) { const g = new Map(); for (const r of rows) { if (!g.has(r.game)) g.set(r.game, []); g.get(r.game).push(r); } return g; };

  S.stats = function (rows) {
    const R = { n: rows.length };
    for (const p of [0, 1]) {
      const serve = rows.filter((r) => r.server === p), recv = rows.filter((r) => r.server === 1 - p);
      R[p] = { won: rows.filter((r) => r.winner === p).length,
               serve: [serve.filter((r) => r.winner === p).length, serve.length],
               recv: [recv.filter((r) => r.winner === p).length, recv.length],
               run: [0, null, null, null], lead: 0, start: [0, 0], bounce: [0, 0], turns: [0, 0, 0] };
    }
    for (const [g, gr] of S.byGame(rows)) {
      let curP = null, curN = 0, start = null;
      for (const r of gr) {
        const aft = after(r);
        if (r.winner === curP) curN++; else { curP = r.winner; curN = 1; start = r.score; }
        if (curN > R[curP].run[0]) R[curP].run = [curN, start, aft, g];
        for (const p of [0, 1]) R[p].lead = Math.max(R[p].lead, aft[p] - aft[1 - p]);
      }
      if (gr[0].score[0] === 0 && gr[0].score[1] === 0) {
        for (const r of gr.slice(0, FIRST_K)) for (const p of [0, 1]) { R[p].start[1]++; R[p].start[0] += r.winner === p ? 1 : 0; }
      }
      for (let i = 0; i + 1 < gr.length; i++) {
        const x = gr[i], y = gr[i + 1];
        const lo = 1 - x.winner;
        R[lo].bounce[1]++; R[lo].bounce[0] += y.winner === lo ? 1 : 0;
        const n = x.score[0] + x.score[1];
        if (n < 20 && n % 2 === 0 && y.score[0] + y.score[1] === n + 1 && y.server === x.server) {
          const won = (x.winner === x.server ? 1 : 0) + (y.winner === x.server ? 1 : 0);
          R[x.server].turns[2 - won]++;
        }
      }
    }
    return R;
  };

  S.insights = function (R, names, limit = 3) {
    const c = [];
    for (const p of [0, 1]) {
      const o = 1 - p;
      let [w, n] = R[p].serve;
      if (n >= 4 && w / n >= 0.7) c.push([(w / n - 0.5) * n, `${names[p]}'s serve is winning: ${names[p]} won ${w} of ${n} points on own serve.`]);
      else if (n >= 4 && w / n <= 0.3) c.push([(0.5 - w / n) * n, `${names[o]} is beating ${names[p]}'s serve: ${names[p]} won only ${w} of ${n} points on own serve. Try other serves.`]);
      const [k, s0, s1] = R[p].run;
      if (k >= 4) c.push([k * 0.6, `${names[p]} won ${k} points in a row (from ${s0[0]}-${s0[1]} to ${s1[0]}-${s1[1]}).`]);
      [w, n] = R[p].start;
      if (n >= FIRST_K && w / n <= 0.25) c.push([(0.5 - w / n) * n * 0.8, `${names[p]} lost the start: won ${w} of the first ${n} points. Plan the first serves and receives of the next game.`]);
      [w, n] = R[p].bounce;
      if (n >= 6 && w / n <= 0.25) c.push([(0.5 - w / n) * n * 0.4, `After losing a point, ${names[p]} won the next one only ${w} of ${n} times. Take a moment to reset between points.`]);
    }
    c.sort((x, y) => y[0] - x[0]);
    return c.slice(0, limit).map((x) => x[1]);
  };

  // round half to even, like the laptop app (62.5% -> 62%)
  const rnd = (x) => { const f = Math.floor(x); return Math.abs(x - f - 0.5) < 1e-9 ? (f % 2 === 0 ? f : f + 1) : Math.round(x); };
  const pct = ([w, n]) => (n ? `${w}/${n} ${rnd(100 * w / n)}%` : "-");
  const of = ([w, n]) => (n ? `${w} of ${n} (${rnd(100 * w / n)}%)` : "none");
  S.pct = pct; S.of = of;
  S.shortNames = function (names) {
    const s = names.map((n) => (n.trim().split(/\s+/)[0] || n));
    return s[0].toLowerCase() === s[1].toLowerCase() ? names.slice() : s;
  };
  const pad = (s, w) => { s = String(s); return s.length >= w ? s : s + " ".repeat(w - s.length); };
  const padL = (s, w) => { s = String(s); return s.length >= w ? s : " ".repeat(w - s.length) + s; };

  /** The whole match report as text. where = [[time, place], ...] per point (optional). */
  S.reportText = function (match, head, where, whereCols, whereNotes, lets) {
    head = head || []; whereCols = whereCols || ["", ""]; whereNotes = whereNotes || []; lets = lets || 0;
    const names = match.setup.names, sh = S.shortNames(names);
    let let_ = sh.map((s) => (s[0] || "?").toUpperCase());
    if (let_[0] === let_[1]) let_ = ["1", "2"];
    const rows = S.pointRows(match, where);
    const swapped = new Set(match.setup.swapped || []);
    const games = S.byGame(rows);
    const G = new Map([...games].map(([g, gr]) => [g, S.stats(gr)]));
    const M = S.stats(rows);
    const fin = match.view();
    const W = Math.max(10, Math.max(...names.map((n) => n.length)) + 2);
    let L = [`MATCH REPORT  -  ${names[0]} vs ${names[1]}`, "=".repeat(LINE)].concat(head);
    L.push((fin.winner !== null ? "Result  : " : "Score at the end: ") + S.scoreLine(fin));
    L.push(`Made from the points you tapped: ${M.n} points` + (lets ? ` (+${lets} let${lets !== 1 ? "s" : ""}).` : "."));
    L.push("Every number below comes from who won each point and who served, so it is exact.");
    for (const g of [...swapped].sort((a, b) => a - b)) if (games.has(g)) {
      L.push(`Serve order: in game ${g} the players served in the other order than the rules say - the video shows ${names[games.get(g)[0].server]} serving first. The serve numbers use who really served.`);
    }
    for (const g of (match.setup.stayed || []).slice().sort((a, b) => a - b)) if (games.has(g)) {
      L.push(`Ends: in game ${g} the players did not change ends at 5 points (seen on the video) - the serve numbers use who really served.`);
    }
    L.push("");
    if (!rows.length) return L.concat(["No points were scored."]).join("\n") + "\n";
    const s = [];
    s.push(`Points won: ${sh[0]} ${M[0].won}, ${sh[1]} ${M[1].won} (of ${M.n}).`);
    s.push(`Points won on own serve: ${sh[0]} ${of(M[0].serve)}, ${sh[1]} ${of(M[1].serve)}.`);
    s.push(`Points won on the other player's serve: ${sh[0]} ${of(M[0].recv)}, ${sh[1]} ${of(M[1].recv)}.`);
    if (M[0].start[1]) s.push(`Start of each game (first ${FIRST_K} points): ${sh[0]} won ${of(M[0].start)}, ${sh[1]} ${of(M[1].start)}.`);
    const runs = [0, 1].map((p) => { const [k, s0, s1, g] = M[p].run; return `${sh[p]} ${k}` + (k >= 2 ? ` (game ${g}, from ${s0[0]}-${s0[1]} to ${s1[0]}-${s1[1]})` : ""); });
    s.push("Most points in a row: " + runs.join("; ") + ".");
    if (M[0].bounce[1] || M[1].bounce[1]) s.push(`After losing a point, won the next one: ${sh[0]} ${of(M[0].bounce)}, ${sh[1]} ${of(M[1].bounce)}.`);
    const t0 = M[0].turns, t1 = M[1].turns, sum = (a) => a[0] + a[1] + a[2];
    if (sum(t0) || sum(t1)) s.push(`Turns of serve where both points were lost: ${sh[0]} ${t0[2]} of ${sum(t0)}, ${sh[1]} ${t1[2]} of ${sum(t1)}.`);
    for (const p of [0, 1]) if (M[p].lead === 0) s.push(`${sh[p]} never led in a game.`);
    L = L.concat(["THE MATCH IN A FEW LINES"], s.map((x) => `  - ${x}`), [""]);
    const cols = [...games.keys()].map((g) => `Game ${g}`).concat(games.size > 1 ? ["Match"] : []);
    const SS = [...games.keys()].map((g) => G.get(g)).concat(games.size > 1 ? [M] : []);
    const cw = 14;
    const table = (title, fn) => {
      const o = [title, " ".repeat(W + 2) + cols.map((c) => pad(c, cw)).join("")];
      for (const p of [0, 1]) o.push(`  ${pad(names[p], W)}` + SS.map((x) => pad(fn(x, p), cw)).join(""));
      return o.concat([""]);
    };
    L = L.concat(["THE NUMBERS", "-".repeat(LINE)]);
    L = L.concat(table("Points won", (x, p) => String(x[p].won)));
    L = L.concat(table("Points won on OWN serve", (x, p) => pct(x[p].serve)));
    L = L.concat(table("Points won on the OTHER player's serve (receive)", (x, p) => pct(x[p].recv)));
    L = L.concat(table("Turns of serve (2 serves each): won both / one each / lost both", (x, p) => x[p].turns.join("/")));
    if (M[0].start[1]) L = L.concat(table(`Start of the game: points won of the first ${FIRST_K}`, (x, p) => pct(x[p].start)));
    L = L.concat(table("Bouncing back: after losing a point, won the next one", (x, p) => pct(x[p].bounce)));
    L = L.concat(table("Most points in a row", (x, p) => String(x[p].run[0])));
    L = L.concat(table("Biggest lead in a game", (x, p) => String(x[p].lead)));
    L = L.concat(["GAME BY GAME", "-".repeat(LINE), `  (${let_[0]} = ${names[0]}, ${let_[1]} = ${names[1]})`, ""]);
    for (const [g, gr] of games) {
      const [fa, fb] = after(gr[gr.length - 1]);
      let title;
      if (gameWon(fa, fb)) { const w = fa > fb ? 0 : 1; title = `GAME ${g}:  ${names[w]} ${Math.max(fa, fb)}-${Math.min(fa, fb)}`; }
      else title = `GAME ${g}:  ${fa}-${fb}  (not finished when the scoring ended)`;
      const [a0, b0] = gr[0].score;
      if (a0 || b0) title += `   (scoring began at ${a0}-${b0})`;
      L.push(title);
      L.push(`  ${!a0 && !b0 ? "First server" : "Serving when the scoring began"}: ${sh[gr[0].server]}` +
             (swapped.has(g) ? ` (seen on the video; by the rules it was ${sh[1 - gr[0].server]})` : "") +
             `.   On the left of the picture at the start: ${sh[match.view(gr[0].k).left]}.`);
      const flow = gr.map((r) => after(r).join("-"));
      L.push(`  Score after each point (${sh[0]} first):`);
      for (let i = 0; i < flow.length; i += 12) L.push("    " + flow.slice(i, i + 12).map((x) => padL(x, 5)).join("  "));
      L.push(`  Who served        : ${gr.map((r) => let_[r.server]).join(" ")}`);
      L.push(`  Who won the point : ${gr.map((r) => let_[r.winner]).join(" ")}`);
      const tips = S.insights(G.get(g), names);
      if (tips.length) { L.push("  What stood out:"); for (const t of tips) L.push(`    - ${t}`); }
      L.push("");
    }
    L = L.concat(["POINT BY POINT", "-".repeat(LINE)], whereNotes.map((x) => `  ${x}`), whereNotes.length ? [""] : []);
    const sw = Math.max(10, Math.max(...sh.map((x) => x.length)) + 2);
    let hdr = `  ${padL("#", 3)}  ${pad("game", 5)} ${pad("score", 7)} ${pad("point to", W)} ${pad("server", sw)}`;
    const w0 = where ? Math.max(whereCols[0].length, ...rows.map((r) => (r.ref ? String(r.ref[0]).length : 0))) + 2 : 0;
    if (where) hdr += ` ${pad(whereCols[0], w0)} ${whereCols[1]}`;
    L.push(hdr.trimEnd());
    for (const r of rows) {
      const [a, b] = after(r);
      let line = `  ${padL(r.k + 1, 3)}  ${pad(r.game, 5)} ${pad(`${a}-${b}`, 7)} ${pad(names[r.winner], W)} ${pad(sh[r.server], sw)}`;
      if (where) { const [t, place] = r.ref || ["-", ""]; line += ` ${pad(t, w0)} ${place}`; }
      L.push(line.trimEnd());
    }
    L = L.concat(["", "NOT IN THIS REPORT",
      "  - Rally length and \"quick points\" (serve, receive, 3rd ball): with one camera the",
      "    ball tracking can't tell reliably when the serve starts - bouncing the ball before",
      "    serving and picking it up afterwards look like play.",
      "  - Where the serves landed, serve length, serve type and spin, unforced errors and",
      "    shots per rally: these need the second (side) camera - stage 2.", ""]);
    return L.join("\n") + "\n";
  };

  root.TTScoring = S;
})(typeof self !== "undefined" ? self : this);
