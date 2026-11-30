// Page logic: one button that toggles  idle -> recording -> processing -> idle.
const $ = (id) => document.getElementById(id);

// AudioWorklet that forwards every block of microphone samples to the main thread.
const WORKLET_SRC = `
class Tap extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) { const c = new Float32Array(ch); this.port.postMessage(c, [c.buffer]); }
    return true;
  }
}
registerProcessor("tap", Tap);`;

let state = "idle";                       // idle | recording | processing
let ctx = null, stream = null, node = null, chunks = [], lastUrl = null;

function setStatus(msg, cls = "") { const s = $("status"); s.textContent = msg; s.className = cls; }

function setState(next) {
  state = next;
  const b = $("mic");
  b.className = next;
  b.disabled = next === "processing";
  b.textContent = { idle: "🎤  Click to start recording", recording: "⏹  Click to stop and analyze",
                    processing: "…  Analyzing" }[next];
  if (next !== "recording") $("level").style.width = "0%";
  updateListenButton();
}

async function startRecording() {
  stopAllPlayback();                      // don't record the speakers
  setStatus("Asking for the microphone…");
  const proc = $("proc").checked;
  try {
    // Browser "voice call" processing (noise suppression, echo cancellation, auto gain) can distort pitch and
    // sounds, and the model was trained on clean studio audio, so it is OFF by default. Try both and compare.
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: proc, noiseSuppression: proc, autoGainControl: proc, channelCount: 1 } });
    ctx = new AudioContext();
    await ctx.resume();
    await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET_SRC], { type: "application/javascript" })));
  } catch (e) {
    cleanupAudio();
    setStatus("Could not start the microphone: " + e.message +
              " (the page must be opened as http://localhost:8000 and the mic permission allowed).", "err");
    return;
  }
  chunks = [];
  node = new AudioWorkletNode(ctx, "tap");
  node.port.onmessage = (e) => {
    chunks.push(e.data);
    let s = 0; for (let i = 0; i < e.data.length; i++) s += e.data[i] * e.data[i];
    $("level").style.width = Math.min(100, Math.sqrt(s / e.data.length) * 400) + "%";
  };
  const mute = ctx.createGain(); mute.gain.value = 0;       // keeps the node "pulled" without playing the mic back
  ctx.createMediaStreamSource(stream).connect(node);
  node.connect(mute); mute.connect(ctx.destination);
  setState("recording");
  setStatus("Recording… say the sentence, then click the button again.", "rec");
}

function cleanupAudio() {
  try { if (node) node.disconnect(); } catch (_) {}
  if (stream) stream.getTracks().forEach((t) => t.stop());
  if (ctx && ctx.state !== "closed") ctx.close();
  node = stream = ctx = null;
}

async function stopAndAnalyze() {
  setState("processing");
  const sr = ctx.sampleRate;
  cleanupAudio();
  const pcm = concatFloat32(chunks);
  const secs = pcm.length / sr;
  const wav = encodeWav(pcm, sr);
  if (lastUrl) URL.revokeObjectURL(lastUrl);
  lastUrl = URL.createObjectURL(new Blob([wav], { type: "audio/wav" }));
  $("player").src = lastUrl; $("download").href = lastUrl; $("rec-info").hidden = false;
  setStatus(`Sending ${secs.toFixed(1)} s of audio to the model…`);
  const text = $("text").value.trim();
  try {
    const r = await fetch("/api/analyze?text=" + encodeURIComponent(text), {
      method: "POST", headers: { "Content-Type": "audio/wav" }, body: wav });
    const j = await r.json();
    if (!r.ok) throw new Error(j.detail || r.statusText);
    render(j, text);
    Progress.record(j, text);
    setStatus(`Done in ${j.seconds_to_process} s.` + (j.peak < 0.02 ? "  ⚠ The recording is very quiet; check your microphone." : ""),
              j.peak < 0.02 ? "err" : "");
  } catch (e) {
    setStatus("Error: " + e.message, "err");
  }
  setState("idle");
}

$("mic").addEventListener("click", () => {
  if (state === "idle") startRecording();
  else if (state === "recording") stopAndAnalyze();
});

