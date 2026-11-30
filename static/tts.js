// Mandarin text-to-speech via the browser's built-in Web Speech API (no server, no network of our own).
// The voice comes from the user's OS/browser, so quality differs between machines.
// No DOM access here; app.js wires it to the page.

const TTS = (() => {
  const synth = window.speechSynthesis || null;

  // Mandarin voices only. zh-HK / yue are Cantonese, which would teach the wrong sounds and tones.
  function isMandarin(v) {
    const l = v.lang.toLowerCase().replace("_", "-");
    if (l.startsWith("zh-hk") || l.startsWith("yue") || l.startsWith("zh-yue")) return false;
    return l.startsWith("zh") || l.startsWith("cmn");
  }

  // Higher score = preferred. Mainland standard first, then neural/online voices (usually far more natural).
  function score(v) {
    const l = v.lang.toLowerCase().replace("_", "-");
    let s = 0;
    if (l === "zh-cn" || l.startsWith("cmn")) s += 10;
    else if (l === "zh-tw") s += 2;                      // Taiwan Mandarin: same tones, slightly different accent
    if (/natural|online|neural|google/i.test(v.name)) s += 5;
    if (v.localService) s += 1;                          // works offline
    return s;
  }

  function voices() {
    if (!synth) return [];
    return synth.getVoices().filter(isMandarin).sort((a, b) => score(b) - score(a));
  }

  // Voices load asynchronously in Chrome/Edge; call cb whenever the list changes.
  function onVoicesChanged(cb) {
    if (!synth) { cb([]); return; }
    cb(voices());
    synth.addEventListener("voiceschanged", () => cb(voices()));
  }

  // Speak text. Cancels anything already playing so clicks don't queue up.
  function speak(text, { rate = 0.8, voiceName = null, onend = null } = {}) {
    if (!synth || !text) return false;
    const list = voices();
    const voice = list.find((v) => v.name === voiceName) || list[0];
    if (!voice) return false;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.voice = voice; u.lang = voice.lang; u.rate = rate;
    if (onend) { u.onend = onend; u.onerror = onend; }
    synth.speak(u);
    return true;
  }

  function stop() { if (synth) synth.cancel(); }

  return { supported: !!synth, voices, onVoicesChanged, speak, stop };
})();
