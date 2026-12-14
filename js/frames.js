/* TT Match phone app - gets the area around the table out of each video frame, scaled for the
 * ball finder. Copying a whole video frame back from the graphics chip is slow (25-30 ms), so the
 * crop and scale run on the graphics chip (WebGL2) and only the small result is read back, without
 * waiting for it (results arrive a frame or two later, tagged with their frame number).
 * Falls back to a plain 2D canvas where WebGL2 isn't available. */
(function (root) {
  "use strict";
  const VS = `#version 300 es
in vec2 p; out vec2 uv;
void main() { uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;
  // a box filter over each output pixel's footprint (about what ffmpeg's scaler does for a small
  // shrink): 3 x 3 bilinear taps spread over the footprint
  const FS = `#version 300 es
precision highp float;
in vec2 uv; uniform sampler2D tex; uniform vec4 reg; uniform vec2 foot; out vec4 o;
void main() {
  vec2 c = reg.xy + uv * reg.zw;
  vec3 s = vec3(0.0);
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) s += texture(tex, c + vec2(float(i), float(j)) * foot).rgb;
  o = vec4(s / 9.0, 1.0);
}`;

  class FrameGrabber {
    /** video: <video>; R: {x, y, w, h, W, H} (geometry.region, video pixels -> W x H) */
    constructor(video, R) {
      this.video = video; this.R = R; this.pending = []; this.pool = []; this.mode = "2d";
      try { this._initGL(); this.mode = "webgl2"; } catch (e) { this._init2D(); }
    }
    _init2D() {
      const c = document.createElement("canvas"); c.width = this.R.W; c.height = this.R.H;
      this.ctx = c.getContext("2d", { willReadFrequently: true });
      this.ctx.imageSmoothingQuality = "high";
    }
    _initGL() {
      const R = this.R, c = document.createElement("canvas");
      c.width = R.W; c.height = R.H;
      const gl = c.getContext("webgl2", { antialias: false, depth: false, stencil: false, alpha: false, preserveDrawingBuffer: false });
      if (!gl) throw new Error("no webgl2");
      const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; };
      const pr = gl.createProgram();
      gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS));
      gl.linkProgram(pr);
      if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr));
      gl.useProgram(pr);
      const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(pr, "p"); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      this.uReg = gl.getUniformLocation(pr, "reg"); this.uFoot = gl.getUniformLocation(pr, "foot");
      gl.viewport(0, 0, R.W, R.H);
      this.SZ = R.W * R.H * 4;
      this.pbos = [];
      for (let i = 0; i < 4; i++) { const p = gl.createBuffer(); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, p); gl.bufferData(gl.PIXEL_PACK_BUFFER, this.SZ, gl.STREAM_READ); this.pbos.push(p); }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      this.gl = gl; this.slot = 0; this.vw = 0; this.vh = 0;
    }
    _uniforms() {
      const v = this.video, R = this.R, gl = this.gl;
      if (v.videoWidth === this.vw && v.videoHeight === this.vh) return;
      this.vw = v.videoWidth; this.vh = v.videoHeight;
      // readPixels gives the bottom row first, so the framebuffer's bottom row samples the region's top
      gl.uniform4f(this.uReg, R.x / this.vw, R.y / this.vh, R.w / this.vw, R.h / this.vh);
      const sx = R.w / R.W, sy = R.h / R.H;   // source pixels per output pixel
      gl.uniform2f(this.uFoot, (sx / 3) / this.vw, (sy / 3) / this.vh);
    }
    /** a spare buffer for a frame (the worker hands them back) */
    give(buf) { if (buf && buf.byteLength === this.R.W * this.R.H * 4 && this.pool.length < 6) this.pool.push(buf); }
    _buffer() { const b = this.pool.pop(); return b ? new Uint8ClampedArray(b) : new Uint8ClampedArray(this.R.W * this.R.H * 4); }
    busy() { return this.pending.length >= 3; }
    /** Start getting frame f (the video's current frame). Returns false if still busy with earlier ones. */
    grab(f) {
      if (this.mode === "2d") {
        const R = this.R;
        this.ctx.drawImage(this.video, R.x, R.y, R.w, R.h, 0, 0, R.W, R.H);
        const im = this.ctx.getImageData(0, 0, R.W, R.H);
        this.pending.push({ f, data: im.data, done: true });
        return true;
      }
      if (this.busy()) return false;
      const gl = this.gl;
      this._uniforms();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.video);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      const pbo = this.pbos[this.slot++ % this.pbos.length];
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
      gl.readPixels(0, 0, this.R.W, this.R.H, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      this.pending.push({ f, pbo, sync });
      return true;
    }
    /** Frames that are ready, oldest first: [{f, data: Uint8ClampedArray RGBA, top row first}].
     * wait = true: wait for all of them (end of a video). */
    poll(wait) {
      const out = [];
      while (this.pending.length) {
        const q = this.pending[0];
        if (!q.done) {
          const gl = this.gl;
          const st = gl.clientWaitSync(q.sync, 0, 0);
          if (st === gl.TIMEOUT_EXPIRED && !wait) break;
          gl.deleteSync(q.sync);
          const data = this._buffer();
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, q.pbo);
          gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, data);
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
          q.data = data;
        }
        this.pending.shift();
        out.push({ f: q.f, data: q.data });
      }
      return out;
    }
    close() {
      if (this.gl) { const e = this.gl.getExtension("WEBGL_lose_context"); if (e) e.loseContext(); }
      this.gl = null; this.pending = [];
    }
  }
  root.TTFrames = { FrameGrabber };
})(typeof self !== "undefined" ? self : this);