// ---------- showing the expected pronunciation while typing ----------
let timer = null;
function refreshExpected() {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    const box = $("expected"); box.textContent = "";
    const t = $("text").value.trim();
    if (!t) { box.textContent = "No sentence: the app will only show what it hears."; showReference(null); return; }
    try {
      const j = await (await fetch("/api/expected?text=" + encodeURIComponent(t))).json();
      if (j.detail) { box.textContent = j.detail; showReference(null); return; }
      box.append(...j.syllables.map((s) => card(s.char, s.pinyin, "")));
      showReference(t);
    } catch (e) { box.textContent = "(server not reachable)"; }
  }, 250);
}
$("text").addEventListener("input", () => { refreshExpected(); updateListenButton(); syncPhrase(); });
document.querySelectorAll("[data-sentence]").forEach((b) => b.addEventListener("click", () => setSentence(b.dataset.sentence)));

function setSentence(t) {
  $("text").value = t; refreshExpected(); updateListenButton(); syncPhrase();
}

// ---------- phrase menu (data in phrases.js) ----------
// Phrases are matched ignoring punctuation and spaces, so typing 你好吗 also shows the English for 你好吗？
const bare = (t) => t.replace(/[^一-鿿]/g, "");
const english = new Map(PHRASES.flatMap((g) => g.items.map(([zh, en]) => [bare(zh), { zh, en }])));

(function buildPhraseMenu() {
  const sel = $("phrase");
  sel.append(new Option(`Choose a practice phrase (${english.size})…`, ""));
  for (const g of PHRASES) {
    const og = document.createElement("optgroup"); og.label = g.group;
    for (const [zh, en] of g.items) og.append(new Option(`${zh}   ${en}`, zh));
    sel.append(og);
  }
  sel.addEventListener("change", () => { if (sel.value) setSentence(sel.value); });
})();

function syncPhrase() {                               // keep the menu and the English line in step with the text box
  const hit = english.get(bare($("text").value));
  $("phrase").value = hit ? hit.zh : "";
  $("english").hidden = !hit;
  $("english").textContent = hit ? "“" + hit.en + "”" : "";
}
syncPhrase();

// ---------- reference voice ----------
// Preferred: the server's offline TTS (/api/tts). It returns real audio, so the page can draw its pitch contour,
// scrub through it and overlay it on the learner's. Fallback: the browser's own speech voices (tts.js), which can
// only be played, never analysed.
const COLORS = { you: "#2563eb", ref: "#ea580c" };   // blue / orange: distinguishable with common colour blindness
let serverTts = null;                                // null = not tried yet, then true / false
let haveVoice = false;                               // browser fallback has a Mandarin voice
const refCache = new Map();                          // text -> Promise<{url, f0hz, frameSec}>
let refPlayer = null, refToken = 0, clip = null;

async function ttsBlob(text) {
  const r = await fetch("/api/tts?text=" + encodeURIComponent(text));
  if (r.status === 503) { serverTts = false; updateTtsNote(); throw new Error("server voice not installed"); }
  if (!r.ok) throw new Error((await r.json()).detail || r.statusText);
  serverTts = true; updateTtsNote();
  return r.blob();
}

const ttsCache = new Map();                          // text -> Promise<{blob, url}>  (plain audio, for playback)
function getTts(text) {
  if (!ttsCache.has(text)) {
    const p = ttsBlob(text).then((blob) => ({ blob, url: URL.createObjectURL(blob) }));
    p.catch(() => ttsCache.delete(text));
    ttsCache.set(text, p);
  }
  return ttsCache.get(text);
}

function getReference(text) {                        // synthesise + analyse once per sentence, then reuse
  if (!refCache.has(text)) {
    const p = (async () => {
      const { blob, url } = await getTts(text);
      // the same analysis as a learner recording: pitch + where each syllable is (CTC forced alignment)
      const r = await fetch("/api/analyze?text=" + encodeURIComponent(text),
                            { method: "POST", headers: { "Content-Type": "audio/wav" }, body: blob });
      const j = await r.json();
      if (!r.ok) throw new Error(j.detail || r.statusText);
      return { url, f0hz: j.f0_hz, frameSec: j.frame_sec, segments: j.segments || null };
    })();
    p.catch(() => refCache.delete(text));             // allow a retry after a failure
    refCache.set(text, p);
  }
  return refCache.get(text);
}

