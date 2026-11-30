// Builds the project presentation. Numbers come from results/*.json and CLAUDE.md §6.
const pptxgen = require("pptxgenjs");
const fs = require("fs");
const { applyTheme } = require(process.env.SKILL + "/scripts/apply_theme.js");

const REPO = "C:/Users/carlo/Documents/GitHub/cr2551/mandarin_coach_app";
const latic = JSON.parse(fs.readFileSync(REPO + "/results/latic_metrics.json", "utf8"));
const sweep = JSON.parse(fs.readFileSync(REPO + "/results-20261127T231001Z-1-001/results/layer_sweep.json", "utf8"));
const abl = JSON.parse(fs.readFileSync(REPO + "/results-20261127T231001Z-1-001/results/ablation.json", "utf8"));
const OUT = process.argv[2] || "deck.pptx";
const SHOT = process.argv[3];          // optional app screenshot

const THEME = {
  name: "Coach",
  headFontFace: "Calibri", bodyFontFace: "Calibri",
  colors: {
    dk1: "1F2933", lt1: "FFFFFF", dk2: "52606D", lt2: "F2F4F7",
    accent1: "B03A2E", accent2: "2F6F8F", accent3: "3C8D5A", accent4: "D08C1F",
    accent5: "7B8794", accent6: "8E5BA8", hlink: "2F6F8F", folHlink: "7B8794",
  },
};
const HEX = THEME.colors;
const RED = HEX.accent1, BLUE = HEX.accent2, GREEN = HEX.accent3, AMBER = HEX.accent4, GREY = HEX.accent5;

const pres = new pptxgen();
pres.layout = "LAYOUT_WIDE";                 // 13.33 x 7.5 in
pres.theme = { headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace };
pres.title = "Mandarin Pronunciation Coach";
pres.author = "Carlos Rodriguez-Coronel";
const C = pres.SchemeColor;

// ---------------------------------------------------------------- layouts
pres.defineSlideMaster({
  title: "TITLE",
  background: { color: HEX.dk1 },
  objects: [
    { placeholder: { options: { name: "title", type: "title", align: "left", x: 0.8, y: 2.2, w: 11.7, h: 1.4, fontSize: 44, bold: true, color: C.background1, valign: "bottom" }, text: "" } },
    { placeholder: { options: { name: "body", type: "body", align: "left", x: 0.8, y: 3.75, w: 11.7, h: 1.2, fontSize: 20, color: C.background2, valign: "top" }, text: "" } },
  ],
});
pres.defineSlideMaster({
  title: "CLOSING",
  background: { color: HEX.dk1 },
  objects: [
    { placeholder: { options: { name: "title", type: "title", align: "left", x: 0.8, y: 0.6, w: 11.7, h: 1.0, fontSize: 36, bold: true, color: C.background1, valign: "middle" }, text: "" } },
    { placeholder: { options: { name: "body", type: "body", align: "left", x: 0.8, y: 1.9, w: 11.7, h: 4.8, fontSize: 20, color: C.background2, valign: "top" }, text: "" } },
  ],
});
pres.defineSlideMaster({
  title: "CONTENT",
  background: { color: HEX.lt1 },
  margin: [0.5, 0.6, 0.6, 0.6],
  objects: [
    { placeholder: { options: { name: "title", type: "title", align: "left", x: 0.6, y: 0.35, w: 12.1, h: 0.9, fontSize: 32, bold: true, color: C.text1, valign: "middle" }, text: "" } },
  ],
  slideNumber: { x: 12.3, y: 7.0, w: 0.6, h: 0.3, fontSize: 10, color: GREY },
});

