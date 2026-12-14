/* TT Match phone app - the screens: set-up, live match (camera, table, ball, taps, clips),
 * game report, review, match report and the match video. Everything runs on the phone. */
(function () {
  "use strict";
  const V = window.TTVision, TB = window.TTTable, SC = window.TTScoring, BD = window.TTBoard, ST = window.TTStore, SV = window.TTServes;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fmt = (t) => { t = Math.max(0, t); const m = Math.floor(t / 60), s = Math.floor(t % 60); return `${m}:${String(s).padStart(2, "0")}`; };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const first = (n) => (n.trim().split(/\s+/)[0] || n);

  function show(id) {
    $$(".screen").forEach((s) => { s.classList.toggle("on", s.id === id); s.classList.remove("float"); });
    window.scrollTo(0, 0);
  }
  function toast(msg, ms) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.add("on");
    clearTimeout(toast.h);
    toast.h = setTimeout(() => t.classList.remove("on"), ms || 3500);
  }
  function confirmBox(text, yes, no) {
    return new Promise((resolve) => {
      const d = $("#dialog");
      $("#dialog-text").textContent = text;
      $("#dialog-yes").textContent = yes || "Yes";
      $("#dialog-no").textContent = no || "Cancel";
      d.classList.add("on");
      const done = (v) => { d.classList.remove("on"); $("#dialog-yes").onclick = $("#dialog-no").onclick = null; resolve(v); };
      $("#dialog-yes").onclick = () => done(true);
      $("#dialog-no").onclick = () => done(false);
    });
  }

  // ------------------------------------------------------------------ recording format
  function pickMime() {
    if (!window.MediaRecorder) return null;
    const c = ["video/mp4;codecs=avc1.640028,mp4a.40.2", "video/mp4;codecs=avc1,mp4a.40.2", "video/mp4;codecs=avc1",
               "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
    for (const m of c) { try { if (MediaRecorder.isTypeSupported(m)) return m; } catch (e) { /* next */ } }
    return "";
  }
  const extOf = (mime) => (mime && mime.includes("mp4") ? "mp4" : "webm");

  // ------------------------------------------------------------------ settings kept on the phone
  const PREF_KEY = "tt-match-prefs";
  const prefs = Object.assign({ names: ["", ""], best_of: 5, quality: "1080", pad_before: 0.5, pad_after: 1.0 },
                              JSON.parse(localStorage.getItem(PREF_KEY) || "{}"));
  const savePrefs = () => localStorage.setItem(PREF_KEY, JSON.stringify(prefs));

  // ================================================================== SET-UP
  let setupMode = "live";
  function openSetup(mode) {
    setupMode = mode;
    $("#setup-title").textContent = mode === "practice" ? "Practice with a recorded video" : "New match";
    $("#practice-file-row").style.display = mode === "practice" ? "" : "none";
    $("#quality-row").style.display = mode === "practice" ? "none" : "";
    $("#p1").value = prefs.names[0] || "";
    $("#p2").value = prefs.names[1] || "";
    $("#bestof").value = String(prefs.best_of);
    $("#quality").value = prefs.quality;
    $("#padb").value = prefs.pad_before;
    $("#pada").value = prefs.pad_after;
    updateSetupLabels();
    show("setup");
  }
  function updateSetupLabels() {
    const n1 = $("#p1").value.trim() || "Player 1", n2 = $("#p2").value.trim() || "Player 2";
    $$(".n1").forEach((e) => { e.textContent = n1; });
    $$(".n2").forEach((e) => { e.textContent = n2; });
  }
  async function startFromSetup() {
    const names = [$("#p1").value.trim() || "Player 1", $("#p2").value.trim() || "Player 2"];
    const cfg = {
      names, best_of: parseInt($("#bestof").value, 10),
      first_server: parseInt($("input[name=serve]:checked").value, 10),
      left: parseInt($("input[name=left]:checked").value, 10),
      quality: $("#quality").value,
      pad_before: Math.max(0, Math.min(5, parseFloat($("#padb").value) || 0)),
      pad_after: Math.max(0, Math.min(5, parseFloat($("#pada").value) || 0)),
      practice: setupMode === "practice",
      file: setupMode === "practice" ? $("#practice-file").files[0] : null,
    };
    if (cfg.practice && !cfg.file) { toast("Choose a video file first."); return; }
    Object.assign(prefs, { names, best_of: cfg.best_of, quality: cfg.quality, pad_before: cfg.pad_before, pad_after: cfg.pad_after });
    savePrefs();
    await Live.start(cfg);
  }

  // ================================================================== LIVE MATCH
  const Live = {
    rec: null, match: null, setup0: null, video: null, stream: null, worker: null, det: null, geo: null,
    t0: 0, started: false, recorder: null, piece: null, mime: null, inflight: 0, lastF: -1, frames: 0, dropped: 0,
    wake: null, settings: null, jobs: new Map(), jobId: 0, finding: false, fileURL: null, ended: false,

    clock() { return this.rec && this.rec.practice ? this.video.currentTime : (performance.now() - this.t0) / 1000; },

    async start(cfg) {
      this.reset();
      const setup = SC.newSetup({ names: cfg.names, best_of: cfg.best_of, first_server: cfg.first_server, left_at_game_start: cfg.left });
      this.setup0 = JSON.parse(JSON.stringify(setup));
      this.match = new SC.Match(setup, []);
      this.settings = Object.assign(V.defaultSettings(), { pad_before: cfg.pad_before, pad_after: cfg.pad_after });
      this.rec = { id: uid(), created: new Date().toISOString(), names: cfg.names, best_of: cfg.best_of, setup0: this.setup0,
                   setup: setup, history: [], points: [], lets: [], files: [], det: null, video: null,
                   practice: cfg.practice, source: cfg.file ? cfg.file.name : null, settings: this.settings, ended: false,
                   mime: null, version: 1 };
      show("live");
      $("#live").classList.toggle("practice", cfg.practice);
      this.video = $("#cam");
      this.setStatus("Starting the camera...");
      this.drawBoard();
      this.updateButtons();
      try {
        if (cfg.practice) await this.openFile(cfg.file);
        else await this.openCamera(cfg.quality);
      } catch (e) {
        this.setStatus("Could not start: " + (e && e.message || e));
        toast("Could not start the camera: " + (e && e.message || e), 8000);
        return;
      }
      this.keepAwake();
      this.findTable();
    },

    reset() {
      if (this.worker) this.worker.terminate();
      this.worker = null;
      if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
      if (this.fileURL) URL.revokeObjectURL(this.fileURL);
      this.fileURL = null;
      if (this.video) { this.video.pause(); this.video.removeAttribute("src"); this.video.srcObject = null; }
      this.started = false; this.ended = false; this.recorder = null; this.piece = null; this.det = null; this.geo = null;
      this.inflight = 0; this.lastF = -1; this.frames = 0; this.dropped = 0; this.jobs.clear();
      $("#overlay").getContext("2d").clearRect(0, 0, 9999, 9999);
    },

    async openCamera(quality) {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error("this browser can't use the camera here (open the app from its https address)");
      const h = quality === "720" ? 720 : 1080, w = h === 720 ? 1280 : 1920;
      const want = { facingMode: { ideal: "environment" }, width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: 30, max: 30 } };
      if (window.__ttTestStream) this.stream = window.__ttTestStream;   // tests: a recorded video stands in for the camera
      else {
        try { this.stream = await navigator.mediaDevices.getUserMedia({ video: want, audio: true }); }
        catch (e) { this.stream = await navigator.mediaDevices.getUserMedia({ video: want, audio: false }); toast("No microphone: the video will have no sound."); }
      }
      this.video.muted = true;
      this.video.srcObject = this.stream;
      await this.video.play();
      await new Promise((r) => { if (this.video.videoWidth) r(); else this.video.onloadedmetadata = () => r(); });
      this.t0 = performance.now();
      this.mime = pickMime();
      this.rec.mime = this.mime;
      if (this.mime === null) toast("This browser can't record video. Scoring still works.", 8000);
      this.rec.video = { w: this.video.videoWidth, h: this.video.videoHeight };
      if (this.video.videoHeight > this.video.videoWidth) toast("Turn the phone sideways (landscape) and keep it still on the tripod.", 8000);
      // the phone turned (the picture changes shape): find the table again
      this.video.onresize = () => {
        const v = this.video;
        if (!this.det || !v.videoWidth || (v.videoWidth === this.rec.video.w && v.videoHeight === this.rec.video.h)) return;
        this.rec.video = { w: v.videoWidth, h: v.videoHeight };
        toast("The picture changed shape (phone turned?) - finding the table again. Keep the phone still.", 6000);
        this.det = null;
        this.findTable();
      };
    },

    async openFile(file) {
      this.fileURL = URL.createObjectURL(file);
      this.video.muted = false;
      this.video.srcObject = null;
      this.video.src = this.fileURL;
      await new Promise((r, j) => { this.video.onloadedmetadata = r; this.video.onerror = () => j(new Error("this video file can't be played here")); });
      this.rec.video = { w: this.video.videoWidth, h: this.video.videoHeight, duration: this.video.duration };
    },

    setStatus(s) { $("#status").textContent = s; },

    // ---- the table: median of 15 frames (people move, the table doesn't), then the table finder
    async findTable() {
      if (this.finding) return;
      this.finding = true;
      try {
        this.setStatus("Loading the table finder...");
        await TB.load("lib/opencv.js");
        const vw = this.video.videoWidth, vh = this.video.videoHeight;
        const bw = TB.WORK_W, bh = Math.round(bw * vh / vw / 2) * 2;
        const c = document.createElement("canvas"); c.width = bw; c.height = bh;
        const g = c.getContext("2d", { willReadFrequently: true });
        g.imageSmoothingQuality = "high";
        for (let attempt = 0; attempt < 20 && !this.det; attempt++) {
          const frames = [];
          if (this.rec.practice) {
            const dur = this.video.duration;
            for (let i = 0; i < 15; i++) {
              this.setStatus(`Finding the table... ${Math.round(100 * i / 15)}%`);
              await this.seek(dur * (i + 0.5) / 15);
              g.drawImage(this.video, 0, 0, bw, bh);
              frames.push(g.getImageData(0, 0, bw, bh));
            }
            await this.seek(0);
          } else {
            for (let i = 0; i < 15; i++) {
              this.setStatus(`Finding the table - keep the camera still... ${Math.round(100 * i / 15)}%`);
              g.drawImage(this.video, 0, 0, bw, bh);
              frames.push(g.getImageData(0, 0, bw, bh));
              await sleep(600);
            }
          }
          this.setStatus("Finding the table...");
          await sleep(30);
          const bg = TB.medianFrame(frames);
          const det = TB.detect(bg, vw, vh);
          if (det.corners) { this.keepTablePicture(bg); this.useTable(det); break; }
          if (this.rec.practice) { this.setStatus("No table found in this video."); toast("No table found. The whole table must be in the picture.", 8000); return; }
          this.setStatus("No table found yet - the whole table must be in the picture, with the camera still.");
          await sleep(1500);
        }
      } catch (e) {
        this.setStatus("Table finder failed: " + (e && e.message || e));
      } finally { this.finding = false; }
    },

    /** the empty-table picture: the serve pictures are drawn on it */
    async keepTablePicture(img) {
      try {
        const rec = this.rec;
        const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
        c.getContext("2d").putImageData(img, 0, 0);
        const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.85));
        if (!blob || !rec) return;
        rec.tablePic = rec.id + "-table";
        tablePics.set(rec.id, blob);
        if (!rec.practice) { await ST.putFile(rec.tablePic, blob); if (rec === this.rec) this.save(); }
      } catch (e) { console.error(e); }
    },

    seek(t) { return new Promise((r) => { const v = this.video; const on = () => { v.removeEventListener("seeked", on); r(); }; v.addEventListener("seeked", on); v.currentTime = Math.min(Math.max(0, t), (v.duration || 1e9) - 0.05); }); },

    useTable(det) {
      this.det = det;
      this.rec.det = det;
      this.geo = V.geometry(this.video.videoWidth, this.video.videoHeight, det);
      const sure = det.score >= TB.SURE;
      this.setStatus(sure ? "Table found." : "Table found (not sure - check the outline is on the table).");
      this.drawOverlay();
      this.startWorker();
      this.startFrames();
      $("#btn-start").style.display = this.started ? "none" : "";
      if (this.rec.practice) $("#btn-start").textContent = "Start playing";
    },

    startWorker() {
      // the table found again during a match: same worker (frames already sent are finished first)
      if (this.worker) { this.worker.postMessage({ type: "init", geo: this.geo, colour: "white" }); return; }
      this.worker = new Worker("js/worker.js");
      this.worker.onmessage = (e) => {
        const m = e.data;
        if (m.type === "done") { this.inflight--; if (this.grabber) this.grabber.give(m.buf); }
        else if (m.type === "error") { console.error(m.message); const j = this.jobs.get(m.id); if (j) { this.jobs.delete(m.id); j.reject(new Error(m.message)); } }
        else if (m.id !== undefined && this.jobs.has(m.id)) { const j = this.jobs.get(m.id); this.jobs.delete(m.id); j.resolve(m); }
      };
      this.worker.postMessage({ type: "init", geo: this.geo, colour: "white" });
    },
    ask(msg) {
      return new Promise((resolve, reject) => { const id = ++this.jobId; this.jobs.set(id, { resolve, reject }); this.worker.postMessage(Object.assign({ id }, msg)); });
    },

    // ---- every camera frame: the area around the table, scaled, to the worker
    startFrames() {
      const R = this.geo.region;
      if (this.grabber) this.grabber.close();
      const gr = new window.TTFrames.FrameGrabber(this.video, R);
      this.grabber = gr;
      const v = this.video;
      const send = (wait) => {
        for (const fr of gr.poll(wait)) {
          this.inflight++;
          this.worker.postMessage({ type: "frame", f: fr.f, buf: fr.data.buffer }, [fr.data.buffer]);
        }
      };
      this.flushFrames = () => send(true);
      this.sendFrames = send;
      const grab = (t) => {
        if (!this.worker) return;
        send(false);
        const f = Math.round(t * V.FPS);
        if (f === this.lastF) return;
        if (this.inflight >= 4 || !gr.grab(f)) { this.dropped++; return; }
        this.lastF = f;
        this.frames++;
      };
      const loopToken = {};
      this.loopToken = loopToken;
      this.cbMs = 0; this.cbN = 0;
      if (v.requestVideoFrameCallback) {
        const cb = (now, meta) => {
          if (this.loopToken !== loopToken) return;
          v.requestVideoFrameCallback(cb);
          const t0 = performance.now();
          const t = this.rec.practice ? meta.mediaTime : (now - this.t0) / 1000;
          try { if (!v.paused || !this.rec.practice) grab(t); }
          catch (e) { console.error(e); }
          this.cbMs += performance.now() - t0; this.cbN++;
        };
        v.requestVideoFrameCallback(cb);
      } else {
        let last = -1;
        const cb = () => {
          if (this.loopToken !== loopToken) return;
          const ct = v.currentTime;
          if (ct !== last) { last = ct; grab(this.rec.practice ? ct : this.clock()); }
          requestAnimationFrame(cb);
        };
        requestAnimationFrame(cb);
      }
    },

    // ---- recording: one video file per point (a new file starts just after each tap)
    startRecorder() {
      if (this.rec.practice || !this.mime && this.mime !== "") return;
      if (this.mime === null) return;
      let r;
      try { r = new MediaRecorder(this.stream, Object.assign(this.mime ? { mimeType: this.mime } : {}, { videoBitsPerSecond: this.rec.video.h >= 1080 ? 10e6 : 5e6 })); }
      catch (e) { toast("Recording failed to start: " + e.message, 8000); return; }
      const piece = { id: this.rec.id + "-" + this.rec.files.length, start: this.clock(), end: null, mime: r.mimeType || this.mime || "video/mp4" };
      const chunks = [];
      r.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      // the file starts with the frames from the moment start() is called: its "start" event can come
      // most of a second later, so the start time is taken here and not then
      r.onstop = async () => {
        if (piece.end === null) piece.end = this.clock();
        const blob = new Blob(chunks, { type: piece.mime });
        piece.size = blob.size;
        try { await ST.putFile(piece.id, blob); } catch (e) { toast("Could not save video (phone storage full?)", 8000); }
        this.save();
      };
      this.rec.files.push(piece);
      this.recorder = r;
      this.piece = piece;
      r.start(1000);
      $("#rec").classList.add("on");
    },
    rotateRecorder() {
      if (!this.recorder || this.ended) return;
      const old = this.recorder, oldPiece = this.piece;
      this.startRecorder();
      // keep the old file running until the new one is really recording (a recorder can take most
      // of a second to start): the two overlap a little instead of leaving a gap
      let done = false;
      const stopOld = () => {
        if (done) return;
        done = true;
        if (this.pendingStop === stopOld) this.pendingStop = null;
        if (oldPiece) oldPiece.end = this.clock();
        try { old.stop(); } catch (e) { /* already stopped */ }
      };
      if (this.recorder && this.recorder !== old) {
        this.pendingStop = stopOld;
        this.recorder.addEventListener("start", () => setTimeout(stopOld, 300));
        setTimeout(stopOld, 3000);
      } else stopOld();
    },
    stopRecorder() {
      if (this.pendingStop) this.pendingStop();
      if (this.piece && this.piece.end === null) this.piece.end = this.clock();
      if (this.recorder) { try { this.recorder.stop(); } catch (e) { /* */ } }
      this.recorder = null;
      $("#rec").classList.remove("on");
    },

    /** Test switch (practice only): step through the video frame by frame instead of playing it,
     * so every frame is analysed however slow the browser is. */
    async stepPlay() {
      const v = this.video, gr = this.grabber;
      v.pause();
      this.stepDone = false;
      let f = Math.round(v.currentTime * V.FPS);
      const end = Math.floor(v.duration * V.FPS) - 1;
      while (f <= end && !this.ended && this.stepMode) {
        // test: leave out some frames at random, as a slow phone would
        if (this.dropTest && Math.random() < this.dropTest) { f++; continue; }
        await this.seek((f + 0.5) / V.FPS);
        while (!gr.grab(f)) this.sendFrames(true);
        this.sendFrames(true);
        this.lastF = f; this.frames++;
        f++;
        while (this.inflight > 8) await sleep(2);
      }
      this.stepDone = true;
    },

    async begin() {
      if (!this.det) return;
      this.started = true;
      $("#btn-start").style.display = "none";
      if (this.rec.practice && this.stepMode) { this.stepPlay(); }
      else if (this.rec.practice) { this.video.play(); }
      else this.startRecorder();
      this.setStatus(this.rec.practice ? "Playing - tap the point buttons as the points end." : "Recording - tap the point buttons as the points end.");
      this.updateButtons();
      this.save();
      if (!this.stepMode) this.watchRate();
    },

    /** How many frames a second the ball finder is keeping up with. It needs nearly every frame
     * (30 a second); a phone that falls well short gets a warning, and its clips then come from the
     * taps (the last 7 seconds before each one) more often. */
    watchRate() {
      clearInterval(this.rateTimer);
      let f0 = this.frames, t0 = performance.now(), slow = 0;
      this.rec.rates = this.rec.rates || [];
      this.rateTimer = setInterval(() => {
        if (this.ended || !this.started) { clearInterval(this.rateTimer); return; }
        const now = performance.now(), fps = (this.frames - f0) * 1000 / (now - t0);
        f0 = this.frames; t0 = now;
        if (this.rec.practice && this.video.paused) return;
        this.rec.rates.push(Math.round(fps));
        slow = fps < 24 ? slow + 1 : 0;
        const el = $("#rate");
        el.textContent = `Ball tracking ${Math.round(fps)}/s`;
        el.classList.toggle("slow", slow >= 2);
        if (slow === 2) toast(`This phone is only following the ball at ${Math.round(fps)} frames a second (it needs about 30). Clips may then be cut from your taps instead. Close other apps, or choose 720p.`, 9000);
      }, 5000);
    },

    // ---- taps
    tap(side) {
      if (!this.started || this.ended) return;
      const v = this.match.view();
      if (v.winner !== null) return;
      const winner = side === 0 ? v.left : 1 - v.left;
      const tapT = this.clock();
      this.match.add(winner);
      const pt = { k: this.match.history.length - 1, winner, tapT, clip: null, serve: null, end: null };
      this.rec.points.push(pt);
      this.rec.history = this.match.history.slice();
      if (navigator.vibrate) navigator.vibrate(25);
      const btn = side === 0 ? $("#tap-left") : $("#tap-right");
      btn.classList.add("flash"); setTimeout(() => btn.classList.remove("flash"), 250);
      this.drawBoard(true);
      this.updateButtons();
      if (!this.rec.practice) setTimeout(() => this.rotateRecorder(), 500);
      setTimeout(() => this.pickClip(pt), 1500);
      const after = this.match.view(undefined, true);
      if (after.tag === "GAME" || after.tag === "MATCH") setTimeout(() => this.gameOver(after), 1800);
      this.save();
    },
    undo() {
      if (!this.match.history.length) return;
      this.match.undo();
      const pt = this.rec.points.pop();
      if (pt) pt.undone = true;
      this.rec.history = this.match.history.slice();
      this.refit();
      this.drawBoard();
      this.updateButtons();
      toast("Last point taken back.");
      this.save();
    },
    let_() {
      if (!this.started) return;
      this.rec.lets.push({ tapT: this.clock(), k: this.match.history.length });
      toast("Let - serve again.");
      this.save();
    },

    async pickClip(pt) {
      if (pt.undone || !this.worker) return;
      const prev = this.rec.points[pt.k - 1];
      const prevEnd = prev && prev.clip ? prev.clip.b : (this.rec.practice ? null : (this.rec.files[0] ? this.rec.files[0].start : null));
      const prevPointEnd = prev && prev.end !== null && prev.end !== undefined ? prev.end : null;
      let res;
      try { res = (await this.ask({ type: "clip", tapT: pt.tapT, prevEnd, prevPointEnd, now: this.clock(), settings: this.settings })).res; }
      catch (e) { res = { a: Math.max(prevEnd || 0, pt.tapT - 7), b: pt.tapT + 0.3, point: null, found: false }; }
      if (pt.undone) return;
      pt.clip = { a: Math.round(res.a * 100) / 100, b: Math.round(res.b * 100) / 100 };
      // this point's ready-to-serve moment may lie in the previous clip's last seconds: shorten that one
      if (prev && prev.clip) {
        if (res.prevSeen !== null && res.prevSeen !== undefined && prev.end !== null && res.prevSeen < prev.end) prev.end = res.prevSeen;
        if (pt.clip.a < prev.clip.b) {
          prev.clip.b = Math.max(prev.clip.a + 0.5, pt.clip.a);
          if (prev.end !== null && prev.end !== undefined) prev.end = Math.min(prev.end, prev.clip.b - 0.3);
        }
      }
      pt.found = res.found;
      pt.serve = res.point ? res.point.serve : null;
      pt.end = res.point ? V.pointEnd(res.point) : Math.max(pt.clip.a, pt.clip.b - 0.8);
      this.refit();
      this.save();
      this.renderLog();
    },

    /** the serve dot and the ends follow the serves seen on the video (scoring.fit_serves) */
    refit() {
      const seen = {};
      for (const p of this.rec.points) if (p.serve === 0 || p.serve === 1) seen[p.k] = p.serve;
      const before = JSON.stringify(this.match.setup);
      const nw = SC.fitServes(this.setup0, this.match.history, seen);
      if (JSON.stringify(nw) !== before) {
        const old = this.match.view();
        this.match.setup = nw;
        this.rec.setup = nw;
        const now = this.match.view();
        if (now.server !== null && old.server !== now.server) toast(`The video shows ${first(now.names[now.server])} serving - the serve dot follows the video.`, 5000);
        if (old.left !== now.left) toast("The video shows the players on the other ends - the buttons have swapped to match.", 5000);
        this.drawBoard();
        this.updateButtons();
      }
    },

    gameOver(v) {
      if (this.ended) return;
      Report.showGame(this, v);
      if (v.tag === "MATCH") this.end(false);
    },

    async end(ask) {
      if (ask && !(await confirmBox("End the match and save it?", "End match", "Keep playing"))) return;
      this.ended = true;
      this.stopRecorder();
      if (this.rec.practice) this.video.pause();
      this.rec.ended = true;
      await sleep(600);   // the last video piece is being saved
      try { await Serves.compute(this.rec); } catch (e) { console.error(e); }   // kept with the match
      await this.save();
      this.releaseAwake();
      if (ask) { Report.showMatch(this.rec); }
    },

    async save() {
      if (!this.rec) return;
      this.rec.history = this.match.history.slice();
      this.rec.setup = this.match.setup;
      if (this.rec.practice) { Review.practice = this.rec; return; }
      try { await ST.putMatch(this.rec); } catch (e) { console.error(e); }
    },

    // ---- drawing
    viewRect() {
      const v = this.video, el = v.getBoundingClientRect();
      const vw = v.videoWidth || 16, vh = v.videoHeight || 9;
      const s = Math.min(el.width / vw, el.height / vh);
      return { x: el.left + (el.width - vw * s) / 2, y: el.top + (el.height - vh * s) / 2, s, el };
    },
    drawOverlay() {
      const c = $("#overlay"), r = this.viewRect();
      const dpr = window.devicePixelRatio || 1;
      c.width = r.el.width * dpr; c.height = r.el.height * dpr;
      const g = c.getContext("2d");
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, c.width, c.height);
      if (!this.det) return;
      const ox = r.x - r.el.left, oy = r.y - r.el.top;
      const P = (p) => [ox + p[0] * r.s, oy + p[1] * r.s];
      g.lineWidth = 2;
      g.strokeStyle = this.det.score >= TB.SURE ? "rgba(60,220,90,0.9)" : "rgba(255,200,0,0.9)";
      g.beginPath();
      this.det.outline.forEach((p, i) => { const [x, y] = P(p); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
      g.closePath(); g.stroke();
      if (this.det.net) { g.strokeStyle = "rgba(255,255,255,0.8)"; g.beginPath(); const a = P(this.det.net[0]), b = P(this.det.net[1]); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); }
    },
    drawBoard(justScored) {
      const c = $("#board"), g = c.getContext("2d");
      const v = this.match.view(undefined, !!justScored);
      const w = Math.min(window.innerWidth * 0.62, 560);
      const dpr = window.devicePixelRatio || 1;
      const L = BD.layout(g, v, 1);
      const scale = Math.min(1, w / L.w) * 0.8;
      c.width = Math.ceil(L.w * scale * dpr); c.height = Math.ceil(L.h * scale * dpr);
      c.style.width = (L.w * scale) + "px"; c.style.height = (L.h * scale) + "px";
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      BD.draw(g, v, scale, 0, 0);
    },
    updateButtons() {
      const v = this.match.view();
      const n = this.match.setup.names;
      const L = v.left, R = 1 - v.left;
      const bl = $("#tap-left"), br = $("#tap-right");
      bl.innerHTML = `<span class="lbl">Point to</span><span class="nm">${esc(first(n[L]))}</span>`;
      br.innerHTML = `<span class="lbl">Point to</span><span class="nm">${esc(first(n[R]))}</span>`;
      bl.style.background = BD.PLAYER[L]; br.style.background = BD.PLAYER[R];
      const on = this.started && !this.ended && v.winner === null;
      bl.disabled = br.disabled = !on;
      $("#btn-undo").disabled = !this.match.history.length || this.ended;
    },
    renderLog() {
      const n = this.rec.points.length, found = this.rec.points.filter((p) => p.clip && p.found).length;
      $("#clipinfo").textContent = n ? `${n} point${n === 1 ? "" : "s"}, ${found} clip${found === 1 ? "" : "s"} found by the ball` : "";
    },

    keepAwake() {
      if (!("wakeLock" in navigator)) return;
      const get = async () => { try { this.wake = await navigator.wakeLock.request("screen"); } catch (e) { /* */ } };
      get();
      this.onVis = () => { if (document.visibilityState === "visible" && !this.ended) get(); };
      document.addEventListener("visibilitychange", this.onVis);
    },
    releaseAwake() {
      if (this.wake) { this.wake.release().catch(() => {}); this.wake = null; }
      if (this.onVis) document.removeEventListener("visibilitychange", this.onVis);
    },

    async leave() {
      if (this.started && !this.ended && !(await confirmBox("Leave the match? It is saved, but the camera stops.", "Leave", "Stay"))) return;
      if (this.started && !this.ended) await this.end(false);
      this.loopToken = null;
      this.reset();
      this.releaseAwake();
      Home.render();
      show("home");
    },
  };

  /** when the scoreboard changes to the new score in a point's clip: when the point ended, and
   * always a little before the clip ends */
  function boardSwitch(pt) {
    const late = pt.clip.b - 0.5;
    return pt.end !== null && pt.end !== undefined ? Math.min(pt.end, late) : pt.clip.b - 0.8;
  }

  // ================================================================== CLIP PLAYER (review)
  /** The video pieces that make up a clip [a, b] (session time). */
  function piecesOf(rec, a, b) {
    if (rec.practice) return [{ file: null, from: a, to: b, at: a }];
    // files overlap a little at each change-over: play each moment once
    const out = [];
    let covered = -Infinity;
    for (const f of rec.files) {
      const fe = f.end === null || f.end === undefined ? Infinity : f.end;
      const from = Math.max(a, f.start, covered), to = Math.min(b, fe);
      if (to - from > 0.1) { out.push({ file: f.id, from: from - f.start, to: to - f.start, at: from, mime: f.mime }); covered = to; }
    }
    return out;
  }
  const urlCache = new Map();
  async function fileURL(rec, id) {
    if (rec.practice) return Live.fileURL;
    if (urlCache.has(id)) return urlCache.get(id);
    const blob = await ST.getFile(id);
    if (!blob) return null;
    const u = URL.createObjectURL(blob);
    urlCache.set(id, u);
    return u;
  }

  const Player = {
    token: 0, rate: 1, last: null,
    /** play point k's clip; opt.from: start there instead (a serve), opt.title: what the top line says */
    async play(rec, k, onDone, opt) {
      const tok = ++this.token;
      this.last = [rec, k, onDone, opt];
      const pt = rec.points[k];
      const v = $("#pv"), c = $("#pv-board"), g = c.getContext("2d");
      $("#player").classList.add("on");
      const m = new SC.Match(rec.setup || rec.setup0, rec.history);
      const before = m.view(k), afterV = m.view(k + 1, true);
      $("#pv-title").textContent = opt && opt.title ? opt.title
        : `Point ${k + 1}: ${first(rec.names[pt.winner])} wins it - ${afterV.points[0]}-${afterV.points[1]} (game ${before.game_no})`;
      if (!pt.clip) { $("#pv-title").textContent += " - no clip yet"; return; }
      // a serve starts with the ball in the server's hand, even when the point's clip starts later
      const from = opt && opt.from !== undefined ? Math.min(Math.max(pt.clip.a - 3, opt.from, 0), pt.clip.b - 0.5) : pt.clip.a;
      const pieces = piecesOf(rec, from, pt.clip.b);
      if (!pieces.length) { $("#pv-title").textContent += " - its video was not saved"; return; }
      const drawB = (tAbs) => {
        const vv = tAbs >= boardSwitch(pt) ? afterV : before;
        const w = c.clientWidth || 300, dpr = window.devicePixelRatio || 1;
        const L = BD.layout(g, vv, 1), sc = Math.min(0.75, (w * 0.7) / L.w);
        c.width = Math.ceil(w * dpr); c.height = Math.ceil((L.h * sc + 8) * dpr);
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        BD.draw(g, vv, sc, 6, 6);
      };
      for (const p of pieces) {
        if (tok !== this.token) return;
        const u = await fileURL(rec, p.file);
        if (!u) continue;
        if (v.src !== u) { v.src = u; await new Promise((r) => { v.onloadedmetadata = r; v.onerror = r; }); }
        await new Promise((r) => { const on = () => { v.removeEventListener("seeked", on); r(); }; v.addEventListener("seeked", on); v.currentTime = p.from; });
        v.playbackRate = this.rate;
        try { await v.play(); } catch (e) { /* user gesture needed: they press play */ }
        await new Promise((resolve) => {
          const tick = () => {
            if (tok !== this.token) return resolve();
            drawB(p.at + (v.currentTime - p.from));
            if (v.currentTime >= p.to || v.ended) { v.pause(); return resolve(); }
            requestAnimationFrame(tick);
          };
          tick();
        });
      }
      if (tok === this.token && onDone) onDone();
    },
    stop() { this.token++; const v = $("#pv"); v.pause(); $("#player").classList.remove("on"); },
  };

  // ================================================================== REPORTS
  const Report = {
    showGame(live, v) {
      const rec = live.rec, m = live.match;
      const rows = SC.pointRows(m);
      const g = v.game_no;
      const gr = rows.filter((r) => r.game === g);
      const Sg = SC.stats(gr), Sm = SC.stats(rows);
      const names = rec.names, sh = SC.shortNames(names);
      if (!gr.length) return;
      const [a, b] = SC.after(gr[gr.length - 1]);
      const w = a > b ? 0 : 1;
      let h = SC.gameWon(a, b)
        ? `<h2>${v.tag === "MATCH" ? "MATCH" : "GAME " + g}: ${esc(names[w])} ${Math.max(a, b)}-${Math.min(a, b)}</h2>`
        : `<h2>Game ${g} so far: ${esc(sh[0])} ${a} - ${b} ${esc(sh[1])}</h2>`;
      h += `<p class="sub">Games: ${esc(sh[0])} ${v.games[0]} - ${v.games[1]} ${esc(sh[1])}</p>`;
      const tips = SC.insights(Sg, names);
      if (tips.length) h += `<div class="tips"><b>For the next game</b><ul>${tips.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></div>`;
      const row = (label, fn) => `<tr><td>${label}</td><td class="p0">${fn(Sg, 0)}</td><td class="p1">${fn(Sg, 1)}</td>` +
        (rows.length > gr.length ? `<td class="p0">${fn(Sm, 0)}</td><td class="p1">${fn(Sm, 1)}</td>` : "") + "</tr>";
      h += `<table class="stats"><tr><th></th><th class="p0">${esc(sh[0])}</th><th class="p1">${esc(sh[1])}</th>` +
           (rows.length > gr.length ? `<th class="p0">${esc(sh[0])}<br><small>match</small></th><th class="p1">${esc(sh[1])}<br><small>match</small></th>` : "") + "</tr>";
      h += row("Points won", (S, p) => S[p].won);
      h += row("On own serve", (S, p) => SC.pct(S[p].serve));
      h += row("On the other's serve", (S, p) => SC.pct(S[p].recv));
      h += row(`First ${SC.FIRST_K} points`, (S, p) => SC.pct(S[p].start));
      h += row("Won the next after losing one", (S, p) => SC.pct(S[p].bounce));
      h += row("Most in a row", (S, p) => S[p].run[0]);
      h += row("Serve turns: lost both", (S, p) => `${S[p].turns[2]} of ${S[p].turns[0] + S[p].turns[1] + S[p].turns[2]}`);
      h += "</table>";
      h += `<div class="row"><button class="b0" data-watch="0">Watch ${esc(sh[0])}'s points</button><button class="b1" data-watch="1">Watch ${esc(sh[1])}'s points</button></div>`;
      h += `<div class="row"><button id="gr-serves">Serves this game</button></div>`;
      $("#gr-body").innerHTML = h;
      $$("#gr-body [data-watch]").forEach((b) => { b.onclick = () => { Review.open(rec, { winner: +b.dataset.watch, game: g }, true); }; });
      $("#gr-serves").onclick = () => Serves.open(rec, g);
      $("#gamereport").classList.add("on");
      $("#gr-close").textContent = v.tag === "MATCH" ? "Match report" : "Back to the match";
      $("#gr-close").onclick = () => { $("#gamereport").classList.remove("on"); if (v.tag === "MATCH") Report.showMatch(rec); };
    },

    text(rec) {
      const m = new SC.Match(rec.setup || rec.setup0, rec.history);
      const where = rec.points.map((p) => [p.clip ? fmt(p.clip.a) : "-", p.found ? "clip" : (p.clip ? "clip (no ball seen)" : "no clip")]);
      const head = [`Played: ${new Date(rec.created).toLocaleString()}` + (rec.practice ? `   (practice with ${rec.source})` : "")];
      return SC.reportText(m, head, where, ["at", "clip"], ["at = when the point started, in the recording (minutes:seconds)."], rec.lets.length);
    },
    showMatch(rec) {
      Review.current = rec;
      $("#report-text").textContent = this.text(rec);
      $("#report-title").textContent = `${rec.names[0]} vs ${rec.names[1]}`;
      show("report");
    },
  };

  // ================================================================== REVIEW
  const Review = {
    current: null, practice: null, filter: {}, fromLive: false,
    open(rec, filter, fromLive) {
      this.current = rec; this.filter = filter || {}; this.fromLive = !!fromLive;
      $("#gamereport").classList.remove("on");
      this.render();
      // from a live match: on top of the camera screen, so the camera and the ball finder keep going
      if (this.fromLive && Live.rec === rec && !Live.ended) $("#review").classList.add("on", "float");
      else show("review");
    },
    render() {
      const rec = this.current, m = new SC.Match(rec.setup || rec.setup0, rec.history);
      const sh = SC.shortNames(rec.names);
      const games = [...new Set(rec.points.map((p) => m.view(p.k).game_no))];
      const f = this.filter;
      let chips = `<button data-f="all" class="${f.winner === undefined && !f.game ? "on" : ""}">All</button>`;
      chips += [0, 1].map((p) => `<button data-f="w${p}" class="b${p} ${f.winner === p ? "on" : ""}">${esc(sh[p])} won</button>`).join("");
      chips += games.map((g) => `<button data-f="g${g}" class="${f.game === g ? "on" : ""}">Game ${g}</button>`).join("");
      $("#rv-chips").innerHTML = chips;
      $$("#rv-chips button").forEach((b) => { b.onclick = () => {
        const x = b.dataset.f;
        if (x === "all") this.filter = {};
        else if (x[0] === "w") this.filter = Object.assign({}, this.filter, { winner: this.filter.winner === +x[1] ? undefined : +x[1] });
        else this.filter = Object.assign({}, this.filter, { game: this.filter.game === +x.slice(1) ? undefined : +x.slice(1) });
        this.render();
      }; });
      const list = rec.points.filter((p) => (f.winner === undefined || p.winner === f.winner) && (!f.game || m.view(p.k).game_no === f.game));
      $("#rv-list").innerHTML = list.map((p) => {
        const a = m.view(p.k + 1, true), b = m.view(p.k);
        return `<li data-k="${p.k}"><span class="who b${p.winner}">${esc(sh[p.winner])}</span>` +
               `<span class="sc">${a.points[0]}-${a.points[1]}</span><span class="g">game ${b.game_no}</span>` +
               `<span class="sv">${b.server !== null ? "serve: " + esc(sh[b.server]) : ""}</span>${p.clip ? "" : '<span class="nc">no clip</span>'}</li>`;
      }).join("") || "<li class='empty'>No points.</li>";
      $$("#rv-list li[data-k]").forEach((li) => { li.onclick = () => this.playFrom(list, +li.dataset.k); });
      $("#rv-title").textContent = `${rec.names[0]} vs ${rec.names[1]}`;
      $("#rv-playall").onclick = () => { if (list.length) this.playFrom(list, list[0].k, true); };
    },
    playFrom(list, k, all) {
      const i = list.findIndex((p) => p.k === k);
      const next = () => { if (all && i + 1 < list.length) this.playFrom(list, list[i + 1].k, true); };
      Player.play(this.current, k, next);
    },
    back() {
      Player.stop();
      const rv = $("#review");
      if (rv.classList.contains("float")) {
        rv.classList.remove("on", "float");
        if (Live.ended) Report.showMatch(this.current);
        return;
      }
      Report.showMatch(this.current);
    },
  };

  // ================================================================== SERVE PICTURES
  // Per game, all of a player's serves drawn on top of each other on the table picture
  // (serves.js finds them in the ball tracking). Tap a path to play that serve.
  const tablePics = new Map();   // match id -> the empty-table picture (JPEG blob)
  async function tablePicture(rec) {
    let blob = tablePics.get(rec.id);
    if (!blob && rec.tablePic && !rec.practice) { try { blob = await ST.getFile(rec.tablePic); } catch (e) { /* */ } }
    if (!blob) return null;
    try { return await createImageBitmap(blob); } catch (e) { return null; }
  }
  /** the points as the serve finder needs them (who served, from which end, the clip) */
  function servePoints(rec) {
    const m = new SC.Match(rec.setup || rec.setup0, rec.history);
    const stayed = m.setup.stayed || [];
    const out = [];
    for (const p of rec.points) {
      if (!p.clip || p.undone || p.k >= rec.history.length) continue;
      const v = m.view(p.k);
      if (v.server !== 0 && v.server !== 1) continue;
      out.push({ k: p.k, game: v.game_no, server: v.server, dir: v.server === v.left ? 1 : -1, won_by_server: p.winner === v.server,
                 score: `${v.points[0]}-${v.points[1]}`, t0: p.clip.a, t1: p.clip.b,
                 post: !!(v.deciding && Math.max(v.points[0], v.points[1]) >= 5), stayed: stayed.includes(v.game_no) });
    }
    return out;
  }
  const KIND_BTN = [["normal", "Normal"], ["return_error", "Return missed (gold)"], ["ace", "ACE (stars)"], ["fault", "Serve fault (skulls)"]];

  const Serves = {
    rec: null, data: null, game: null, sel: null, bg: null, ball: null, hits: {}, base: null, choosing: false,

    /** find the serves again (while the match's ball tracking is still on the phone), else the kept ones */
    async compute(rec) {
      if (!(Live.rec === rec && Live.worker && rec.det && rec.video)) return rec.serves || null;
      const geo = V.geometry(rec.video.w, rec.video.h, rec.det);
      const res = await Live.ask({ type: "serves", points: servePoints(rec), zone: SV.serveZone(rec.det.corners, geo.ball), marks: rec.serveMarks || [] });
      rec.serves = res.games;
      return rec.serves;
    },

    async open(rec, game) {
      this.rec = rec; this.sel = null; this.choosing = false; this.base = null;
      $("#serves").classList.add("on");
      $("#sv-games").innerHTML = "";
      $("#sv-note").textContent = "";
      $("#sv-save").style.display = "none";
      $("#sv-title").textContent = "Serves";
      $("#sv-body").innerHTML = `<p class="sub">Finding the serves...</p>`;
      let data = null;
      try { data = await this.compute(rec); } catch (e) { console.error(e); }
      if (rec !== this.rec) return;
      this.bg = await tablePicture(rec);
      const games = data ? Object.keys(data).map(Number).sort((a, b) => a - b) : [];
      if (!games.length || !this.bg || !rec.det) {
        $("#sv-body").innerHTML = `<p>No serve pictures for this match.</p><p class="sub">The phone finds the serves in the ball tracking while it records the match. ` +
          `Matches recorded before this version of the app, and points without a clip, have none.</p>`;
        return;
      }
      this.data = data;
      this.ball = V.geometry(rec.video.w, rec.video.h, rec.det).ball;
      this.game = games.includes(game) ? game : games[games.length - 1];
      $("#sv-games").innerHTML = games.length > 1 ? games.map((g) => `<button data-g="${g}" class="${g === this.game ? "on" : ""}">Game ${g}</button>`).join("") : "";
      $$("#sv-games button").forEach((b) => { b.onclick = () => { this.game = +b.dataset.g; this.sel = null; this.choosing = false;
        $$("#sv-games button").forEach((o) => o.classList.toggle("on", o === b)); this.render(); }; });
      $("#sv-save").style.display = "";
      this.render();
    },

    close() { $("#serves").classList.remove("on"); this.sel = null; },

    /** the game's data with the notes the match already knows (served in the other order, ends) */
    gameData() {
      const gd = this.data[this.game];
      const setup = this.rec.setup || this.rec.setup0 || {};
      return Object.assign({}, gd, { swapped: gd.swapped || (setup.swapped || []).includes(this.game) });
    },

    render() {
      const rec = this.rec, gd = this.gameData(), names = rec.names;
      $("#sv-title").textContent = SV.titleOf(this.game);
      $("#sv-note").textContent = SV.notes(gd, names).join(" ");
      let h = `<div class="sv-legend">${["line", "dash", "gold", "star", "skull"].map((w, i) =>
        `<span><canvas data-lg="${w}"></canvas>${["won", "lost", "won - return missed", "ACE - not touched", "serve fault"][i]}</span>`).join("")}</div>`;
      h += `<p class="sub small">Solid = the server won the point, dashed = lost it. Dot = where the serve was hit, numbered circle = where the camera lost the ball. <b>Tap a path to play that serve.</b></p>`;
      for (const p of [0, 1]) {
        const [lst, served] = gd.players[p];
        h += `<div class="sv-player" style="border-left-color:${SV.BLUE_RED[p]}">` +
             `<div class="sv-head" style="color:${p ? "#ff6b6b" : "#64a8ff"}"><b>${esc(names[p])}</b> - ${lst.length} of ${served} serves found</div>` +
             `<canvas class="sv-panel" data-p="${p}"></canvas><div class="sv-sel" data-p="${p}"></div>` +
             `<div class="sv-items">${lst.length ? SV.items(lst).map((t, i) => `<button data-p="${p}" data-i="${i}" class="k-${lst[i].kind || "normal"}">${esc(t)}</button>`).join("") : '<span class="sub">no serve found</span>'}</div></div>`;
      }
      h += `<p class="sub small">Paths as the camera sees them (one camera): how high and how far each serve travels, not where it bounced.</p>`;
      $("#sv-body").innerHTML = h;
      const dpr = window.devicePixelRatio || 1;
      $$("#sv-body canvas[data-lg]").forEach((c) => {
        c.width = Math.round(40 * dpr); c.height = Math.round(22 * dpr);
        const g = c.getContext("2d");
        SV.symbol(g, c.dataset.lg, 3 * dpr, 11 * dpr, "#9aa7b8", 0.95 * dpr);
      });
      $$("#sv-body .sv-items button").forEach((b) => { b.onclick = () => this.select(+b.dataset.p, +b.dataset.i, true); });
      $$("#sv-body canvas.sv-panel").forEach((c) => {
        const p = +c.dataset.p;
        c.onclick = (e) => {
          const r = c.getBoundingClientRect();
          const x = (e.clientX - r.left) * c.width / r.width, y = (e.clientY - r.top) * c.height / r.height;
          const i = SV.hitTest(this.hits[p] || [], x, y, 24 * (c.width / r.width));
          if (i >= 0) this.select(p, i, true);
          else if (this.sel) { this.sel = null; this.choosing = false; this.drawPanels(); this.renderSel(); }
        };
      });
      this.drawPanels();
      this.renderSel();
    },

    drawPanels() {
      const gd = this.data[this.game], dpr = window.devicePixelRatio || 1;
      for (const c of $$("#sv-body canvas.sv-panel")) {
        const p = +c.dataset.p, cssW = c.clientWidth || 340, W = Math.round(cssW * dpr);
        if (!this.base || this.base.W !== W) this.base = SV.panelBase(this.bg, this.ball, this.rec.video, W);
        const u = dpr * Math.max(0.6, Math.min(1, cssW / 1000));
        const hl = this.sel && this.sel.p === p ? this.sel.i : null;
        const out = SV.drawPanel(this.base, gd.players[p][0], p, u, hl);
        c.width = W; c.height = this.base.H;
        c.getContext("2d").drawImage(out.canvas, 0, 0);
        this.hits[p] = out.hits;
      }
    },

    renderSel() {
      const gd = this.data[this.game];
      for (const el of $$("#sv-body .sv-sel")) {
        const p = +el.dataset.p;
        if (!this.sel || this.sel.p !== p) { el.innerHTML = ""; continue; }
        const sv = gd.players[p][0][this.sel.i];
        const text = SV.items(gd.players[p][0])[this.sel.i];
        let h = `<div class="row wrap"><span class="sv-what">Serve ${esc(text)}${sv.by_you ? " - marked by you" : ""}</span>` +
                `<button data-act="play">Play</button><button data-act="mark">Change marking</button></div>`;
        if (this.choosing) h += `<div class="row wrap sv-kinds">${KIND_BTN.map(([k, l]) => `<button data-kind="${k}" class="${(sv.kind || "normal") === k ? "on" : ""}">${l}</button>`).join("")}</div>`;
        el.innerHTML = h;
        $("[data-act=play]", el).onclick = () => this.play();
        $("[data-act=mark]", el).onclick = () => { this.choosing = !this.choosing; this.renderSel(); };
        $$("[data-kind]", el).forEach((b) => { b.onclick = () => this.mark(b.dataset.kind); });
      }
      $$("#sv-body .sv-items button").forEach((b) => b.classList.toggle("on", !!this.sel && +b.dataset.p === this.sel.p && +b.dataset.i === this.sel.i));
    },

    select(p, i, play) {
      this.sel = { p, i }; this.choosing = false;
      this.drawPanels();
      this.renderSel();
      if (play) this.play();
    },

    /** that serve on video: from the ball in the server's hand to the end of the point */
    play() {
      if (!this.sel) return;
      const sv = this.data[this.game].players[this.sel.p][0][this.sel.i];
      const pt = this.rec.points[sv.k];
      if (!pt || !pt.clip) { toast("This serve's point has no clip."); return; }
      const text = SV.items(this.data[this.game].players[this.sel.p][0])[this.sel.i];
      Player.play(this.rec, sv.k, null, { from: sv.t[0] - 2.0, title: `${first(this.rec.names[this.sel.p])}'s serve ${text} (game ${this.game})` });
    },

    /** your own marking of a serve (kept when the serves are found again) */
    async mark(kind) {
      const sv = this.data[this.game].players[this.sel.p][0][this.sel.i];
      sv.kind = kind; sv.by_you = true;
      const rec = this.rec;
      rec.serveMarks = (rec.serveMarks || []).filter((m) => Math.abs(m.t - sv.t[0]) >= 0.5).concat([{ t: sv.t[0], kind }]);
      rec.serves = this.data;
      this.choosing = false;
      this.render();
      if (!rec.practice) { try { await ST.putMatch(rec); } catch (e) { console.error(e); } }
    },

    savePicture() {
      if (!this.data || !this.bg) return;
      const rec = this.rec;
      const c = SV.picture(this.bg, this.ball, rec.video, this.gameData(), rec.names, SV.titleOf(this.game));
      c.toBlob((b) => { if (b) shareBlob(b, `${rec.names[0]} vs ${rec.names[1]} - game ${this.game} serves.png`); }, "image/png");
    },
  };

  // ================================================================== MATCH VIDEO (export)
  const Exporter = {
    busy: false, cancel: false,
    async make(rec) {
      if (this.busy) return;
      if (!window.MediaRecorder) { toast("This browser can't make videos."); return; }
      const pts = rec.points.filter((p) => p.clip);
      if (!pts.length) { toast("No clips to put together."); return; }
      const total = pts.reduce((s, p) => s + (p.clip.b - p.clip.a), 0);
      if (!(await confirmBox(`Make one video of all ${pts.length} points with the scoreboard? It takes about ${Math.ceil(total / 60)} minute(s) - keep the app open.`, "Make video", "Cancel"))) return;
      this.busy = true; this.cancel = false;
      show("export");
      const v = $("#ex-video"), c = $("#ex-canvas"), g = c.getContext("2d");
      const W = rec.video && rec.video.w ? Math.min(rec.video.w, 1920) : 1280;
      const H = rec.video && rec.video.h ? Math.round(W * rec.video.h / rec.video.w / 2) * 2 : 720;
      c.width = W; c.height = H;
      const mime = pickMime() || "";
      const stream = c.captureStream(30);
      // the sound: the hidden player -> the recording (set up once: an element can only be routed once)
      if (!this.audio) {
        try {
          const actx = new (window.AudioContext || window.webkitAudioContext)();
          const src = actx.createMediaElementSource(v), dst = actx.createMediaStreamDestination();
          src.connect(dst);
          this.audio = { actx, dst };
        } catch (e) { this.audio = { actx: null, dst: null }; }
      }
      const actx = this.audio.actx;
      if (this.audio.dst) this.audio.dst.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
      const chunks = [];
      const r = new MediaRecorder(stream, Object.assign(mime ? { mimeType: mime } : {}, { videoBitsPerSecond: H >= 1080 ? 10e6 : 6e6 }));
      r.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      const stopped = new Promise((res) => { r.onstop = res; });
      const m = new SC.Match(rec.setup || rec.setup0, rec.history);
      let done = 0;
      r.start(1000); r.pause();
      try {
        for (const pt of pts) {
          if (this.cancel) break;
          const before = m.view(pt.k), afterV = m.view(pt.k + 1, true);
          const endT = boardSwitch(pt);
          for (const p of piecesOf(rec, pt.clip.a, pt.clip.b)) {
            const u = await fileURL(rec, p.file);
            if (!u) continue;
            if (v.src !== u) { v.src = u; await new Promise((ok) => { v.onloadedmetadata = ok; v.onerror = ok; }); }
            await new Promise((ok) => { const on = () => { v.removeEventListener("seeked", on); ok(); }; v.addEventListener("seeked", on); v.currentTime = p.from; });
            const paint = (mt) => {
              g.drawImage(v, 0, 0, W, H);
              const vv = p.at + (mt - p.from) >= endT ? afterV : before;
              BD.draw(g, vv, H / 1080, Math.round(24 * H / 1080), Math.round(24 * H / 1080));
            };
            paint(p.from);
            try { await v.play(); }
            catch (e) {   // a phone may refuse to play with sound here: carry on without it
              if (!v.muted) { v.muted = true; toast("The match video will have no sound on this phone."); }
              await v.play();
            }
            if (actx && actx.state === "suspended") await actx.resume();
            // record each video frame as the player shows it (not on the screen's timer), and only
            // once the picture is moving: else a clip starts frozen and the board runs ahead of it
            const useVFC = "requestVideoFrameCallback" in v;
            await new Promise((ok) => {
              let rec = false, last = performance.now(), finished = false;
              const finish = () => { if (finished) return; finished = true; clearInterval(dog); r.pause(); v.pause(); ok(); };
              const dog = setInterval(() => { if (v.ended || this.cancel || performance.now() - last > 4000) finish(); }, 500);
              const frame = (now, meta) => {
                if (finished) return;
                last = performance.now();
                const mt = meta && meta.mediaTime !== undefined ? meta.mediaTime : v.currentTime;
                paint(mt);
                if (!rec) { r.resume(); rec = true; }
                if (mt >= p.to - 0.02 || v.ended || this.cancel) { finish(); return; }
                next();
              };
              const next = () => (useVFC ? v.requestVideoFrameCallback(frame) : requestAnimationFrame(() => frame(0, null)));
              next();
            });
            done += p.to - p.from;
            $("#ex-progress").style.width = Math.min(100, 100 * done / total) + "%";
            $("#ex-text").textContent = `Point ${pt.k + 1} of ${rec.points.length} - ${Math.round(100 * done / total)}%`;
          }
        }
      } catch (e) { toast("The video stopped: " + e.message, 8000); }
      r.stop();
      await stopped;
      stream.getVideoTracks().forEach((t) => t.stop());
      this.busy = false;
      if (this.cancel) { Report.showMatch(rec); return; }
      const blob = new Blob(chunks, { type: r.mimeType || mime || "video/mp4" });
      const name = `${rec.names[0]} vs ${rec.names[1]} - match.${extOf(blob.type)}`;
      if (!rec.practice) { try { await ST.putFile(rec.id + "-match", blob); rec.matchVideo = { size: blob.size, mime: blob.type, name }; await ST.putMatch(rec); } catch (e) { /* storage */ } }
      this.lastBlob = { blob, name };
      $("#ex-text").textContent = `Done: ${name} (${Math.round(blob.size / 1e6)} MB).`;
      $("#ex-share").style.display = "";
    },
  };

  async function shareBlob(blob, name) {
    const file = new File([blob], name, { type: blob.type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e && e.name === "AbortError") return; }
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  // ================================================================== HOME
  const Home = {
    async render() {
      let list = [];
      try { list = (await ST.allMatches()) || []; } catch (e) { /* */ }
      list.sort((a, b) => (a.created < b.created ? 1 : -1));
      $("#matches").innerHTML = list.map((r) => {
        const m = new SC.Match(r.setup || r.setup0, r.history || []);
        const v = m.view();
        const res = v.winner !== null ? `${first(r.names[v.winner])} won ${Math.max(...v.games)}-${Math.min(...v.games)}` : `${v.games[0]}-${v.games[1]} in games, ${v.points[0]}-${v.points[1]}`;
        return `<li data-id="${r.id}"><b>${esc(r.names[0])} vs ${esc(r.names[1])}</b><span>${new Date(r.created).toLocaleDateString()} - ${esc(res)}</span></li>`;
      }).join("") || "<li class='empty'>No matches yet.</li>";
      $$("#matches li[data-id]").forEach((li) => { li.onclick = async () => { const r = await ST.getMatch(li.dataset.id); if (r) Report.showMatch(r); }; });
      const est = await ST.estimate();
      $("#storage").textContent = est ? `Phone storage used by the app: ${(est.usage / 1e9).toFixed(2)} GB of ${(est.quota / 1e9).toFixed(0)} GB allowed.` : "";
    },
  };

  async function deleteMatch(rec) {
    if (!(await confirmBox(`Delete ${rec.names[0]} vs ${rec.names[1]} and all its video from the phone? This can't be undone.`, "Delete", "Keep"))) return;
    for (const f of rec.files || []) { try { await ST.delFile(f.id); } catch (e) { /* */ } }
    try { await ST.delFile(rec.id + "-match"); } catch (e) { /* */ }
    try { await ST.delFile(rec.id + "-table"); } catch (e) { /* */ }
    await ST.delMatch(rec.id);
    Home.render();
    show("home");
  }

  // ================================================================== wiring
  function wire() {
    $("#go-new").onclick = () => openSetup("live");
    $("#go-practice").onclick = () => openSetup("practice");
    $("#go-help").onclick = () => show("help");
    $$(".go-home").forEach((b) => { b.onclick = () => { Player.stop(); Home.render(); show("home"); }; });
    $("#p1").oninput = $("#p2").oninput = updateSetupLabels;
    $("#setup-start").onclick = () => startFromSetup();
    $("#tap-left").onclick = () => Live.tap(0);
    $("#tap-right").onclick = () => Live.tap(1);
    $("#btn-undo").onclick = () => Live.undo();
    $("#btn-let").onclick = () => Live.let_();
    $("#btn-start").onclick = () => Live.begin();
    $("#btn-report").onclick = () => { const v = Live.match.view(); if (Live.match.history.length) Report.showGame(Live, Object.assign({}, v, { tag: "", game_no: Live.match.view(Live.match.history.length - 1).game_no })); };
    $("#btn-end").onclick = () => Live.end(true);
    $("#btn-leave").onclick = () => Live.leave();
    $("#btn-table").onclick = () => { Live.det = null; Live.findTable(); };
    $("#pv-close").onclick = () => Player.stop();
    $("#pv-slow").onclick = () => { Player.rate = Player.rate === 1 ? 0.5 : 1; $("#pv").playbackRate = Player.rate; $("#pv-slow").classList.toggle("on", Player.rate !== 1); };
    $("#pv-replay").onclick = () => { $("#pv").pause(); if (Player.last) Player.play(...Player.last); };
    $("#sv-close").onclick = $("#sv-done").onclick = () => Serves.close();
    $("#sv-save").onclick = () => Serves.savePicture();
    $("#rp-serves").onclick = () => Serves.open(Review.current, null);
    $("#rv-back").onclick = () => Review.back();
    $("#rp-watch").onclick = () => Review.open(Review.current, {});
    $("#rp-video").onclick = () => Exporter.make(Review.current);
    $("#rp-share").onclick = () => { const r = Review.current; shareBlob(new Blob([Report.text(r)], { type: "text/plain" }), `${r.names[0]} vs ${r.names[1]} - report.txt`); };
    $("#rp-delete").onclick = () => deleteMatch(Review.current);
    $("#rp-savevideo").onclick = async () => {
      const r = Review.current;
      const b = await ST.getFile(r.id + "-match");
      if (!b) { toast("Make the match video first."); return; }
      shareBlob(b, r.matchVideo && r.matchVideo.name || "match." + extOf(b.type));
    };
    $("#ex-cancel").onclick = () => { Exporter.cancel = true; };
    $("#ex-share").onclick = () => { if (Exporter.lastBlob) shareBlob(Exporter.lastBlob.blob, Exporter.lastBlob.name); };
    $("#ex-back").onclick = () => { Exporter.cancel = true; if (!Exporter.busy) Report.showMatch(Review.current); };
    window.addEventListener("resize", () => { if ($("#live").classList.contains("on")) { Live.drawOverlay(); Live.drawBoard(); } });
    window.addEventListener("beforeunload", (e) => { if (Live.started && !Live.ended) { e.preventDefault(); e.returnValue = ""; } });
  }

  window.addEventListener("DOMContentLoaded", async () => {
    wire();
    Home.render();
    show("home");
    ST.persist();
    if ("serviceWorker" in navigator && location.protocol === "https:") {
      // a new version of the app was fetched: use it straight away (only from the home screen)
      const had = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (!had) return;
        if ($("#home").classList.contains("on") && !Live.started) location.reload();
        else toast("A new version of the app is ready: it starts the next time you open the app.", 6000);
      });
      navigator.serviceWorker.register("sw.js").catch(() => {});
    }
    // the table finder is big: start loading it in the background
    setTimeout(() => TB.load("lib/opencv.js").catch(() => {}), 1500);
  });

  window.TTApp = { Live, Review, Report, Exporter, Player, Home, Serves, servePoints };
})();