async function showReference(text) {
  const my = ++refToken;
  if (refPlayer) { refPlayer.destroy(); refPlayer = null; }
  $("ref-player").textContent = "";
  updateListenButton();
  if (!text || serverTts === false) return;
  try {
    const ref = await getReference(text);
    if (my !== refToken) return;                       // the sentence changed while we waited
    refPlayer = new PitchPlayer.Player($("ref-player"), { title: "Reference voice", height: 140, traces: [
      { label: "Reference", color: COLORS.ref, url: ref.url, f0hz: ref.f0hz, frameSec: ref.frameSec, span: "full",
        segments: ref.segments }] });
  } catch (e) {
    if (my === refToken && serverTts !== false) $("ref-player").textContent = "(reference voice failed: " + e.message + ")";
  }
  updateListenButton();
}

function updateListenButton() {
  const canSpeak = serverTts !== false || haveVoice;
  $("listen").disabled = !canSpeak || state !== "idle" || !$("text").value.trim();
}

function updateTtsNote() {
  const sel = $("voice");
  if (serverTts) {
    sel.hidden = true;
    $("tts-note").textContent = "Click a character to hear it alone (dictionary tone, no sandhi).";
    return;
  }
  sel.hidden = serverTts !== false || sel.options.length < 2;
  $("tts-note").textContent = serverTts === null ? ""
    : !TTS.supported ? "No reference voice: run `python fetch_tts_model.py` on the server."
    : haveVoice ? "Using the browser's voice (no pitch view: run `python fetch_tts_model.py` on the server for that)."
    : "No reference voice: run `python fetch_tts_model.py` on the server, or install a Chinese voice in Windows.";
}

function stopAllPlayback() {
  TTS.stop(); PitchPlayer.pauseAll();
  if (clip) { clip.pause(); clip = null; }
  document.querySelectorAll(".card.speaking").forEach((c) => c.classList.remove("speaking"));
}

// say a single character (or any text) once, highlighting its card while it plays
async function say(text, cardEl = null) {
  if (state !== "idle") return;                        // never play while the mic is open
  stopAllPlayback();
  if (cardEl) cardEl.classList.add("speaking");
  const done = () => cardEl && cardEl.classList.remove("speaking");
  const rate = parseFloat($("rate").value);
  if (serverTts !== false) {
    try {
      const { url } = await getTts(text);
      clip = new Audio(url); clip.playbackRate = rate;
      clip.onended = clip.onerror = done;
      await clip.play();
      return;
    } catch (_) { if (serverTts !== false) { done(); return; } }   // fall through only if the server has no voice
  }
  if (!TTS.speak(text, { rate, voiceName: $("voice").value || null, onend: done })) done();
}

$("listen").addEventListener("click", () => {
  if (refPlayer) refPlayer.play(0);
  else say($("text").value.trim());
});
$("rate").addEventListener("change", () => PitchPlayer.setRate(parseFloat($("rate").value)));

TTS.onVoicesChanged((list) => {
  haveVoice = list.length > 0;
  const sel = $("voice"), keep = sel.value;
  sel.textContent = "";
  for (const v of list) sel.append(new Option(`${v.name} (${v.lang})`, v.name));
  if (list.some((v) => v.name === keep)) sel.value = keep;
  updateTtsNote(); updateListenButton();
});

// ---------- rendering ----------
function card(char, pinyin, status, title = "") {
  const d = document.createElement("div");
  d.className = "card " + status; d.title = title;
  d.innerHTML = `<div class="ch"></div><div class="py"></div>`;
  d.children[0].textContent = char; d.children[1].textContent = pinyin;
  d.classList.add("speakable");
  d.addEventListener("click", () => say(char, d));
  return d;
}

let resultPlayers = [];