// ---------------------------------------------------------------- helpers
let section = "";
function slide(master, title) {
  const s = pres.addSlide({ masterName: master, sectionTitle: section });
  if (title) s.addText(title, { placeholder: "title" });
  return s;
}
function newSection(t) { section = t; pres.addSection({ title: t }); }
function text(s, t, o) { s.addText(t, Object.assign({ isTextBox: true, fontSize: 16, color: C.text1, valign: "top", margin: 0 }, o)); }
function bullets(s, items, o) {
  const runs = items.map((it, i) => {
    const r = typeof it === "string" ? { text: it, options: {} } : it;
    return { text: r.text, options: Object.assign({ bullet: { indent: 18 }, breakLine: i < items.length - 1, paraSpaceAfter: 8 }, r.options) };
  });
  s.addText(runs, Object.assign({ isTextBox: true, fontSize: 16, color: C.text1, valign: "top", margin: 0 }, o));
}
function box(s, x, y, w, h, label, o = {}) {
  s.addShape(pres.shapes.ROUNDED_RECTANGLE, {
    x, y, w, h, rectRadius: 0.08, fill: { color: o.fill || C.background2 },
    line: { color: o.line || GREY, width: 1 }, objectName: o.name || ("box " + label.split("\n")[0]),
  });
  s.addText(label, { isTextBox: true, x, y, w, h, align: "center", valign: "middle", fontSize: o.fontSize || 14,
    color: o.color || C.text1, bold: !!o.bold, margin: 4 });
}
function arrow(s, x1, y1, x2, y2) {
  s.addShape(pres.shapes.LINE, { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1) || 0.001, h: Math.abs(y2 - y1) || 0.001,
    flipH: x2 < x1, flipV: y2 < y1, line: { color: C.text2, width: 1.5, endArrowType: "triangle" } });
}
function stat(s, x, y, w, value, label, color) {
  s.addText(value, { isTextBox: true, x, y, w, h: 0.9, fontSize: 44, bold: true, color: color || C.accent1, margin: 0, valign: "bottom" });
  s.addText(label, { isTextBox: true, x, y: y + 0.95, w, h: 0.8, fontSize: 14, color: C.text2, margin: 0, valign: "top" });
}
function caption(s, t, y = 6.85) { text(s, t, { x: 0.6, y, w: 11.5, h: 0.45, fontSize: 11, color: C.text2, italic: true }); }
const CHART_BASE = () => ({
  catAxisLabelColor: HEX.dk2, valAxisLabelColor: HEX.dk2, catAxisLabelFontFace: "+mn-lt", valAxisLabelFontFace: "+mn-lt",
  catAxisLabelFontSize: 12, valAxisLabelFontSize: 11, dataLabelFontFace: "+mn-lt", dataLabelFontSize: 11, dataLabelColor: HEX.dk1,
  valGridLine: { color: "E4E7EB", size: 0.75 }, catGridLine: { style: "none" },
  titleFontFace: "+mn-lt", titleFontSize: 14, titleColor: HEX.dk1, legendFontFace: "+mn-lt", legendFontSize: 12, legendColor: HEX.dk1,
});
const pct = (v, d = 1) => (100 * v).toFixed(d) + "%";

// ================================================================= 1. title
newSection("Intro");
{
  const s = slide("TITLE");
  s.addText("Mandarin Pronunciation Coach", { placeholder: "title" });
  s.addText("Per-character tone and sound feedback for learners, from a pitch-aware CTC model\nCSC 4343 · Carlos Rodriguez-Coronel", { placeholder: "body" });
  s.addNotes("A web app that listens to a Mandarin learner read a sentence and says, per character, whether the sound and the tone were right.");
}

// ================================================================= 2. problem
newSection("Motivation");
{
  const s = slide("CONTENT", "Why: in Mandarin, the tone is part of the word");
  bullets(s, [
    { text: "Same syllable, four meanings: mā 妈 mother · má 麻 hemp · mǎ 马 horse · mà 骂 scold", options: { bold: true } },
    "Learners (especially speakers of non-tonal languages) often cannot hear their own tone errors",
    "Feedback normally needs a teacher in the room; practice at home gets none",
    "Asking a general chatbot is not a fix: zero-shot LLMs score pronunciation poorly in the literature we checked",
    "Goal: say the sentence, get feedback per character, such as “tone 2 expected, heard tone 3”",
  ], { x: 0.6, y: 1.5, w: 6.2, h: 5.0 });
  const xs = ["start", "", "middle", "", "end"];
  s.addChart(pres.charts.LINE, [
    { name: "Tone 1 (high level)", labels: xs, values: [5, 5, 5, 5, 5] },
    { name: "Tone 2 (rising)", labels: xs, values: [3, 3.5, 4, 4.5, 5] },
    { name: "Tone 3 (dipping)", labels: xs, values: [2, 1.4, 1, 2.3, 4] },
    { name: "Tone 4 (falling)", labels: xs, values: [5, 4, 3, 2, 1] },
  ], Object.assign(CHART_BASE(), {
    x: 7.2, y: 1.4, w: 5.6, h: 5.0, chartColors: [BLUE, GREEN, AMBER, RED], lineSize: 3, lineDataSymbol: "none",
    showTitle: true, title: "Pitch contours of the four tones (Chao 1–5 scale)",
    valAxisMinVal: 0, valAxisMaxVal: 5.5, valAxisMajorUnit: 1, valAxisTitle: "pitch level", showValAxisTitle: true,
    valAxisTitleFontFace: "+mn-lt", valAxisTitleFontSize: 11, valAxisTitleColor: HEX.dk2,
    showLegend: true, legendPos: "b", objectName: "tone contour chart",
  }));
  caption(s, "Contours are the textbook Chao tone letters (55, 35, 214, 51), drawn schematically. Tone 5 (neutral) is short and unstressed.");
}

