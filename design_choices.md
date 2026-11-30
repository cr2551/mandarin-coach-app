# Design choices

## Syllable timing (splitting recordings into syllables)

- **CTC forced alignment of the *expected* units** (`coach.ctc_forced_align`, a Viterbi search over the head's
  log-probs restricted to paths that spell the sentence). Aligning to the expected text, not to what the model heard,
  gives the learner's recording and the reference voice the same list of syllables, so syllable *k* always pairs with
  syllable *k*. A wrong tone does not break it (`ma3` vs `ma2` share the sound). Tested against brute-force search.
- **Same aligner for the reference voice.** The TTS engine knows its own durations but sherpa-onnx does not expose
  them; running the same model on both recordings is simpler and treats them identically (~0.1–0.3 s per sentence).
- **Edges, not just positions.** CTC is spiky: each unit fires on 1–2 frames, so alignment gives positions. A vowel's
  spike comes early in the vowel, so "halfway between spikes" cut long tone-3 vowels short. Instead each cut snaps to
  the start of an unvoiced stretch (consonant closure or pause) before the next syllable, from the pitch tracker's
  voicing; if there is none, it falls back to just before the next syllable's first spike. Accuracy roughly ±40–80 ms.
- **Reliability flag.** `evidence` = the model's probability for the syllable's sounds (tone ignored) at the aligned
  frames. A skipped syllable gets squeezed in with near-zero evidence and is marked unreliable (shown as "?").
- **Comparison aligned per syllable**: time→x is piecewise linear, one piece per syllable, so the learner's syllable
  *k* is drawn over the reference's syllable *k*; the pitch movement inside a syllable is not warped (unlike DTW,
  which would bend the learner's contour toward the reference and hide differences).
- **Per-syllable pitch description** (rise/fall/level/dip in semitones) is a display aid with a rough 1.5-semitone
  threshold, independent of the model's verdict; not a calibrated tone classifier.

Observed limitation: the pitch tracker can lose creaky tone-3 vowels (seen on the reference voice's 喜 in
我喜欢听音乐), which leaves gaps in the contour and weakens the voicing-based edges there.

## Validation on learner speech (LATIC)

**Why this test.** All earlier accuracy numbers are on native speech (AISHELL-1). The app exists to find *learner*
errors, and the main risk was that the model "autocorrects" a wrong tone to the expected one because its BiLSTM sees
the context. Only annotated learner speech can test that.

**Data.** LATIC: read Mandarin by 4 non-native speakers (Korean, ~10 years of study; Chadian, 2 years; two Russians,
~2 years), 16 kHz. Each utterance has two pinyin annotations: `Orignial_Notations` (canonical pinyin of the prompt)
and `Testing_Notations` (what the speaker actually said, written by annotators). 2,494 utterances / 60,530
canonical units were scored. 85 utterances were dropped because the prompt contains units outside the model's
vocabulary (unseen neutral-tone finals such as `you5`, `xing5`, and erhua).

**Method** (`eval_latic.py`; outputs in `results/`). Three unit sequences per utterance: **C** canonical, **A**
actual (ground truth), **H** heard (model, greedy CTC). A canonical unit is a *true error* if it is substituted or
deleted in align(C, A), and *flagged* if it is substituted or deleted in align(C, H). Standard MDD counts follow:
TA (correct, not flagged), FR (correct, flagged), FA (error, not flagged), TR (error, flagged), split into CD
(model also says what was actually said) and DE. Precision = TR/(TR+FR), recall = TR/(TR+FA).
Two normalisations were needed: LATIC writes ü both as `v` and `u` (unified), and both of its annotations write
3-3 sequences with tone 3 on the first syllable (`ni3 hao3`; 852 of 854 cases in the actual-pronunciation notation)
while the model was trained on the spoken form (`ni2 hao3`), so a heard tone 2 before a canonical tone 3 counts as a
match. (The canonical notation does write the 一/不 changes, e.g. `yi2 ge4`, `bu2 guo4`; only 3-3 is left unwritten.) Insertions (fillers such as 呃) are not scored.

**Results.**

| Metric | LATIC (learners) |
|---|---|
| PER of model vs what was actually said | 27.1 % (native AISHELL test: 3.05 %) |
| PER of model vs canonical prompt | 29.2 % |
| Recall (true errors flagged) | 0.932 |
| False acceptance rate (true errors where the model output the prompt) | 0.068 |
| False rejection rate (correct units flagged) | 0.255 |
| Precision / F1 | 0.078 / 0.143 |
| Diagnostic accuracy (flagged errors where model output = actual) | 0.638 |