function render(j, text) {
  resultPlayers.forEach((p) => p.destroy()); resultPlayers = [];
  const out = $("result"); out.textContent = "";
  if (j.chars) {
    const c = j.counts;
    out.insertAdjacentHTML("beforeend",
      `<h2>Feedback</h2><p class="sum">${c.ok} correct · ${c.tone} tone · ${c.sound} sound · ${c.missing} missing</p>`);
    const row = document.createElement("div"); row.className = "cards";
    row.append(...j.chars.map((x) => card(x.char, x.expected, x.status, x.details.join("; "))));
    out.append(row);
    const bad = j.chars.filter((x) => x.status !== "ok");
    if (bad.length) {
      const ul = document.createElement("ul");
      for (const x of bad) { const li = document.createElement("li"); li.textContent = `${x.char} (${x.expected}): ${x.details.join("; ")}`; ul.append(li); }
      out.append(ul);
    }
    if (j.extras.length) out.insertAdjacentHTML("beforeend", `<p>Extra sounds heard that were not in the sentence: <b>${j.extras.join(" ")}</b></p>`);
  }
  out.insertAdjacentHTML("beforeend",
    `<h2>What the model heard</h2><p class="mono">${j.heard_syllables.join(" ") || "(nothing recognised)"}</p>
     <p class="muted">Raw units: ${j.heard_units.join(" ")}</p>
     <p class="muted">Audio: ${j.duration} s, peak level ${j.peak}, voiced frames ${(j.voiced_fraction * 100).toFixed(0)}%.</p>
     <h2>Pitch contour</h2>
     <div id="you-player"></div>
     <div id="cmp-player"></div>
     <p class="muted">Pitch in semitones relative to each speaker's own median (so a low and a high voice line up;
       gaps = no voicing). Click or drag on a plot to jump; click a character above a plot to play just that syllable;
       arrow keys step, space plays. The comparison lines the recordings up syllable by syllable (each of your
       syllables is stretched onto the reference's), using syllable edges found by the model; a grey "?" marks a
       syllable it could not clearly find in your audio.</p>
     <details><summary>What the model sees (z-scored log-F0)</summary>
       <canvas id="f0" width="700" height="150"></canvas>
       <p class="muted">Normalised log-F0 per 20 ms frame. Z-scoring also divides by the pitch spread, so a flat
         voice looks as lively as an expressive one here: use the semitone plots above to judge tone range.</p></details>`);
  drawF0(j.f0);
  if (!j.f0_hz) return;                                // older server without raw pitch: no players
  resultPlayers.push(new PitchPlayer.Player($("you-player"), { title: "Your recording", traces: [
    { label: "You", color: COLORS.you, url: lastUrl, f0hz: j.f0_hz, frameSec: j.frame_sec, span: "full",
      segments: j.segments || null }] }));
  if (text && serverTts !== false) showComparison(j, text, lastUrl);
}

async function showComparison(j, text, youUrl) {
  const box = $("cmp-player");
  try {
    const ref = await getReference(text);
    if (!box.isConnected) return;                       // a newer result replaced this one
    const cmp = new PitchPlayer.Player(box, { title: "Compare", height: 200, traces: [
      { label: "You", color: COLORS.you, url: youUrl, f0hz: j.f0_hz, frameSec: j.frame_sec, span: "voiced",
        segments: j.segments || null },
      { label: "Reference", color: COLORS.ref, url: ref.url, f0hz: ref.f0hz, frameSec: ref.frameSec, span: "voiced",
        segments: ref.segments }] });
    resultPlayers.push(cmp);
    if (j.segments && ref.segments && j.segments.length === ref.segments.length) {
      box.after(syllableTable(j, ref, cmp));
    }
  } catch (e) {
    if (box.isConnected && serverTts !== false) box.textContent = "(comparison unavailable: " + e.message + ")";
  }
}

// ---------- per-syllable pitch shape ----------
// Describes the pitch movement inside one syllable in semitones: end minus start (average of the first and last
// third of its voiced frames), and whether it dips in the middle. The 1.5-semitone threshold is a rough choice for
// display, not a calibrated tone classifier; these numbers are independent of the model's verdict.
function pitchShape(st, frameSec, seg) {
  const v = [];
  st.forEach((s, i) => { const t = i * frameSec; if (s !== null && t >= seg.start && t < seg.end) v.push(s); });
  if (v.length < 3) return null;
  const n3 = Math.max(1, Math.floor(v.length / 3)), mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  const a = mean(v.slice(0, n3)), b = mean(v.slice(-n3)), mid = v.slice(n3, v.length - n3);
  const lo = mid.length ? Math.min(...mid) : Math.min(a, b);
  const d = b - a, fmt = (x) => (x > 0 ? "+" : "") + x.toFixed(1);
  if (lo < Math.min(a, b) - 1.5) return { arrow: "↘↗", text: `dips ${(Math.min(a, b) - lo).toFixed(1)} st, ends ${fmt(d)}` };
  if (d > 1.5) return { arrow: "↗", text: `rises ${fmt(d)} st` };
  if (d < -1.5) return { arrow: "↘", text: `falls ${fmt(d)} st` };
  return { arrow: "→", text: `level (${fmt(d)} st)` };
}

