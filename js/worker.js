/* TT Match phone app - the analysis worker: finds the ball in every camera frame (off the main
 * thread, so the screen stays smooth) and, when asked, the point and clip for a tap. */
importScripts("vision.js", "serves.js");
const V = self.TTVision, SV = self.TTServes;
let geo = null, finder = null, colour = "white";
let main = [], tall = [];
// which frames were analysed (live, a slow phone skips some): see V.missedBetween
let fed = null;
function markFed(f) {
  if (f < 0) return;
  if (!fed) fed = new Uint8Array(Math.max(1 << 16, f + 1));
  if (f >= fed.length) { const n = new Uint8Array(Math.max(fed.length * 2, f + 1)); n.set(fed); fed = n; }
  fed[f] = 1;
}
V.missedBetween = (a, b) => {
  if (!fed) return 0;
  let n = 0;
  for (let k = a + 1; k < b; k++) if (k >= fed.length || !fed[k]) n++;
  return n;
};

self.onmessage = (e) => {
  const m = e.data;
  try {
    if (m.type === "init") {
      geo = m.geo; colour = m.colour || "white";
      finder = new V.BallFinder(geo.region.W, geo.region.H, colour);
      main = m.keep ? main : []; tall = m.keep ? tall : [];
      if (!m.keep) fed = null;
      self.postMessage({ type: "ready" });
    } else if (m.type === "frame") {
      if (!finder) { self.postMessage({ type: "done", f: m.f, n: 0, buf: null }); return; }
      // the finder keeps the newest frame's colours for the next call (it judges the middle of 3
      // frames): hand back the frame before it, which it no longer needs
      const old = finder.c1;
      markFed(m.f);
      const blobs = finder.feed(new Uint8ClampedArray(m.buf), m.f);
      if (blobs.length) {
        const sp = V.splitBlobs(geo, blobs);
        for (const b of sp.main) main.push(b);
        for (const b of sp.tall) tall.push(b);
      }
      const back = old && old.buffer && old.buffer.byteLength ? old.buffer : null;
      self.postMessage({ type: "done", f: m.f, n: blobs.length, buf: back }, back ? [back] : []);
    } else if (m.type === "clip") {
      const r = V.clipForTap(main, tall, geo, m.settings, m.tapT, m.prevEnd, m.now, m.prevPointEnd);
      self.postMessage({ type: "clip", id: m.id, res: r });
    } else if (m.type === "analyse") {
      // the whole recording so far (practice videos, checks)
      const A = V.analyse(main, tall, geo, m.duration, m.settings);
      self.postMessage({ type: "analyse", id: m.id, points: A.points, segs: A.segs, serves: A.heads.map((h) => h.serve) });
    } else if (m.type === "flights") {
      // ball flights between t0 and t1 (serve pictures)
      const f0 = Math.floor(m.t0 * V.FPS), f1 = Math.ceil(m.t1 * V.FPS);
      const tracks = V.ballFlights(main.filter((p) => p[0] >= f0 && p[0] <= f1));
      self.postMessage({ type: "flights", id: m.id, tracks });
    } else if (m.type === "serves") {
      // the serve of every point (serve pictures): m.points (see TTServes.gameServes), m.zone, m.marks
      if (!m.points.length) { self.postMessage({ type: "serves", id: m.id, games: {} }); return; }
      const t0 = Math.min(...m.points.map((p) => p.t0)) - 1.0, t1 = Math.max(...m.points.map((p) => p.t1)) + 1.0;
      const f0 = Math.floor(t0 * V.FPS), f1 = Math.ceil(t1 * V.FPS);
      const C = main.filter((p) => p[0] >= f0 && p[0] <= f1);
      const flights = SV.flightsFromTracks(SV.dropCrowds(V.ballFlights(C), V.FPS), V.FPS);
      const games = SV.keepMarks(SV.gameServes(m.points, flights, m.zone, SV.candsOf(C, V.FPS)), m.marks);
      self.postMessage({ type: "serves", id: m.id, games, test: m.test ? { flights, cands: SV.candsOf(C, V.FPS) } : undefined });
    } else if (m.type === "dump") {
      const seen = [];
      if (fed) for (let k = 0; k < fed.length; k++) if (fed[k]) seen.push(k);
      self.postMessage({ type: "dump", id: m.id, main, tall, fed: seen });
    } else if (m.type === "load") {
      main = m.main || []; tall = m.tall || [];
      fed = null;
      if (m.fed) for (const k of m.fed) markFed(k);
      self.postMessage({ type: "load", id: m.id });
    }
  } catch (err) {
    self.postMessage({ type: "error", id: m.id, message: String(err && err.stack || err) });
  }
};