// ================================================================= 3. what the app does
{
  const s = slide("CONTENT", "What the app does");
  const steps = [["1", "Type or pick a sentence", "Pinyin and characters shown; optional reference voice to listen to"],
                 ["2", "Click the mic and read it", "Browser records raw audio and sends a WAV to the server"],
                 ["3", "Get per-character verdicts", "Correct · wrong tone · wrong sound · not heard, plus pitch plots and a progress tab"]];
  steps.forEach(([n, h, d], i) => {
    const y = 1.55 + i * 1.45;
    s.addShape(pres.shapes.OVAL, { x: 0.6, y, w: 0.7, h: 0.7, fill: { color: C.accent1 }, line: { color: C.accent1 }, objectName: "step " + n });
    s.addText(n, { isTextBox: true, x: 0.6, y, w: 0.7, h: 0.7, align: "center", valign: "middle", fontSize: 22, bold: true, color: C.background1, margin: 0 });
    text(s, h, { x: 1.55, y: y - 0.02, w: 4.6, h: 0.4, fontSize: 18, bold: true });
    text(s, d, { x: 1.55, y: y + 0.42, w: 4.6, h: 0.8, fontSize: 14, color: C.text2 });
  });
  text(s, "Example result for 我喜欢听音乐 (illustrative)", { x: 6.7, y: 1.45, w: 6.1, h: 0.4, fontSize: 14, bold: true, color: C.text2 });
  const cards = [["我", "wo3", "ok"], ["喜", "xi3", "ok"], ["欢", "huan1", "tone"], ["听", "ting1", "ok"], ["音", "yin1", "sound"], ["乐", "yue4", "ok"]];
  const col = { ok: GREEN, tone: AMBER, sound: RED };
  cards.forEach(([ch, py, st], i) => {
    const x = 6.7 + i * 1.02, y = 2.0;
    s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w: 0.92, h: 1.25, rectRadius: 0.08, fill: { color: col[st], transparency: 82 },
      line: { color: col[st], width: 2 }, objectName: "card " + ch });
    s.addText([{ text: ch, options: { fontSize: 30, breakLine: true } }, { text: py, options: { fontSize: 12, color: C.text2 } }],
      { isTextBox: true, x, y, w: 0.92, h: 1.25, align: "center", valign: "middle", color: C.text1, margin: 0 });
  });
  text(s, [
    { text: "欢  ", options: { bold: true } }, { text: "tone 1 expected, heard tone 2", options: { breakLine: true } },
    { text: "音  ", options: { bold: true } }, { text: "expected yin1, heard ying1 (in → ing)" },
  ], { x: 6.7, y: 3.45, w: 6.1, h: 0.8, fontSize: 14 });
  [["correct", GREEN], ["wrong tone", AMBER], ["wrong sound", RED], ["not heard", GREY]].forEach(([l, c], i) => {
    const x = 6.7 + i * 1.55;
    s.addShape(pres.shapes.RECTANGLE, { x, y: 4.55, w: 0.25, h: 0.25, fill: { color: c }, line: { color: c }, objectName: "legend " + l });
    text(s, l, { x: x + 0.33, y: 4.52, w: 1.2, h: 0.3, fontSize: 12, color: C.text2 });
  });
  text(s, "Diagnosis, not just a score: the model says what it heard, so the learner sees which tone they actually produced.",
    { x: 6.7, y: 5.2, w: 6.1, h: 0.9, fontSize: 14, italic: true, color: C.text2 });
}

// ================================================================= 4. approach
newSection("Approach and architecture");
{
  const s = slide("CONTENT", "Approach: recognise what was said, then compare");
  box(s, 0.6, 1.6, 2.6, 0.9, "Sentence\n你好", {});
  box(s, 3.9, 1.6, 2.4, 0.9, "pypinyin\n(with tone sandhi)", {});
  box(s, 7.0, 1.6, 2.6, 0.9, "Expected units\nn  i2  h  ao3", { fill: "E6EFF4", line: BLUE });
  box(s, 0.6, 3.3, 2.6, 0.9, "Learner audio", {});
  box(s, 3.9, 3.3, 2.4, 0.9, "Neural model\n(HuBERT + pitch + CTC)", { fill: "F6E5E3", line: RED });
  box(s, 7.0, 3.3, 2.6, 0.9, "Heard units\nn  i2  h  ao2", { fill: "E6EFF4", line: BLUE });
  arrow(s, 3.2, 2.05, 3.9, 2.05); arrow(s, 6.3, 2.05, 7.0, 2.05);
  arrow(s, 3.2, 3.75, 3.9, 3.75); arrow(s, 6.3, 3.75, 7.0, 3.75);
  box(s, 10.3, 2.45, 2.4, 0.9, "Edit-distance\nalignment", {});
  arrow(s, 9.6, 2.05, 10.3, 2.75); arrow(s, 9.6, 3.75, 10.3, 3.05);
  box(s, 10.3, 4.3, 2.4, 0.9, "好: tone 3 expected,\nheard tone 2", { fill: "FBF0DC", line: AMBER, fontSize: 13 });
  arrow(s, 11.5, 3.35, 11.5, 4.3);
  bullets(s, [
    "Units = initial + toned final (≈21 initials, ≈150 toned finals). A tone error is just a substitution of the final",
    "Labels come free from text via pypinyin, so no hand labelling. Sandhi on: 你好 is spoken ni2 hao3",
    "Scaled-down replication of “Pitch-Aware RNN-T for Mandarin MDD” (arXiv:2406.04595), with CTC instead of RNN-T",
  ], { x: 0.6, y: 5.0, w: 9.4, h: 1.8, fontSize: 15 });
}

