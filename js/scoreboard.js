/* TT Match phone app - the TV-style scoreboard (same look as the laptop app's scoreboard.py):
 *   GAME 3 · BEST OF 5                MATCH POINT
 *   ●  PLAYER ONE          11   8 |  2 |  10
 *      PLAYER TWO           9  11 |  1 |   7
 * Player 1's name on blue, player 2's on red, games on white, points on yellow, yellow serve dot.
 */
(function (root) {
  "use strict";
  const B = {};
  const FONT = '"Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, "Helvetica Neue", Arial, sans-serif';
  const BG_HEAD = "#0a1220", BG_ROW = "#14243e", FG_HEAD = "#9fb3d1";
  B.PLAYER = ["#1565c0", "#c62828"];
  B.PLAYER_DARK = ["#0d47a1", "#8e1b1b"];
  const GAMES_BG = "#eef2f7", GAMES_FG = "#101820", POINTS_BG = "#ffd400", POINTS_FG = "#101820", DIM = "#8193b0";
  const TAG_BG = { "MATCH POINT": "#d32f2f", "GAME POINT": "#e67e22", DEUCE: "#2e86de", GAME: "#27ae60", MATCH: "#27ae60" };

  function measure(ctx, text, weight, px) { ctx.font = `${weight} ${px}px ${FONT}`; return ctx.measureText(text).width; }

  /** -> {w, h, ops}; scale 1.0 = for a 1080p video */
  B.layout = function (ctx, v, scale) {
    const k = scale;
    const names = v.names.map((n) => n.trim().split(/\s+/).join(" ").toUpperCase());
    const fsName = 25 * k, fsSmall = 21 * k, fsGames = 26 * k, fsPts = 30 * k, fsHead = 16 * k;
    const headH = Math.round(30 * k), rowH = Math.round(46 * k), gap = Math.max(1, Math.round(2 * k));
    const dotW = Math.round(30 * k), colW = Math.round(40 * k), gamesW = Math.round(48 * k), ptsW = Math.round(64 * k);
    let nameW = Math.round(Math.max(...names.map((n) => measure(ctx, n, 700, fsName))) + 20 * k);
    const done = v.done_games || [];
    let width = dotW + nameW + colW * done.length + gamesW + ptsW;
    let tag = v.tag;
    if (v.tag === "GAME") tag = `GAME ${names[v.tag_player]}`;
    else if (v.tag === "MATCH") tag = `${names[v.tag_player]} WINS`;
    const head = `GAME ${v.game_no}  ·  BEST OF ${v.best_of}`;
    const tagW = tag ? Math.round(measure(ctx, tag, 700, fsHead) + 24 * k) : 0;
    const headNeed = Math.round(measure(ctx, head, 600, fsHead) + 30 * k) + tagW;
    width = Math.max(width, headNeed);
    nameW = width - (dotW + colW * done.length + gamesW + ptsW);
    const height = headH + 2 * rowH + gap;
    const ops = [];
    const box = (x, y, w, h, c) => ops.push(["box", x, y, w, h, c]);
    const text = (t, weight, size, c, x, cy, align) => ops.push(["text", t, weight, size, c, x, cy, align || "left"]);
    box(0, 0, width, headH, BG_HEAD);
    text(head, 600, fsHead, FG_HEAD, 12 * k, headH / 2);
    if (tag) { box(width - tagW, 0, tagW, headH, TAG_BG[v.tag] || "#555"); text(tag, 700, fsHead, "#fff", width - tagW / 2, headH / 2, "center"); }
    for (let r = 0; r < 2; r++) {
      const y = headH + r * (rowH + gap), cy = y + rowH / 2;
      box(0, y, width, rowH, BG_ROW);
      box(0, y, dotW + nameW, rowH, B.PLAYER[r]);
      if (v.server === r) ops.push(["dot", dotW / 2 + 2 * k, cy, 7 * k, POINTS_BG]);
      text(names[r], 700, fsName, "#fff", dotW, cy);
      let x = dotW + nameW;
      for (const [a, b] of done) {
        const [mine, theirs] = r === 0 ? [a, b] : [b, a];
        text(String(mine), mine > theirs ? 700 : 600, fsSmall, mine > theirs ? "#fff" : DIM, x + colW / 2, cy, "center");
        x += colW;
      }
      box(x, y, gamesW, rowH, GAMES_BG);
      text(String(v.games[r]), 700, fsGames, GAMES_FG, x + gamesW / 2, cy, "center");
      x += gamesW;
      box(x, y, ptsW, rowH, POINTS_BG);
      text(String(v.points[r]), 700, fsPts, POINTS_FG, x + ptsW / 2, cy, "center");
    }
    box(0, headH + rowH, width, gap, BG_HEAD);
    return { w: width, h: height, ops };
  };

  /** Draw the board on a 2D canvas context at (x0, y0). maxW: shrink to fit. Returns {w, h}. */
  B.draw = function (ctx, v, scale, x0, y0, maxW) {
    let L = B.layout(ctx, v, scale);
    if (maxW && L.w > maxW) { scale *= maxW / L.w; L = B.layout(ctx, v, scale); }
    ctx.save();
    ctx.textBaseline = "middle";
    for (const op of L.ops) {
      if (op[0] === "box") { ctx.fillStyle = op[5]; ctx.fillRect(x0 + op[1], y0 + op[2], op[3], op[4]); }
      else if (op[0] === "dot") { ctx.fillStyle = op[4]; ctx.beginPath(); ctx.arc(x0 + op[1], y0 + op[2], op[3], 0, Math.PI * 2); ctx.fill(); }
      else {
        const [, t, weight, size, c, x, cy, align] = op;
        ctx.font = `${weight} ${size}px ${FONT}`;
        ctx.fillStyle = c;
        ctx.textAlign = align === "center" ? "center" : "left";
        ctx.fillText(t, x0 + x, y0 + cy);
      }
    }
    ctx.restore();
    return { w: L.w, h: L.h };
  };

  root.TTBoard = B;
})(typeof self !== "undefined" ? self : this);
