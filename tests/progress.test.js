// Tests for static/progress.js (practice history + progress statistics). Pure JS, no browser needed.
// Run:  node --test tests/      (also run from pytest by tests/test_progress_js.py)
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

// minimal in-memory localStorage stand-in
const store = new Map();
global.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
const P = require(path.join(__dirname, "..", "static", "progress.js"));
const KEY = "mandarin-coach-history-v1";

// fake /api/analyze response: [[char, expected pinyin, status], ...]
const resp = (rows) => ({ chars: rows.map(([char, expected, status]) => ({ char, expected, status, details: [] })) });
const nihaoma = (s1, s2, s3) => resp([["你", "ni2", s1], ["好", "hao3", s2], ["吗", "ma5", s3]]);
const bySyl = (list) => Object.fromEntries(P.syllableStats(list).map((s) => [s.syl, s]));

beforeEach(() => store.clear());

test("record stores char, expected syllable and status, with the given time", () => {
  const a = P.record(nihaoma("ok", "tone", "missing"), "你好吗", 1000);
  assert.deepEqual(a, { t: 1000, text: "你好吗", chars: [
    { char: "你", syl: "ni2", status: "ok" }, { char: "好", syl: "hao3", status: "tone" },
    { char: "吗", syl: "ma5", status: "missing" }] });
  assert.deepEqual(P.load(), [a]);
});

test("record ignores responses without a target sentence", () => {
  assert.equal(P.record({ heard_units: ["n", "i3"], heard_syllables: ["ni3"] }, ""), null);
  assert.equal(P.record({ chars: [] }, ""), null);
  assert.equal(P.record(null, "你好"), null);
  assert.deepEqual(P.load(), []);
});

test("phrases are keyed by their characters, so punctuation and spaces don't split them", () => {
  P.record(nihaoma("ok", "ok", "ok"), "你好吗？", 1);
  P.record(nihaoma("ok", "ok", "ok"), " 你好 吗 ", 2);
  const ph = P.phraseStats(P.load());
  assert.equal(ph.length, 1);
  assert.equal(ph[0].text, "你好吗");
  assert.equal(ph[0].attempts, 2);
});

test("load survives missing, corrupt or non-array storage", () => {
  assert.deepEqual(P.load(), []);
  store.set(KEY, "{not json");
  assert.deepEqual(P.load(), []);
  store.set(KEY, '{"a":1}');
  assert.deepEqual(P.load(), []);
  P.record(nihaoma("ok", "ok", "ok"), "你好吗", 5);     // and recording after corruption starts a fresh list
  assert.equal(P.load().length, 1);
});

test("clear removes the whole history", () => {
  P.record(nihaoma("ok", "ok", "ok"), "你好吗", 1);
  P.clear();
  assert.deepEqual(P.load(), []);
});

test("phraseStats: first/latest/best follow time order, not insertion order; newest phrase first", () => {
  P.record(nihaoma("ok", "ok", "ok"), "你好吗", 300);                 // 3/3, latest
  P.record(nihaoma("tone", "tone", "ok"), "你好吗", 100);             // 1/3, first
  P.record(nihaoma("tone", "ok", "ok"), "你好吗", 200);               // 2/3
  P.record(resp([["谢", "xie4", "ok"], ["谢", "xie5", "sound"]]), "谢谢", 50);
  const [a, b] = P.phraseStats(P.load());
  assert.equal(a.text, "你好吗");
  assert.equal(a.attempts, 3);
  assert.equal(a.first, 100); assert.equal(a.last, 300);
  assert.equal(a.firstRate, 1 / 3); assert.equal(a.lastRate, 1); assert.equal(a.bestRate, 1);
  assert.equal(b.text, "谢谢");
  assert.equal(b.firstRate, 0.5);
});

test("syllableStats: counts each error type and the error rate", () => {
  P.record(nihaoma("tone", "ok", "missing"), "你好吗", 1);
  P.record(nihaoma("sound", "ok", "ok"), "你好吗", 2);
  P.record(nihaoma("ok", "ok", "ok"), "你好吗", 3);
  P.record(nihaoma("ok", "ok", "ok"), "你好吗", 4);
  const s = bySyl(P.load());
  assert.deepEqual([s.ni2.n, s.ni2.ok, s.ni2.tone, s.ni2.sound, s.ni2.missing], [4, 2, 1, 1, 0]);
  assert.equal(s.ni2.errorRate, 0.5);
  assert.equal(s.hao3.errorRate, 0);
  assert.equal(s.ma5.missing, 1);
  assert.equal(s.ma5.errorRate, 0.25);
});

test("syllableStats: same syllable in one sentence counts twice; repeated characters too", () => {
  P.record(resp([["妈", "ma1", "ok"], ["妈", "ma5", "tone"]]), "妈妈", 1);
  P.record(resp([["是", "shi4", "ok"], ["事", "shi4", "tone"]]), "是事", 2);
  const s = bySyl(P.load());
  assert.equal(s.ma1.n, 1); assert.equal(s.ma5.n, 1);                  // 妈妈: second 妈 is neutral tone
  assert.equal(s.shi4.n, 2);
  assert.equal(s.shi4.chars, "是事");                                   // all characters read as this syllable
});

test("syllables are keyed by the sandhi-applied target, so ni2 (你好) and ni3 (你们) stay separate", () => {
  P.record(resp([["你", "ni2", "ok"], ["好", "hao3", "ok"]]), "你好", 1);
  P.record(resp([["你", "ni3", "tone"], ["们", "men5", "ok"]]), "你们", 2);
  const s = bySyl(P.load());
  assert.equal(s.ni2.errorRate, 0);
  assert.equal(s.ni3.errorRate, 1);
});

test("syllableStats: the per-syllable sequence is chronological even if stored out of order", () => {
  P.record(nihaoma("ok", "ok", "ok"), "你好吗", 30);
  P.record(nihaoma("tone", "ok", "ok"), "你好吗", 10);
  P.record(nihaoma("sound", "ok", "ok"), "你好吗", 20);
  assert.deepEqual(bySyl(P.load()).ni2.seq, [{ t: 10, ok: 0 }, { t: 20, ok: 0 }, { t: 30, ok: 1 }]);
});

test("rolling: mean of the last w verdicts, shorter window at the start", () => {
  const seq = (bits) => bits.map((ok) => ({ ok }));
  assert.deepEqual(P.rolling(seq([0, 1, 1, 1, 1, 1, 1]), 5), [0, 1 / 2, 2 / 3, 3 / 4, 4 / 5, 1, 1]);
  assert.deepEqual(P.rolling(seq([1, 0, 1, 0]), 2), [1, 0.5, 0.5, 0.5]);
  assert.deepEqual(P.rolling(seq([1, 0, 1]), 1), [1, 0, 1]);
  assert.deepEqual(P.rolling([], 5), []);
  assert.equal(P.rolling(seq([1, 1, 1, 1, 1, 1])).length, 6);          // default window = P.WINDOW
});

test("rolling: a long run of errors no longer counts once it leaves the window", () => {
  const bits = [...Array(50).fill(0), ...Array(5).fill(1)];           // 50 misses, then 5 hits
  const r = P.rolling(bits.map((ok) => ({ ok })), 5);
  assert.equal(r.at(-1), 1);           // fully recovered, whereas the all-time rate would still be 5/55 ≈ 9%
  assert.equal(r[49], 0);
});