// ================================================================= 5. model architecture
{
  const s = slide("CONTENT", "Model architecture");
  const y = 1.75, h = 1.15;
  box(s, 0.5, y + 0.9, 1.6, h, "Audio\n16 kHz", {});
  box(s, 2.6, y, 2.5, h, "chinese-hubert-base\n(frozen, 95 M)\nlayer 10 · 768-d", { fill: "E6EFF4", line: BLUE, fontSize: 13 });
  box(s, 2.6, y + 1.8, 2.5, h, "WORLD pitch tracker\n(DIO + StoneMask)\n3 features", { fill: "E6EFF4", line: BLUE, fontSize: 13 });
  arrow(s, 2.1, y + 1.47, 2.6, y + 0.57); arrow(s, 2.1, y + 1.47, 2.6, y + 2.37);
  box(s, 5.6, y + 0.9, 1.3, h, "concat\n771-d\n50 Hz", { fontSize: 13 });
  arrow(s, 5.1, y + 0.57, 5.6, y + 1.3); arrow(s, 5.1, y + 2.37, 5.6, y + 1.65);
  box(s, 7.3, y + 0.9, 1.5, h, "Conv1d\nstride 2\n384 ch", { fill: "F6E5E3", line: RED, fontSize: 13 });
  box(s, 9.2, y + 0.9, 1.6, h, "BiLSTM\n2 × 256", { fill: "F6E5E3", line: RED, fontSize: 13 });
  box(s, 11.2, y + 0.9, 1.6, h, "Linear\n+ CTC\n25 Hz", { fill: "F6E5E3", line: RED, fontSize: 13 });
  arrow(s, 6.9, y + 1.47, 7.3, y + 1.47); arrow(s, 8.8, y + 1.47, 9.2, y + 1.47); arrow(s, 10.8, y + 1.47, 11.2, y + 1.47);
  text(s, "frozen, not trained", { x: 2.6, y: y + 3.05, w: 2.5, h: 0.3, fontSize: 12, color: C.accent2, align: "center" });
  text(s, "trained head ≈ 4.4 M parameters", { x: 7.3, y: y + 2.15, w: 5.5, h: 0.3, fontSize: 12, color: C.accent1, align: "center" });
  bullets(s, [
    "Self-supervised encoder pretrained on 10k h of Mandarin (WenetSpeech); frozen features + small head is the SUPERB recipe",
    "Pitch channel: per-utterance z-scored log-F0, voiced flag, delta. Tones are pitch contours; this is the paper’s central idea",
    "CTC (blank = class 0) learns without frame-level alignments; greedy decoding, no language model",
  ], { x: 0.6, y: 5.3, w: 12.1, h: 1.5, fontSize: 15 });
}

// ================================================================= 6. system architecture (+ optional screenshot)
{
  const s = slide("CONTENT", "System: browser front end, FastAPI back end");
  const L = 0.6;
  box(s, L, 1.5, 3.3, 1.6, "Browser\nAudioWorklet mic capture\n16-bit WAV encoder\nresults, pitch plots, progress", { fontSize: 13 });
  box(s, L, 3.9, 3.3, 1.3, "FastAPI server\n/api/analyze · /api/expected\n/api/tts · /api/pitch", { fontSize: 13, fill: "E6EFF4", line: BLUE });
  box(s, L + 3.8, 3.9, 2.4, 1.3, "Coach (coach.py)\nHuBERT + head\nloaded once", { fontSize: 13, fill: "F6E5E3", line: RED });
  box(s, L + 3.8, 1.5, 2.4, 1.6, "Reference voice\noffline Matcha-TTS\n(sherpa-onnx)", { fontSize: 13 });
  arrow(s, L + 1.4, 3.1, L + 1.4, 3.9); arrow(s, L + 1.9, 3.9, L + 1.9, 3.1);
  text(s, "WAV", { x: L + 0.55, y: 3.35, w: 0.8, h: 0.3, fontSize: 11, color: C.text2, align: "right" });
  text(s, "JSON", { x: L + 2.0, y: 3.35, w: 0.8, h: 0.3, fontSize: 11, color: C.text2 });
  arrow(s, L + 3.3, 4.55, L + 3.8, 4.55); arrow(s, L + 3.3, 4.1, L + 3.8, 2.6);
  bullets(s, [
    "CPU inference; GPU used if present",
    "One request at a time, localhost only, no auth: a local study tool, not a service",
    "Docker packaging planned (course deliverable)",
  ], { x: 0.6, y: 5.6, w: 6.3, h: 1.3, fontSize: 14 });
  if (SHOT) {
    s.addImage({ path: SHOT, x: 7.2, y: 1.4, w: 5.6, h: 5.3, sizing: { type: "contain", w: 5.6, h: 5.3 }, altText: "Screenshot of the app's practice page", objectName: "app screenshot" });
  } else {
    bullets(s, [
      "Practice tab: sentence library with English, expected pinyin cards, Listen button",
      "Result: colour-coded characters, “what the model heard”, learner vs reference pitch per syllable",
      "Progress tab: phrases practised, error rate per syllable over time",
    ], { x: 7.3, y: 1.5, w: 5.4, h: 4, fontSize: 15 });
  }
}