function syllableTable(j, ref, cmp) {
  const youSt = PitchPlayer.semitones(j.f0_hz), refSt = PitchPlayer.semitones(ref.f0hz);
  const wrap = document.createElement("div"); wrap.className = "syl-wrap";
  const table = document.createElement("table"); table.className = "syl";
  table.innerHTML = `<thead><tr><th>Syllable</th><th>Model heard</th><th>Your pitch</th><th>Reference pitch</th><th>Play</th></tr></thead>`;
  const body = document.createElement("tbody");
  const cell = (row, text, cls = "") => { const td = document.createElement("td"); td.textContent = text; td.className = cls; row.append(td); return td; };
  const shape = (s) => (s ? `${s.arrow} ${s.text}` : "– (too little voicing)");
  j.segments.forEach((seg, k) => {
    const tr = document.createElement("tr");
    const c = j.chars && j.chars[k];
    cell(tr, `${seg.char} ${seg.pinyin}`, "syl-ch");
    cell(tr, c ? (c.status === "ok" ? "✓" : c.details.join("; ")) : "", c ? "st-" + c.status : "");
    cell(tr, seg.reliable ? shape(pitchShape(youSt, j.frame_sec, seg)) : "? not clearly found in your audio", seg.reliable ? "" : "muted");
    cell(tr, shape(pitchShape(refSt, ref.frameSec, ref.segments[k])));
    const td = cell(tr, "");
    for (const [i, label] of [[0, "you"], [1, "ref"]]) {
      const b = document.createElement("button"); b.type = "button"; b.textContent = "▶ " + label;
      b.style.setProperty("--c", i ? COLORS.ref : COLORS.you);
      b.addEventListener("click", () => cmp.playSegment(k, i));
      td.append(b);
    }
    body.append(tr);
  });
  table.append(body);
  wrap.append(table);
  wrap.insertAdjacentHTML("beforeend", `<p class="muted">Pitch change inside each syllable, in semitones (start → end of its
    voiced part). ↗ rises, ↘ falls, → level, ↘↗ dips. Rough display thresholds (1.5 st), not a tone classifier; syllable
    edges come from the model's alignment and can be off by ~40–80 ms.</p>`);
  return wrap;
}

function drawF0(f0) {
  const cv = $("f0"), g = cv && cv.getContext("2d");
  if (!g) return;                          // the plot is optional; never let it break the feedback display
  const W = cv.width, H = cv.height;
  g.clearRect(0, 0, W, H);
  g.strokeStyle = "#ddd"; g.beginPath(); g.moveTo(0, H / 2); g.lineTo(W, H / 2); g.stroke();
  g.fillStyle = "#2563eb";
  f0.forEach((z, i) => { if (z === null) return; g.fillRect(i / Math.max(1, f0.length - 1) * (W - 3), H / 2 - z * (H / 8), 3, 3); });
}

// ---------- Progress view (data and statistics in progress.js) ----------
const SERIES = ["#0072B2", "#E69F00", "#009E73", "#CC79A7", "#D55E00"];   // Okabe-Ito: colour-blind safe
const MAX_SERIES = SERIES.length;
let picked = null;                                     // syllables shown in the chart; null = choose defaults
const pct = (x) => (100 * x).toFixed(0) + "%";
const fmtDate = (t) => new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

function showView(name) {
  for (const v of ["practice", "progress"]) {
    $("view-" + v).hidden = v !== name;
    $("tab-" + v).setAttribute("aria-selected", String(v === name));
  }
  if (name === "progress") { stopAllPlayback(); renderProgress(); }
}
$("tab-practice").addEventListener("click", () => showView("practice"));
$("tab-progress").addEventListener("click", () => { if (state === "idle") showView("progress"); });

