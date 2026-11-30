// PitchPlayer: an audio player whose "slider" is the pitch contour itself.
//   - one or more traces, each = { label, color, url (audio), f0hz (array, null = unvoiced), frameSec, span,
//                                  segments (optional: [{char, start, end, reliable}] from the server) }
//   - span "full":   x axis = the whole recording (0 .. duration)        -> a single recording
//     span "voiced": x axis = the speech part only (+ padding)           -> comparison
//   - time -> x is piecewise linear through "knots". Without syllable timings there are two knots (start, end),
//     i.e. one straight stretch. In a comparison where every trace has the same syllables, each syllable is a knot
//     pair, so syllable k of every trace is stretched onto the same slot (slot widths follow the LAST trace, the
//     reference): your 麻 sits right above its 麻, while the pitch movement inside a syllable is left untouched.
//   - y axis = semitones relative to each trace's own median pitch (removes male/female register, keeps range)
//   - a vertical cursor follows the audio; click/drag to seek; click a syllable label to play just that syllable
// No server calls here; app.js supplies the data.

const PitchPlayer = (() => {
  const all = new Set();                               // so starting one player pauses every other one
  let rate = 1;                                        // playback speed shared by all players (pitch is preserved)

  function semitones(f0hz) {
    const v = f0hz.filter((x) => x);
    if (!v.length) return f0hz.map(() => null);
    const s = [...v].sort((a, b) => a - b), med = s[s.length >> 1];
    return f0hz.map((x) => (x ? 12 * Math.log2(x / med) : null));
  }

  // first/last voiced frame, ignoring blips shorter than 3 frames (noise often makes a 1-2 frame "voiced" spot)
  function voicedSpan(f0hz, frameSec) {
    let first = -1, last = -1, run = 0;
    for (let i = 0; i <= f0hz.length; i++) {
      if (i < f0hz.length && f0hz[i]) { run++; continue; }
      if (run >= 3) { if (first < 0) first = i - run; last = i - 1; }
      run = 0;
    }
    const dur = f0hz.length * frameSec;
    if (first < 0) return [0, dur];
    return [Math.max(0, first * frameSec - 0.15), Math.min(dur, (last + 1) * frameSec + 0.15)];
  }

  // piecewise-linear interpolation through increasing knots xs -> ys (clamped at both ends)
  function interp(x, xs, ys) {
    if (x <= xs[0]) return ys[0];
    for (let i = 1; i < xs.length; i++) {
      if (x <= xs[i]) return ys[i - 1] + (ys[i] - ys[i - 1]) * (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
    }
    return ys[ys.length - 1];
  }

  function increasing(a, eps = 1e-3) {                 // make knots strictly increasing (zero-length pieces break interp)
    const out = [...a];
    for (let i = 1; i < out.length; i++) if (out[i] <= out[i - 1]) out[i] = out[i - 1] + eps;
    return out;
  }

  class Player {
    constructor(root, { traces, height = 170, title = "" }) {
      this.root = root; root.textContent = ""; root.classList.add("pp");
      this.active = 0; this.stopAt = null;
      this.traces = traces.map((t) => {
        const audio = new Audio(t.url); audio.preload = "auto";
        const st = semitones(t.f0hz);
        const dur = t.f0hz.length * t.frameSec;
        let [t0, t1] = t.span === "voiced" ? voicedSpan(t.f0hz, t.frameSec) : [0, dur];
        const segs = t.segments && t.segments.length ? t.segments : null;
        if (segs && t.span === "voiced") {             // never cut a syllable off the plot
          t0 = Math.max(0, Math.min(t0, segs[0].start - 0.05));
          t1 = Math.min(dur, Math.max(t1, segs[segs.length - 1].end + 0.05));
        }
        return { ...t, segments: segs, audio, st, dur, t0, t1: Math.max(t1, t0 + 0.05) };
      });
      this.setupKnots();
      const m = Math.max(4, ...this.traces.flatMap((t) => t.st.filter((x) => x !== null).map(Math.abs)));
      this.range = Math.min(15, Math.ceil(m + 1));      // symmetric y range in semitones, shared by all traces

      const bar = document.createElement("div"); bar.className = "pp-bar";
      if (title) { const h = document.createElement("span"); h.className = "pp-title"; h.textContent = title; bar.append(h); }
      this.buttons = this.traces.map((t, i) => {
        const b = document.createElement("button"); b.type = "button";
        b.style.setProperty("--c", t.color);
        b.addEventListener("click", () => this.toggle(i));
        bar.append(b); return b;
      });
      this.time = document.createElement("span"); this.time.className = "pp-time"; bar.append(this.time);
      this.canvas = document.createElement("canvas"); this.canvas.style.height = height + "px";
      this.canvas.tabIndex = 0; this.canvas.setAttribute("role", "slider");
      this.canvas.setAttribute("aria-label",
        "Playback position (click or drag to seek, click a character label to play that syllable, arrow keys to step, space to play)");
      root.append(bar, this.canvas);

      for (const [i, t] of this.traces.entries()) {
        t.audio.addEventListener("play", () => { this.active = i; this.loop(); this.syncButtons(); });
        for (const ev of ["pause", "ended"]) t.audio.addEventListener(ev, () => this.syncButtons());
        for (const ev of ["seeked", "loadedmetadata"]) t.audio.addEventListener(ev, () => this.draw());
      }
      this.bindSeeking();
      this.onResize = () => this.draw(); window.addEventListener("resize", this.onResize);
      all.add(this);
      this.syncButtons();
    }

    // knots: per trace, times tau[] and the matching x fractions X[] (0..1)
    setupKnots() {
      const segs = this.traces.map((t) => t.segments);
      const n = segs[0] ? segs[0].length : 0;
      this.bySyllable = this.traces.length > 1 && n > 0 && segs.every((s) => s && s.length === n);
      for (const t of this.traces) {
        t.tau = this.bySyllable
          ? increasing([t.t0, ...t.segments.map((s) => s.start), t.segments[n - 1].end, t.t1])
          : [t.t0, t.t1];
      }
      const base = this.traces[this.traces.length - 1].tau;       // slot widths follow the reference
      const X = base.map((v) => (v - base[0]) / (base[base.length - 1] - base[0]));
      for (const t of this.traces) t.X = this.bySyllable ? X : [0, 1];
    }

    get cur() { return this.traces[this.active]; }

    play(i = this.active) {
      for (const p of all) p.pauseAll();
      const t = this.traces[i]; this.active = i; this.stopAt = null;
      t.audio.playbackRate = rate;
      if (t.audio.ended || t.audio.currentTime >= t.t1 - 0.01 || t.audio.currentTime < t.t0) t.audio.currentTime = t.t0;
      t.audio.play().catch(() => {});
    }
    playSegment(k, i = this.active) {
      const t = this.traces[i], s = t.segments && t.segments[k];
      if (!s) return;
      for (const p of all) p.pauseAll();
      this.active = i;
      t.audio.playbackRate = rate;
      t.audio.currentTime = s.start;
      this.stopAt = s.end;
      t.audio.play().catch(() => {});
    }
    pauseAll() { this.traces.forEach((t) => t.audio.pause()); }
    toggle(i) { const a = this.traces[i].audio; if (!a.paused) a.pause(); else this.play(i); }

    syncButtons() {
      this.traces.forEach((t, i) => {
        this.buttons[i].textContent = (t.audio.paused ? "▶ " : "⏸ ") + t.label;
        this.buttons[i].classList.toggle("on", i === this.active);
      });
      this.draw();
    }

    loop() {
      cancelAnimationFrame(this.raf);
      const step = () => {
        this.draw();
        const a = this.cur.audio;
        if (!a.paused && this.stopAt !== null && a.currentTime >= this.stopAt) { a.pause(); this.stopAt = null; }
        if (!a.paused && this.cur.span === "voiced" && a.currentTime >= this.cur.t1) a.pause();  // end of speech
        if (!a.paused) this.raf = requestAnimationFrame(step);
      };
      this.raf = requestAnimationFrame(step);
    }

    // plot geometry (CSS pixels; the backing store is scaled for sharp lines on HiDPI screens)
    geom() {
      const c = this.canvas, dpr = window.devicePixelRatio || 1;
      const W = c.clientWidth || 600, H = c.clientHeight || 170;
      if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
        c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
      }
      const band = this.cur.segments ? 22 : 0;        // strip at the top for the syllable labels
      return { W, H, dpr, L: 44, R: 10, T: 10 + band, B: 18, band };
    }
    xOf(t, tr, g) { return g.L + interp(t, tr.tau, tr.X) * (g.W - g.L - g.R); }
    tOf(x, tr, g) { return interp((x - g.L) / (g.W - g.L - g.R), tr.X, tr.tau); }
    yOf(st, g) {
      const s = Math.max(-this.range, Math.min(this.range, st));
      return g.T + (1 - (s + this.range) / (2 * this.range)) * (g.H - g.T - g.B);
    }
    segmentAt(x, g) {
      const segs = this.cur.segments || [];
      return segs.findIndex((s) => x >= this.xOf(s.start, this.cur, g) && x < this.xOf(s.end, this.cur, g));
    }

    draw() {
      const g = this.geom(), ctx = this.canvas.getContext("2d");
      ctx.setTransform(g.dpr, 0, 0, g.dpr, 0, 0);
      ctx.clearRect(0, 0, g.W, g.H);
      ctx.font = "11px system-ui, sans-serif"; ctx.textBaseline = "middle"; ctx.textAlign = "right";
      const stepSt = this.range > 8 ? 6 : 3;
      for (let s = -Math.floor(this.range / stepSt) * stepSt; s <= this.range; s += stepSt) {
        const y = this.yOf(s, g);
        ctx.strokeStyle = s === 0 ? "rgba(128,128,128,.7)" : "rgba(128,128,128,.25)"; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(g.L, y); ctx.lineTo(g.W - g.R, y); ctx.stroke();
        ctx.fillStyle = "rgba(128,128,128,.95)";
        ctx.fillText((s > 0 ? "+" : "") + s + " st", g.L - 5, y);
      }
      this.drawSyllables(ctx, g);
      // contours; the active one drawn last so it sits on top
      const order = this.traces.map((_, i) => i).filter((i) => i !== this.active).concat(this.active);
      for (const i of order) {
        const tr = this.traces[i];
        ctx.strokeStyle = tr.color; ctx.lineWidth = 2.5; ctx.lineJoin = "round"; ctx.lineCap = "round";
        let open = false;
        ctx.beginPath();
        tr.st.forEach((s, k) => {
          const t = k * tr.frameSec;
          if (s === null || t < tr.t0 || t > tr.t1) { open = false; return; }
          const x = this.xOf(t, tr, g), y = this.yOf(s, g);
          if (open) ctx.lineTo(x, y); else { ctx.moveTo(x, y); ctx.lineTo(x + 0.01, y); open = true; }
        });
        ctx.stroke();
      }
      // cursor of the active trace
      const tr = this.cur, tc = Math.min(Math.max(tr.audio.currentTime, tr.t0), tr.t1), x = this.xOf(tc, tr, g);
      ctx.strokeStyle = "#16a34a"; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(x, g.T - 4); ctx.lineTo(x, g.H - g.B + 2); ctx.stroke();
      const s = tr.st[Math.round(tc / tr.frameSec)];
      if (s != null) { ctx.fillStyle = "#16a34a"; ctx.beginPath(); ctx.arc(x, this.yOf(s, g), 4.5, 0, 7); ctx.fill(); }
      const multi = this.traces.length > 1;
      ctx.fillStyle = "rgba(128,128,128,.95)"; ctx.textBaseline = "middle";
      ctx.textAlign = "left"; ctx.fillText(multi ? "start of speech" : "0 s", g.L, g.H - 7);
      ctx.textAlign = "right";
      ctx.fillText(multi ? (this.bySyllable ? "aligned by syllable" : "end of speech") : tr.t1.toFixed(1) + " s", g.W - g.R, g.H - 7);
      this.time.textContent = `${(tc - tr.t0).toFixed(2)} / ${(tr.t1 - tr.t0).toFixed(2)} s`;
      this.canvas.setAttribute("aria-valuetext", this.time.textContent);
    }

    // dashed dividers between syllables and a label per syllable (grey "?" = the alignment is not trustworthy there)
    drawSyllables(ctx, g) {
      const tr = this.cur;
      if (!tr.segments) return;
      const playingK = !tr.audio.paused ? tr.segments.findIndex((s) => tr.audio.currentTime >= s.start && tr.audio.currentTime < s.end) : -1;
      ctx.save();
      ctx.setLineDash([3, 4]); ctx.strokeStyle = "rgba(128,128,128,.45)"; ctx.lineWidth = 1;
      tr.segments.forEach((s, k) => {
        const x0 = this.xOf(s.start, tr, g), x1 = this.xOf(s.end, tr, g);
        ctx.beginPath(); ctx.moveTo(x0, 2); ctx.lineTo(x0, g.H - g.B); ctx.stroke();
        if (k === tr.segments.length - 1) { ctx.beginPath(); ctx.moveTo(x1, 2); ctx.lineTo(x1, g.H - g.B); ctx.stroke(); }
      });
      ctx.restore();
      ctx.font = "15px system-ui, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      tr.segments.forEach((s, k) => {
        const xm = (this.xOf(s.start, tr, g) + this.xOf(s.end, tr, g)) / 2;
        ctx.fillStyle = k === playingK ? "#16a34a" : s.reliable ? "rgba(70,70,70,.95)" : "rgba(150,150,150,.8)";
        ctx.fillText(s.char + (s.reliable ? "" : "?"), xm, 12);
      });
      ctx.font = "11px system-ui, sans-serif";
    }

    bindSeeking() {
      const c = this.canvas;
      let dragging = false;
      const seek = (e) => {
        const g = this.geom(), r = c.getBoundingClientRect();
        this.stopAt = null;
        this.cur.audio.currentTime = this.tOf(e.clientX - r.left, this.cur, g);
        this.draw();
      };
      c.addEventListener("pointerdown", (e) => {
        const g = this.geom(), r = c.getBoundingClientRect();
        if (g.band && e.clientY - r.top < g.band + 4) {          // label strip: play that syllable
          const k = this.segmentAt(e.clientX - r.left, g);
          if (k >= 0) { this.playSegment(k); return; }
        }
        dragging = true; c.setPointerCapture(e.pointerId); seek(e);
      });
      c.addEventListener("pointermove", (e) => {
        if (dragging) { seek(e); return; }
        const g = this.geom(), r = c.getBoundingClientRect();
        c.style.cursor = g.band && e.clientY - r.top < g.band + 4 && this.segmentAt(e.clientX - r.left, g) >= 0 ? "pointer" : "ew-resize";
      });
      c.addEventListener("pointerup", () => { dragging = false; });
      c.addEventListener("pointercancel", () => { dragging = false; });
      c.addEventListener("keydown", (e) => {
        const a = this.cur.audio;
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          this.stopAt = null;
          a.currentTime = Math.min(this.cur.t1, Math.max(this.cur.t0, a.currentTime + (e.key === "ArrowLeft" ? -0.25 : 0.25)));
          this.draw(); e.preventDefault();
        } else if (e.key === " " || e.key === "Enter") { this.toggle(this.active); e.preventDefault(); }
      });
    }

    destroy() {
      this.pauseAll(); cancelAnimationFrame(this.raf);
      window.removeEventListener("resize", this.onResize); all.delete(this);
    }
  }

  return {
    Player,
    semitones,
    setRate(r) { rate = r; for (const p of all) p.traces.forEach((t) => { t.audio.playbackRate = r; }); },
    pauseAll() { for (const p of all) p.pauseAll(); },
  };
})();