// ================================================================= 7. datasets
newSection("Data and training");
{
  const s = slide("CONTENT", "Datasets");
  const hdr = (t) => ({ text: t, options: { bold: true, color: C.background1, fill: { color: C.text1 } } });
  const rows = [
    [hdr(""), hdr("AISHELL-1 (training + native test)"), hdr("LATIC (learner validation)")],
    ["Speakers", "400 native, disjoint train/dev/test", "4 non-native (1 Korean, ~10 yrs; 1 Chadian and 2 Russians, ~2 yrs)"],
    ["Content", "Read Mandarin, studio quality, 178 h", "Read Mandarin by learners, 16 kHz"],
    ["Used", "30,000 train utts (~37 h), 1,500 dev, 1,500 test", "2,494 utterances, 60,530 scored units"],
    ["Labels", "Transcripts → pinyin units via pypinyin", "Two pinyin annotations: the prompt and what was actually said"],
    ["Role", "Train the head; measure native accuracy", "Test detection of real learner errors (1,359 errors, 2.2 % of units)"],
    ["Source", "OpenSLR 33 (free)", "Public research corpus"],
  ].map((r, i) => i === 0 ? r : [{ text: r[0], options: { bold: true } }, r[1], r[2]]);
  s.addTable(rows, { x: 0.6, y: 1.5, w: 12.1, colW: [1.6, 5.0, 5.5], fontSize: 14, color: C.text1, fontFace: "Calibri",
    border: { type: "solid", color: "D9DEE3", pt: 0.75 }, rowH: 0.62, valign: "middle", margin: 0.08, objectName: "datasets table" });
  caption(s, "LATIC: 85 utterances dropped because the prompt contains units the model never saw (rare neutral-tone finals, erhua). No custom dataset was recorded.", 6.6);
}

// ================================================================= 8. training setup
{
  const s = slide("CONTENT", "Training setup");
  bullets(s, [
    "Encoder frozen; layer features cached once (fp16) on a Colab GPU, then only the head is trained",
    "HuBERT layer chosen by measurement: a linear probe on each of the 13 layers (~1.5 h of data)",
    "Utterances 1–15 s; utterances with digits, Latin letters or empty finals dropped",
    "Pitch vs no-pitch ablation over 3 seeds (the paper reports single runs)",
  ], { x: 0.6, y: 1.5, w: 6.4, h: 4.5 });
  const rows = [
    ["Optimizer", "AdamW, lr 1e-3, weight decay 1e-2"],
    ["Schedule", "5 % warm-up, then cosine"],
    ["Epochs", "20 (dev error floors after ~3)"],
    ["Batches", "bucketed by length, ≤ 40k frames"],
    ["Regularisation", "dropout 0.2, gradient clip 5"],
    ["Decoding", "greedy CTC, no language model"],
    ["Metric", "unit (phone) error rate, PER"],
  ].map(([a, b]) => [{ text: a, options: { bold: true } }, b]);
  s.addTable(rows, { x: 7.4, y: 1.5, w: 5.3, colW: [1.8, 3.5], fontSize: 14, color: C.text1, fontFace: "Calibri",
    border: { type: "solid", color: "D9DEE3", pt: 0.75 }, rowH: 0.55, valign: "middle", margin: 0.08, fill: { color: C.background2 }, objectName: "hyperparameter table" });
  caption(s, "PER = (substitutions + deletions + insertions) / reference units. Toneless PER ignores tone; tone ER scores only the tone of aligned finals.", 6.6);
}

// ================================================================= 9. layer sweep
newSection("Results: native speech (AISHELL-1)");
{
  const s = slide("CONTENT", "Which HuBERT layer? Upper-middle layers carry the phonetics");
  const L = Object.keys(sweep).sort((a, b) => a - b);
  s.addChart(pres.charts.BAR, [{ name: "dev PER (%)", labels: L.map((l) => "L" + l), values: L.map((l) => +(100 * sweep[l].per).toFixed(1)) }],
    Object.assign(CHART_BASE(), {
      x: 0.6, y: 1.4, w: 8.4, h: 5.2, barDir: "col", chartColors: L.map((l) => (l === "10" ? RED : l === "11" ? "C9CED4" : BLUE)),
      showValue: true, dataLabelPosition: "outEnd", dataLabelFormatCode: "0.0", showLegend: false,
      showTitle: true, title: "Linear-probe dev PER by layer (lower is better)", valAxisMinVal: 0, valAxisMaxVal: 60,
      valAxisTitle: "PER (%)", showValAxisTitle: true, valAxisTitleFontFace: "+mn-lt", valAxisTitleFontSize: 11, valAxisTitleColor: HEX.dk2,
      barGapWidthPct: 40, objectName: "layer sweep chart",
    }));
  stat(s, 9.5, 1.6, 3.3, "L10", "best layer: 5.2 % dev PER with only a linear probe", C.accent1);
  bullets(s, [
    "Error falls steadily up to layer 10, then rises: the last layers specialise in the pretraining objective",
    "Layer 11’s probe did not converge (loss 1.47 vs 0.11), so no claim that it is worse",
    "Single seed, small probe set",
  ], { x: 9.5, y: 3.5, w: 3.3, h: 3.2, fontSize: 13 });
}