function renderProgress() {
  const list = Progress.load();
  const syl = Progress.syllableStats(list), phr = Progress.phraseStats(list);
  const total = syl.reduce((a, s) => a + s.n, 0), ok = syl.reduce((a, s) => a + s.ok, 0);
  $("prog-kpis").innerHTML = "";
  const kpi = (v, l) => { const d = document.createElement("div"); d.className = "kpi"; d.innerHTML = "<b></b><span></span>";
                          d.children[0].textContent = v; d.children[1].textContent = l; $("prog-kpis").append(d); };
  kpi(list.length, "recordings"); kpi(phr.length, "phrases"); kpi(syl.length, "different syllables");
  kpi(total ? pct(ok / total) : "–", "syllables correct overall");
  if (!list.length) {
    for (const id of ["prog-chart", "prog-syl", "prog-phrases"]) $(id).textContent = "";
    $("prog-chart").innerHTML = `<p class="muted">No practice yet. Record a sentence on the Practice tab and it will appear here.</p>`;
    return;
  }
  // default chart selection: the most-practised syllables (they have the longest curves)
  const known = new Set(syl.map((s) => s.syl));
  if (picked) picked = picked.filter((k) => known.has(k));
  if (!picked || !picked.length) picked = [...syl].sort((a, b) => b.n - a.n).slice(0, 3).map((s) => s.syl);
  drawProgressChart(syl.filter((s) => picked.includes(s.syl)).sort((a, b) => picked.indexOf(a.syl) - picked.indexOf(b.syl)));
  $("prog-syl").replaceChildren(syllableErrorTable(syl));
  $("prog-phrases").replaceChildren(phraseTable(phr));
}

function el(tag, text = "", cls = "") { const e = document.createElement(tag); e.textContent = text; if (cls) e.className = cls; return e; }

function syllableErrorTable(syl) {
  const t = el("table", "", "syl");
  t.innerHTML = `<thead><tr><th>Syllable</th><th class="num">Practised</th><th class="num">Error rate</th><th></th>
    <th class="num">Tone</th><th class="num">Sound</th><th class="num">Missing</th><th class="num">Last 5</th></tr></thead>`;
  const body = el("tbody");
  const rows = [...syl].sort((a, b) => b.errorRate - a.errorRate || b.n - a.n);
  for (const s of rows) {
    const tr = el("tr", "", "pick" + (picked.includes(s.syl) ? " on" : ""));
    const i = picked.indexOf(s.syl);
    const name = el("td", "", "syl-ch");
    if (i >= 0) { const sw = el("span", "", "swatch"); sw.style.background = SERIES[i]; sw.style.marginLeft = "0"; name.append(sw); }
    name.append(`${s.syl} `, el("span", s.chars, "muted"));
    tr.append(name, el("td", s.n, "num"), el("td", pct(s.errorRate), "num"));
    const bar = el("td"); bar.innerHTML = `<span class="bar"><i style="width:${(100 * s.errorRate).toFixed(0)}%"></i></span>`; tr.append(bar);
    tr.append(el("td", s.tone, "num st-tone"), el("td", s.sound, "num st-sound"), el("td", s.missing, "num st-missing"));
    const r = Progress.rolling(s.seq); tr.append(el("td", pct(r[r.length - 1]), "num"));
    tr.title = "Click to show or hide this syllable in the chart";
    tr.addEventListener("click", () => {
      if (picked.includes(s.syl)) picked = picked.filter((k) => k !== s.syl);
      else if (picked.length < MAX_SERIES) picked.push(s.syl);
      else return setStatus(`The chart shows at most ${MAX_SERIES} syllables; remove one first.`, "err");
      renderProgress();
    });
    body.append(tr);
  }
  t.append(body);
  return t;
}

