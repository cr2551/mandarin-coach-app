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
}

async function startRecording() {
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
  try {
    const r = await fetch("/api/analyze?text=" + encodeURIComponent($("text").value), {
      method: "POST", headers: { "Content-Type": "audio/wav" }, body: wav });
    const j = await r.json();
    if (!r.ok) throw new Error(j.detail || r.statusText);
    render(j);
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
    if (!t) { box.textContent = "No sentence: the app will only show what it hears."; return; }
    try {
      const j = await (await fetch("/api/expected?text=" + encodeURIComponent(t))).json();
      if (j.detail) { box.textContent = j.detail; return; }
      box.append(...j.syllables.map((s) => card(s.char, s.pinyin, "")));
    } catch (e) { box.textContent = "(server not reachable)"; }
  }, 250);
}
$("text").addEventListener("input", refreshExpected);
document.querySelectorAll("[data-sentence]").forEach((b) => b.addEventListener("click", () => {
  $("text").value = b.dataset.sentence; refreshExpected(); }));

// ---------- rendering ----------
function card(char, pinyin, status, title = "") {
  const d = document.createElement("div");
  d.className = "card " + status; d.title = title;
  d.innerHTML = `<div class="ch"></div><div class="py"></div>`;
  d.children[0].textContent = char; d.children[1].textContent = pinyin;
  return d;
}

function render(j) {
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
     <h2>Pitch contour</h2><canvas id="f0" width="700" height="150"></canvas>
     <p class="muted">Normalised log-F0 per 20 ms frame (higher = higher pitch; gaps = unvoiced). This is the input the pitch channel gives the model.</p>`);
  drawF0(j.f0);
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

refreshExpected();