// ================================================================= 10. main test results
{
  const s = slide("CONTENT", "Native test set: about 3 errors per 100 units");
  stat(s, 0.6, 1.5, 3.6, "3.05%", "PER (sound + tone)", C.accent1);
  stat(s, 4.4, 1.5, 3.6, "1.57%", "toneless PER (sounds only)", C.accent2);
  stat(s, 8.2, 1.5, 4.3, "3.43%", "tone error rate on finals", C.accent4);
  s.addChart(pres.charts.BAR, [{ name: "test finals", labels: ["Tone 1", "Tone 2", "Tone 3", "Tone 4", "Tone 5"], values: [4736, 4600, 3452, 7884, 824] }],
    Object.assign(CHART_BASE(), {
      x: 0.6, y: 3.6, w: 6.4, h: 3.1, barDir: "bar", chartColors: [BLUE], showValue: true, dataLabelPosition: "outEnd",
      dataLabelFormatCode: "#,##0", showLegend: false, showTitle: true, title: "Test finals per reference tone", valAxisHidden: true,
      valGridLine: { style: "none" }, catAxisOrientation: "maxMin", barGapWidthPct: 35, valAxisMaxVal: 9500, objectName: "tone count chart",
    }));
  bullets(s, [
    "Tone confusion is nearly diagonal: 96–99 % of each tone recognised correctly",
    "Largest confusion: tone 3 heard as tone 2 (2 %), the classic pair (both start low and rise)",
    "Neutral tone 5 is rare (824 test cases), so expect it to be weakest",
    "AISHELL-1 test: 1,500 utterances, unseen speakers, greedy CTC",
  ], { x: 7.4, y: 3.7, w: 5.3, h: 3.0, fontSize: 14 });
}

// ================================================================= 11. pitch ablation
{
  const s = slide("CONTENT", "Does the pitch channel help? Consistently, but barely");
  const metr = [["per", "PER"], ["per_toneless", "toneless PER"], ["tone_er", "tone ER"]];
  const mean = (p, m) => [0, 1, 2].reduce((a, k) => a + abl[`pitch=${p}|seed=${k}`][m], 0) / 3 * 100;
  s.addChart(pres.charts.BAR, [
    { name: "no pitch", labels: metr.map((m) => m[1]), values: metr.map((m) => +mean("False", m[0]).toFixed(3)) },
    { name: "with pitch", labels: metr.map((m) => m[1]), values: metr.map((m) => +mean("True", m[0]).toFixed(3)) },
  ], Object.assign(CHART_BASE(), {
    x: 0.6, y: 1.4, w: 7.2, h: 5.2, barDir: "col", chartColors: [GREY, RED], showValue: true, dataLabelPosition: "outEnd",
    dataLabelFormatCode: "0.00", showLegend: true, legendPos: "b", showTitle: true, title: "Test error (%), mean of 3 seeds, 12 epochs each",
    valAxisMinVal: 0, valAxisMaxVal: 4.5, barGapWidthPct: 60, objectName: "ablation chart",
  }));
  stat(s, 8.3, 1.6, 4.4, "−0.06 pp", "PER change with pitch (better in all 3 seeds)", C.accent1);
  bullets(s, [
    "≈ 13 of ~21,500 finals: real direction, tiny size",
    "Std across seeds 0.01–0.02 pp; n = 3 cannot reach significance (sign test floor p = 0.125)",
    "Likely reason: HuBERT features already encode much of the pitch, and native read speech has clear tones",
    "Shipped model uses pitch (cheap to compute)",
  ], { x: 8.3, y: 3.5, w: 4.4, h: 3.2, fontSize: 14 });
}

// ================================================================= 12. LATIC method
newSection("Results: learner speech (LATIC)");
{
  const s = slide("CONTENT", "Learner evaluation: can it find real mistakes?");
  text(s, "The risk: trained only on native speech with canonical labels, a context-aware BiLSTM might “autocorrect” a learner’s wrong tone to the expected one, hiding the very errors the app exists to find.",
    { x: 0.6, y: 1.45, w: 12.1, h: 0.9, fontSize: 16 });
  box(s, 0.6, 2.7, 3.5, 0.9, "C  canonical (prompt)\nma1  ma1", { fontSize: 14 });
  box(s, 0.6, 3.9, 3.5, 0.9, "A  actual (annotator)\nma1  ma2", { fontSize: 14, fill: "E3F0E7", line: GREEN });
  box(s, 0.6, 5.1, 3.5, 0.9, "H  heard (model)\nma1  ma2", { fontSize: 14, fill: "F6E5E3", line: RED });
  text(s, "true error: C ≠ A after alignment\nflagged: C ≠ H after alignment", { x: 4.4, y: 3.95, w: 3.0, h: 1.0, fontSize: 13, color: C.text2 });
  const gx = 8.4, gy = 3.0, cw = 2.15, ch = 1.25;
  text(s, "flagged", { x: gx, y: gy - 0.4, w: cw, h: 0.3, fontSize: 13, bold: true, align: "center" });
  text(s, "not flagged", { x: gx + cw, y: gy - 0.4, w: cw, h: 0.3, fontSize: 13, bold: true, align: "center" });
  text(s, "true error", { x: gx - 1.3, y: gy + 0.45, w: 1.2, h: 0.4, fontSize: 13, bold: true, align: "right" });
  text(s, "correct", { x: gx - 1.3, y: gy + ch + 0.45, w: 1.2, h: 0.4, fontSize: 13, bold: true, align: "right" });
  box(s, gx, gy, cw, ch, "TR  true reject\n(right or wrong\ndiagnosis)", { fill: "E3F0E7", line: GREEN, fontSize: 12 });
  box(s, gx + cw, gy, cw, ch, "FA  false accept\n“autocorrected”", { fill: "FBF0DC", line: AMBER, fontSize: 12 });
  box(s, gx, gy + ch, cw, ch, "FR  false reject\n(false alarm)", { fill: "F6E5E3", line: RED, fontSize: 12 });
  box(s, gx + cw, gy + ch, cw, ch, "TA  true accept", { fill: "E3F0E7", line: GREEN, fontSize: 12 });
  caption(s, "Standard MDD scoring per canonical unit (Li et al. 2016; Leung et al. 2019). Recall = TR/(TR+FA), precision = TR/(TR+FR). LATIC writes 3-3 sandhi as tone 3, so a heard tone 2 there counts as a match.", 6.5);
}