function phraseTable(phr) {
  const t = el("table", "", "syl");
  t.innerHTML = `<thead><tr><th>Phrase</th><th class="num">Attempts</th><th class="num">First</th><th class="num">Latest</th>
    <th class="num">Best</th><th>Last practised</th><th></th></tr></thead>`;
  const body = el("tbody");
  for (const p of phr) {
    const tr = el("tr");
    const name = el("td", p.text, "syl-ch"); const hit = english.get(bare(p.text));
    if (hit) { const en = el("div", hit.en, "muted"); en.style.whiteSpace = "normal"; name.append(en); }
    tr.append(name, el("td", p.attempts, "num"), el("td", pct(p.firstRate), "num"), el("td", pct(p.lastRate), "num"),
              el("td", pct(p.bestRate), "num"), el("td", fmtDate(p.last)));
    const b = el("button", "Practise"); b.type = "button"; b.style.setProperty("--c", COLORS.you);
    b.addEventListener("click", () => { setSentence(p.text); showView("practice"); });
    const td = el("td"); td.append(b); tr.append(td);
    body.append(tr);
  }
  t.append(body);
  return t;
}

// Line chart: x = n-th time the syllable was practised, y = rolling correct rate over the last WINDOW occurrences.
// Dots at the bottom/top edge mark each individual verdict (wrong / correct), so the raw data stays visible.
function drawProgressChart(series) {
  const W = 700, H = 260, L = 44, R = 14, T = 14, B = 36;
  const maxN = Math.max(2, ...series.map((s) => s.n));
  const x = (i) => L + (i / (maxN - 1)) * (W - L - R), y = (v) => T + (1 - v) * (H - T - B);
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg"); svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "Rolling correct rate per syllable over practice attempts");
  const add = (tag, attrs, text) => { const e = document.createElementNS(ns, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; svg.append(e); return e; };
  for (const v of [0, 0.25, 0.5, 0.75, 1]) {
    add("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: v % 0.5 ? "#f1f5f9" : "#e5e7eb" });
    add("text", { x: L - 6, y: y(v) + 4, "text-anchor": "end", "font-size": 11, fill: "#6b7280" }, pct(v));
  }
  const step = Math.max(1, Math.ceil(maxN / 10));
  for (let i = 0; i < maxN; i += step) add("text", { x: x(i), y: H - B + 16, "text-anchor": "middle", "font-size": 11, fill: "#6b7280" }, i + 1);
  add("text", { x: (L + W - R) / 2, y: H - 4, "text-anchor": "middle", "font-size": 11, fill: "#6b7280" },
      `practice attempt of that syllable (rolling mean over the last ${Progress.WINDOW})`);
  series.forEach((s, k) => {
    const r = Progress.rolling(s.seq), c = SERIES[k];
    if (r.length > 1) add("polyline", { points: r.map((v, i) => `${x(i)},${y(v)}`).join(" "), fill: "none", stroke: c,
                                         "stroke-width": 2.5, "stroke-linejoin": "round" });
    r.forEach((v, i) => {
      const d = add("circle", { cx: x(i), cy: y(v), r: 3.5, fill: c });
      d.append(Object.assign(document.createElementNS(ns, "title"), { textContent:
        `${s.syl} #${i + 1} (${fmtDate(s.seq[i].t)}): ${s.seq[i].ok ? "correct" : "wrong"}; rolling ${pct(v)}` }));
    });
  });
  const box = $("prog-chart"); box.replaceChildren(svg);
  const leg = el("div", "", "chart-legend");
  series.forEach((s, k) => { const sp = el("span"); const sw = el("span", "", "swatch"); sw.style.background = SERIES[k];
    sw.style.marginLeft = "0"; sp.append(sw, `${s.syl} ${s.chars} (${s.n}×, now ${pct(Progress.rolling(s.seq).at(-1))})`); leg.append(sp); });
  if (!series.length) leg.append(el("span", "Click syllables in the table below to plot them.", "muted"));
  box.append(leg);
  if (series.some((s) => s.n < Progress.WINDOW))
    box.append(el("p", `Curves with fewer than ${Progress.WINDOW} attempts are averages over very few verdicts; treat them as noisy.`, "muted"));
}

$("prog-clear").addEventListener("click", () => {
  if (!confirm("Delete your whole practice history from this browser? This cannot be undone.")) return;
  Progress.clear(); picked = null; renderProgress();
});
$("prog-export").addEventListener("click", () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(Progress.load(), null, 1)], { type: "application/json" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: "mandarin-coach-history.json" });
  a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
});

refreshExpected();