| Annotated error type | n | recall | autocorrected (FA) |
|---|---|---|---|
| sound | 876 | 0.975 | 22 |
| deletion | 285 | 0.884 | 33 |
| tone | 198 | 0.808 | 38 |

Per speaker, the most advanced learner (0010) has PER 14.8 % and FRR 0.13; the 2-year learners have PER
28.7–34.2 % and FRR 0.28–0.33. Of the 15,069 false rejections, 8,710 are tone deviations, 6,077 sound, 282 deletion.

**Interpretation.**
- **The autocorrect hypothesis is not supported.** The model's output is closer to what learners said than to the
  prompt (27.1 % vs 29.2 % PER), and it reproduced the prompt for only 6.8 % of real errors (19 % for tone errors).
- **Recall is real signal, not a side effect of flagging a lot.** Flagging a random 25 % of units would catch about
  25 % of errors; the model catches 93 %.
- **The weakness is over-flagging.** One correct unit in four is flagged, mostly on tones. PER rises from 3 % on
  native speech to 27 % on learners, which is the expected domain shift (accented, hesitant speech; different
  recording conditions) becoming measurable.
- **The ground truth is probably incomplete for tones.** Annotators marked tone errors on only 0.33 % of units, which
  is implausibly low for learners with ~2 years of study. Some "false" tone rejections are likely real but unmarked
  errors, so the true precision is somewhere above 0.078. LATIC cannot tell us how much higher.
- **LATIC cannot score 3-3 sandhi.** The tone 3 written at 3-3 positions could be a convention (the learner said
  `ni2 hao3`, annotators wrote `ni3`) or an accurate record of a learner who did not apply sandhi. The model's output
  suggests both happen. At positions annotated as correct tone 3 (with the final's sound heard correctly), the model
  heard tone 2 in 19.9 % of 3-3 positions (n = 929) vs 11.5 % of other tone-3 positions (n = 4,068). For the
  10-year learner it was 22.7 % vs 9.3 %. So mostly learners really said tone 3, and the excess tone 2 is probably
  real sandhi written as tone 3. Single cases cannot be told apart, because the model mishears learner tones as 1 or 4
  about 10 % of the time anywhere. Combined with the leniency rule, whatever a learner does at these ~4 % of
  positions is scored as correct. The evaluation therefore says nothing about whether the app can coach sandhi
  (a forgotten sandhi is never counted as an error).

**Limitations.** Only 4 speakers (wide per-speaker spread, so treat averages cautiously); single run, greedy decoding,
no confidence threshold, so no precision–recall trade-off could be tuned; the app builds its expected pinyin with
`pypinyin`, not LATIC's canonical notation, so the app can differ slightly where the two disagree (polyphones,
sandhi); the sandhi leniency is based on adjacency only, so it also accepts tone 2 where sandhi should not apply
(across a pause that punctuation-free notation hides, or the syllable that keeps tone 3 in a run such as 小老虎
`xiao3 lao2 hu3`). These are genuine tone-3 → tone-2 errors scored as correct; computing the expected tones with
`pypinyin`'s word-aware sandhi would fix that.

**Consequence for the design.** The next improvement is to expose confidence (CTC posteriors or a GOP-style score)
and only flag units the model is sure about. That trades some of the high recall for fewer false alarms, and a
threshold can be chosen on some LATIC speakers and reported on the others.

## Future

### Translation and flexible sentence input

We might add translation so the learner is not limited to typing Chinese characters:

- **English → Chinese:** type a phrase in English; the app shows the Chinese characters and pinyin, and the
  learner then does the usual pronunciation practice on that sentence.
- **Chinese or pinyin → English:** when the learner types Chinese characters (or pinyin), a click reveals the
  English translation, hidden by default so it does not get in the way of reading practice.
- **Pinyin → characters:** typed pinyin (with or without tone marks) is converted to characters first. This is
  the hard part, because pinyin is ambiguous without context (*shi* can be 是, 十, 事, 市, 试…).

Options considered (not decided):

| Option | Pros | Cons |
|---|---|---|
| Claude API | Best quality; handles pinyin → characters from context; natural, learner-friendly sentences | Needs an API key, internet and a small per-request cost |
| Offline translation models (Helsinki-NLP opus-mt en→zh and zh→en, ~310 MB each, via `transformers`) | Free, no key, works offline and in Docker | Stiffer translations; cannot reliably convert pinyin to characters |
| Offline models + Claude API only for pinyin | Most robust | Most moving parts and downloads |

Whatever the engine, the pinyin shown for practice should still come from `pypinyin` (the same labels the model
was trained on), not from the translator, so the expected pronunciation stays consistent with the model.