// ================================================================= 13. LATIC headline
const o = latic.overall;
{
  const s = slide("CONTENT", "LATIC: finds 93 % of real errors, but flags too much");
  stat(s, 0.6, 1.45, 2.9, pct(o.recall, 0), "recall: real errors flagged", C.accent3);
  stat(s, 3.6, 1.45, 2.9, pct(o.false_acceptance_rate, 1), "false acceptance (autocorrected)", C.accent3);
  stat(s, 6.6, 1.45, 2.9, pct(o.false_rejection_rate, 0), "false rejection: correct units flagged", C.accent1);
  stat(s, 9.6, 1.45, 3.1, o.precision.toFixed(2), "precision (F1 " + o.f1.toFixed(2) + ")", C.accent1);
  s.addChart(pres.charts.BAR, [
    { name: "PER (%)", labels: ["AISHELL native", "LATIC all", "0010 (~10 yrs)", "0011 (~2 yrs)", "0012 (~2 yrs)", "0013 (~2 yrs)"],
      values: [3.05, +(100 * o.PER_H_vs_actual).toFixed(1), ...["0010", "0011", "0012", "0013"].map((k) => +(100 * latic.per_speaker[k].PER_H_vs_actual).toFixed(1))] },
  ], Object.assign(CHART_BASE(), {
    x: 0.6, y: 3.45, w: 7.4, h: 3.35, barDir: "col", chartColors: [BLUE, RED, "D98880", "D98880", "D98880", "D98880"],
    showValue: true, dataLabelPosition: "outEnd", dataLabelFormatCode: "0.0", showLegend: false, showTitle: true,
    title: "Unit error rate vs what was actually said (%)", valAxisMinVal: 0, valAxisMaxVal: 40, barGapWidthPct: 40, catAxisLabelFontSize: 11,
    objectName: "PER domain shift chart",
  }));
  bullets(s, [
    "Recall is real signal: flagging a random 25 % of units would catch ~25 % of errors, not 93 %",
    "PER jumps 3 % → 27 %: accented, hesitant speech and different recording conditions (domain shift)",
    "Only 2.2 % of units are true errors, so a 25 % false-alarm rate swamps precision",
  ], { x: 8.4, y: 3.6, w: 4.3, h: 3.0, fontSize: 14 });
  caption(s, `${o.utts.toLocaleString("en-US")} utterances, ${o.canonical_units.toLocaleString("en-US")} units, ${o.true_errors.toLocaleString("en-US")} annotated errors. Single run, greedy decoding, no threshold tuning.`, 6.9);
}

// ================================================================= 14. autocorrect
{
  const s = slide("CONTENT", "The “autocorrect” hypothesis is not supported");
  const bt = latic.by_error_type;
  const types = [["sound", "sound errors"], ["deletion", "deletions"], ["tone", "tone errors"]];
  const lab = types.map((t) => `${t[1]} (n=${bt[t[0]].n})`);
  s.addChart(pres.charts.BAR, [
    { name: "flagged, right diagnosis", labels: lab, values: types.map((t) => +(100 * bt[t[0]].correctly_diagnosed / bt[t[0]].n).toFixed(1)) },
    { name: "flagged, wrong diagnosis", labels: lab, values: types.map((t) => +(100 * (bt[t[0]].detected - bt[t[0]].correctly_diagnosed) / bt[t[0]].n).toFixed(1)) },
    { name: "missed (autocorrected)", labels: lab, values: types.map((t) => +(100 * bt[t[0]].autocorrected / bt[t[0]].n).toFixed(1)) },
  ], Object.assign(CHART_BASE(), {
    x: 0.6, y: 1.4, w: 7.4, h: 5.3, barDir: "bar", barGrouping: "percentStacked", chartColors: [GREEN, "9CC5A8", AMBER],
    showValue: true, dataLabelPosition: "ctr", dataLabelFormatCode: "0", showLegend: true, legendPos: "b",
    showTitle: true, title: "What happened to each annotated learner error (%)", catAxisOrientation: "maxMin", barGapWidthPct: 45,
    valAxisHidden: true, objectName: "error type chart",
  }));
  stat(s, 8.4, 1.5, 2.1, pct(o.PER_H_vs_actual), "PER vs what was said", C.accent3);
  stat(s, 10.6, 1.5, 2.1, pct(o.PER_H_vs_canonical), "PER vs the prompt", C.text2);
  bullets(s, [
    "Output is closer to what learners said than to the prompt it would “autocorrect” to",
    "Tone errors are the hardest: 81 % flagged, 19 % autocorrected, 47 % given the exact right tone",
    `Overall, ${pct(o.diagnostic_accuracy, 0)} of flagged errors get the exact right diagnosis`,
  ], { x: 8.4, y: 3.5, w: 4.3, h: 3.2, fontSize: 14 });
}

