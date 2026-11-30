// Practice history and progress statistics, kept in this browser's localStorage (nothing is sent to the server).
//
// One "attempt" = one analysed recording of a sentence:
//   { t: epoch ms, text: "你好吗", chars: [{ char: "你", syl: "ni2", status: "ok|tone|sound|missing" }, ...] }
// Syllables are keyed by the *expected* toned pinyin (sandhi applied), so 你 in 你好 counts as "ni2" and 你 in 你们
// as "ni3": the tone the learner should actually produce in that context.
//
// The verdicts come from the model, which has not been validated on learner speech, so these numbers measure
// "how often the model agreed with the target", not certified pronunciation accuracy.
const Progress = (() => {
  const KEY = "mandarin-coach-history-v1";
  const WINDOW = 5;                                   // rolling window (occurrences) for the progress curve

  function load() {
    try { const a = JSON.parse(localStorage.getItem(KEY) || "[]"); return Array.isArray(a) ? a : []; }
    catch (_) { return []; }
  }
  function save(list) { localStorage.setItem(KEY, JSON.stringify(list)); }

  // Store one analysed attempt. `j` is the /api/analyze response; ignored if there was no target sentence.
  function record(j, text, now = Date.now()) {
    if (!j || !Array.isArray(j.chars) || !j.chars.length) return null;
    // key the phrase by its characters only, so 你好吗 and 你好吗？ count as the same phrase
    const a = { t: now, text: j.chars.map((c) => c.char).join("") || text, chars: j.chars.map((c) => ({ char: c.char, syl: c.expected, status: c.status })) };
    const list = load(); list.push(a); save(list);
    return a;
  }
  function clear() { localStorage.removeItem(KEY); }

  // ---------- pure statistics (take the history list, return plain objects) ----------
  function phraseStats(list) {
    const m = new Map();
    for (const a of list) {
      const n = a.chars.length, ok = a.chars.filter((c) => c.status === "ok").length;
      const p = m.get(a.text) || { text: a.text, attempts: 0, first: a.t, last: a.t, rates: [] };
      p.attempts++; p.first = Math.min(p.first, a.t); p.last = Math.max(p.last, a.t);
      p.rates.push({ t: a.t, rate: ok / n });
      m.set(a.text, p);
    }
    return [...m.values()].map((p) => {
      p.rates.sort((x, y) => x.t - y.t);
      const r = p.rates.map((x) => x.rate);
      return { text: p.text, attempts: p.attempts, first: p.first, last: p.last,
               firstRate: r[0], lastRate: r[r.length - 1], bestRate: Math.max(...r) };
    }).sort((x, y) => y.last - x.last);
  }

  function syllableStats(list) {
    const m = new Map();
    const sorted = [...list].sort((x, y) => x.t - y.t);
    for (const a of sorted) for (const c of a.chars) {
      const s = m.get(c.syl) || { syl: c.syl, chars: new Set(), n: 0, ok: 0, tone: 0, sound: 0, missing: 0, seq: [] };
      s.n++; s[c.status] = (s[c.status] || 0) + 1; s.chars.add(c.char);
      s.seq.push({ t: a.t, ok: c.status === "ok" ? 1 : 0 });
      m.set(c.syl, s);
    }
    return [...m.values()].map((s) => ({
      syl: s.syl, chars: [...s.chars].join(""), n: s.n, ok: s.ok, tone: s.tone, sound: s.sound, missing: s.missing,
      errorRate: 1 - s.ok / s.n, seq: s.seq,
    }));
  }

  // rolling correct rate after each occurrence: r_i = mean(ok_{i-w+1..i})
  function rolling(seq, w = WINDOW) {
    const out = []; let sum = 0;
    seq.forEach((o, i) => { sum += o.ok; if (i >= w) sum -= seq[i - w].ok; out.push(sum / Math.min(i + 1, w)); });
    return out;
  }

  return { load, record, clear, phraseStats, syllableStats, rolling, WINDOW };
})();
if (typeof module !== "undefined") module.exports = Progress;   // lets node tests import the pure functions