// ================================================================= 15. false rejections
{
  const s = slide("CONTENT", "Where the false alarms come from");
  const fr = latic.false_rejections_by_kind;
  s.addChart(pres.charts.DOUGHNUT, [{ name: "false rejections", labels: ["tone", "sound", "deletion"], values: [fr.tone, fr.sound, fr.deletion] }],
    Object.assign(CHART_BASE(), {
      x: 0.6, y: 1.4, w: 5.2, h: 5.3, chartColors: [AMBER, RED, GREY], holeSize: 55, showPercent: true, showValue: false,
      dataLabelFontSize: 12, showLegend: true, legendPos: "b", showTitle: true,
      title: `False rejections by kind (n = ${(fr.tone + fr.sound + fr.deletion).toLocaleString("en-US")})`, objectName: "false rejection doughnut",
    }));
  const spk = ["0010", "0011", "0012", "0013"];
  s.addChart(pres.charts.BAR, [
    { name: "false rejection rate (%)", labels: spk.map((k) => "speaker " + k), values: spk.map((k) => +(100 * latic.per_speaker[k].false_rejection_rate).toFixed(1)) },
    { name: "recall (%)", labels: spk.map((k) => "speaker " + k), values: spk.map((k) => +(100 * latic.per_speaker[k].recall).toFixed(1)) },
  ], Object.assign(CHART_BASE(), {
    x: 6.2, y: 1.4, w: 6.5, h: 3.5, barDir: "col", chartColors: [RED, GREEN], showValue: true, dataLabelPosition: "outEnd",
    dataLabelFormatCode: "0", showLegend: true, legendPos: "b", showTitle: true, title: "Per speaker (%)",
    valAxisMinVal: 0, valAxisMaxVal: 110, valAxisHidden: true, valGridLine: { style: "none" }, barGapWidthPct: 50, objectName: "per speaker chart",
  }));
  bullets(s, [
    "Most false alarms are tones; the advanced learner (0010) gets half the false alarms of the others",
    "Ground truth is probably incomplete: tone errors are marked on only 0.33 % of units, implausibly low for 2-year learners, so true precision is above 0.08",
  ], { x: 6.2, y: 5.1, w: 6.5, h: 1.7, fontSize: 14 });
}

// ================================================================= 16. limitations
newSection("Wrap-up");
{
  const s = slide("CONTENT", "Limitations");
  const items = [
    ["Domain", "Trained on native studio read speech; learners and browser mics are out of domain (3 % → 27 % PER)"],
    ["Hard verdicts", "Greedy CTC with no confidence: a mishearing looks exactly like a learner error"],
    ["Labels", "Canonical pinyin, not what natives actually said; sandhi rules are approximate"],
    ["Evaluation", "LATIC has 4 speakers and sparse tone annotation; 3-3 sandhi cannot be scored"],
    ["Pitch", "Creaky tone 3 can drop out of the pitch tracker; neutral tone is rare in training"],
    ["Deployment", "Single user, one request at a time, no authentication"],
  ];
  items.forEach(([h, d], i) => {
    const col = i % 2, row = Math.floor(i / 2);
    const x = 0.6 + col * 6.2, y = 1.5 + row * 1.75;
    s.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w: 5.9, h: 1.5, rectRadius: 0.08, fill: { color: C.background2 }, line: { color: "E4E7EB" }, objectName: "limit " + h });
    text(s, h, { x: x + 0.25, y: y + 0.15, w: 5.4, h: 0.4, fontSize: 17, bold: true, color: C.accent1 });
    text(s, d, { x: x + 0.25, y: y + 0.6, w: 5.4, h: 0.8, fontSize: 14 });
  });
}

// ================================================================= 17. conclusion
{
  const s = slide("CLOSING", "Takeaways and next steps");
  s.addText([
    { text: "Works on native speech (3 % PER) and catches 93 % of real learner errors, without autocorrecting them away", options: { bullet: true, breakLine: true } },
    { text: "Main weakness: 1 in 4 correct units is flagged, mostly on tones", options: { bullet: true, breakLine: true } },
    { text: "Next: expose CTC posteriors or a GOP-style confidence and flag only what the model is sure of, with the threshold tuned on held-out LATIC speakers", options: { bullet: true, breakLine: true } },
    { text: "Then: augment or fine-tune on learner speech, and use word-aware sandhi for the expected tones", options: { bullet: true } },
  ], { placeholder: "body", paraSpaceAfter: 14 });
}

(async () => {
  await pres.writeFile({ fileName: OUT });
  await applyTheme(OUT, THEME);
  console.log("wrote", OUT);
})();
