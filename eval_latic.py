"""Evaluate the trained head on LATIC (non-native Mandarin read speech) as a mispronunciation detector.

LATIC layout (what this script expects):
    <root>/SCRIPT/Orignial_Notations/<spk>.TXT   canonical pinyin of the prompt      (sic: "Orignial")
    <root>/SCRIPT/Testing_Notations/<spk>.TXT    pinyin of what the learner ACTUALLY said (annotator)
    <root>/WAVA/SPEAKER<spk>.zip                 SPEAKER<spk>/SESSION0/<uid>.WAV, 16 kHz mono
Each TXT line: "<uid>\t<syl> <syl> ...", syllables like "xv3" / "xu3" (both spellings occur for ü).

Three sequences per utterance, all in the model's unit scheme (initial + toned final):
    C = canonical (what should be said)   A = actual (annotated ground truth)   H = heard (model output)
Ground-truth error at canonical unit i  <=>  C_i is substituted/deleted in align(C, A).
Model flags unit i                      <=>  C_i is substituted/deleted in align(C, H).
Then the standard MDD counts (e.g. Li et al. 2016; Leung et al. 2019):
    TA true accept, FR false reject, FA false accept, TR true reject (CD correct diagnosis / DE diagnosis error)
    precision = TR/(TR+FR), recall = TR/(TR+FA), FAR = FA/(FA+TR)  (the "autocorrect" rate).
Insertions (fillers such as 呃) are not scored by this per-canonical-unit scheme.

Tone sandhi: LATIC writes 3-3 sequences with tone 3 on the first syllable (ni3 hao3) in both annotations, whether or
not the learner applied sandhi; the model was trained on the spoken form (ni2 hao3). So when canonical syllable k has tone 3 and syllable k+1 has tone 3, a heard tone 2 counts as a match.

Usage:
    python eval_latic.py "C:/path/to/LATIC Speech Corpus"            # runs inference (cached) + metrics
    python eval_latic.py "<root>" --limit 20                          # quick smoke run
Outputs results/latic_hyp.jsonl (cache of model outputs) and results/latic_metrics.json.
"""
import argparse
import collections
import io
import json
import re
import sys
import time
import zipfile
from pathlib import Path

import numpy as np
import soundfile as sf
from pypinyin.contrib.tone_convert import to_finals_tone3, to_initials

import coach as C

SPEAKERS = ["0010", "0011", "0012", "0013"]
OUT = Path(__file__).parent / "results"


# ------------------------------------------------------------------ annotation -> units
def syllable_to_units(s, vocab):
    """'xv3' / 'xu3' -> ['x', 'ü3'];  'gui4' -> ['g', 'uei4'];  None if it can't be expressed in the vocab."""
    if not re.fullmatch(r"[a-zü]+[1-5]", s):
        return None
    s = s.replace("ü", "v")
    s = re.sub(r"^([jqxy])v", r"\1u", s)            # pypinyin wants ju/qu/xu/yu for ü after j q x y
    ini = to_initials(s, strict=True)
    fin = to_finals_tone3(s, strict=True, neutral_tone_with_five=True).replace("v", "ü")
    units = ([ini] if ini else []) + [fin]
    return units if fin and all(u in vocab for u in units) else None


def sentence_to_units(sylls, vocab, keep_oov=False):
    """-> (units, syllable index of each unit) or None if any syllable is unconvertible (unless keep_oov)."""
    units, idx = [], []
    for k, s in enumerate(sylls):
        u = syllable_to_units(s, vocab)
        if u is None:
            if not keep_oov:
                return None
            u = [f"<oov:{s}>"]
        units += u
        idx += [k] * len(u)
    return units, idx


def read_notations(path):
    out = {}
    for line in Path(path).read_text(encoding="utf-8-sig").splitlines():
        if "\t" in line:
            uid, txt = line.split("\t", 1)
            out[uid.strip()] = txt.split()
    return out


# ------------------------------------------------------------------ alignment with a custom match function
def align_eq(ref, hyp, eq):
    """Levenshtein like coach.align, but ref[i] matches hyp[j] iff eq(i, hyp[j]). Returns ops (op, i, j)."""
    n, m = len(ref), len(hyp)
    M = [[eq(i, hyp[j]) for j in range(m)] for i in range(n)]
    D = np.zeros((n + 1, m + 1), dtype=np.int32)
    D[:, 0] = np.arange(n + 1)
    D[0, :] = np.arange(m + 1)
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            D[i, j] = min(D[i-1, j-1] + (not M[i-1][j-1]), D[i-1, j] + 1, D[i, j-1] + 1)
    ops, i, j = [], n, m
    while i > 0 or j > 0:
        if i > 0 and j > 0 and D[i, j] == D[i-1, j-1] + (not M[i-1][j-1]):
            ops.append(("ok" if M[i-1][j-1] else "sub", i-1, j-1)); i -= 1; j -= 1
        elif i > 0 and D[i, j] == D[i-1, j] + 1:
            ops.append(("del", i-1, None)); i -= 1
        else:
            ops.append(("ins", None, j-1)); j -= 1
    return ops[::-1]


def per_canonical(ref, hyp, eq):
    """For each ref position: (aligned hyp unit or None if deleted, matched?). Also the number of edits."""
    got, edits = [(None, False)] * len(ref), 0
    for op, i, j in align_eq(ref, hyp, eq):
        if op != "ok":
            edits += 1
        if i is not None:
            got[i] = (hyp[j] if j is not None else None, op == "ok")
    return got, edits


def is_sandhi_slot(i, c_units, c_idx, c_sylls):
    """Canonical unit i is a tone-3 final and the next canonical syllable is also tone 3."""
    k = c_idx[i]
    return C.tone_of(c_units[i]) == "3" and k + 1 < len(c_sylls) and c_sylls[k + 1].endswith("3")


def same_or_sandhi(ref_unit, h, slot):
    return h == ref_unit or (slot and C.tone_of(ref_unit) == "3" and h == ref_unit[:-1] + "2")


# ------------------------------------------------------------------ data + inference
def load_latic(root, vocab):
    root = Path(root)
    items, dropped = [], collections.Counter()
    for spk in SPEAKERS:
        orig = read_notations(root / "SCRIPT" / "Orignial_Notations" / f"{spk}.TXT")
        test = read_notations(root / "SCRIPT" / "Testing_Notations" / f"{spk}.TXT")
        for uid, c_syl in orig.items():
            if uid not in test:
                dropped["no testing notation"] += 1; continue
            c = sentence_to_units(c_syl, vocab)
            if c is None:
                dropped["canonical not in vocab"] += 1; continue
            a = sentence_to_units(test[uid], vocab, keep_oov=True)
            items.append(dict(uid=uid, spk=spk, c_syl=c_syl, a_syl=test[uid], c=c[0], c_idx=c[1], a=a[0]))
    return items, dropped


def run_inference(root, items, cache_path, ckpt):
    done = {}
    if cache_path.exists():
        for line in cache_path.read_text(encoding="utf-8").splitlines():
            r = json.loads(line); done[r["uid"]] = r
    todo = [it for it in items if it["uid"] not in done]
    if not todo:
        return done
    print(f"loading model ({len(todo)} utterances to decode, {len(done)} cached)", flush=True)
    coach = C.Coach(ckpt)
    zips = {}
    t0 = time.time()
    with cache_path.open("a", encoding="utf-8") as f:
        for n, it in enumerate(todo, 1):
            spk = it["spk"]
            if spk not in zips:
                zips[spk] = zipfile.ZipFile(Path(root) / "WAVA" / f"SPEAKER{spk}.zip")
            name = f"SPEAKER{spk}/SESSION0/{it['uid']}.WAV"
            try:
                wav, sr = sf.read(io.BytesIO(zips[spk].read(name)), dtype="float32")
            except KeyError:
                r = dict(uid=it["uid"], error="wav missing")
            else:
                wav = C.to_16k_mono(wav, sr)
                dur = len(wav) / C.SR
                if not (C.MIN_SECONDS <= dur <= C.MAX_SECONDS):
                    r = dict(uid=it["uid"], error=f"duration {dur:.2f}s out of range")
                else:
                    heard, _, _ = coach.hear(wav)
                    r = dict(uid=it["uid"], heard=heard, duration=round(dur, 3))
            f.write(json.dumps(r, ensure_ascii=False) + "\n"); f.flush()
            done[r["uid"]] = r
            if n % 50 == 0 or n == len(todo):
                el = time.time() - t0
                print(f"  {n}/{len(todo)}  {el/n:.2f} s/utt  eta {el/n*(len(todo)-n)/60:.1f} min", flush=True)
    return done


# ------------------------------------------------------------------ metrics
def err_type(c, a):
    if a is None:
        return "deletion"
    if C.tone_of(c) and C.tone_of(a) and C.strip_tone(c) == C.strip_tone(a):
        return "tone"
    return "sound"


def evaluate(items, hyps):
    tot = collections.Counter()
    by_spk = collections.defaultdict(collections.Counter)
    by_type = collections.defaultdict(collections.Counter)      # truth error type -> FA / CD / DE
    tone_conf = collections.Counter()                            # (canonical, actual, heard) tone at true tone errors
    missed = collections.Counter()                               # (canonical, actual) for false acceptances
    fr_type = collections.Counter()                              # tone / sound / deletion among false rejections
    for it in items:
        h = hyps.get(it["uid"])
        if not h or "heard" not in h:
            tot["utt_skipped"] += 1; continue
        c, a, H = it["c"], it["a"], h["heard"]
        slot = [is_sandhi_slot(i, c, it["c_idx"], it["c_syl"]) for i in range(len(c))]
        truth, e_ca = per_canonical(c, a, lambda i, x: x == c[i])
        pred, e_ch = per_canonical(c, H, lambda i, x: same_or_sandhi(c[i], x, slot[i]))
        # model vs what was actually said: strict match (no sandhi leniency), so slightly pessimistic on tones
        _, e_ah = per_canonical(a, H, lambda i, x: x == a[i])
        s = by_spk[it["spk"]]
        for cnt in (tot, s):
            cnt["utts"] += 1; cnt["C_units"] += len(c); cnt["A_units"] += len(a)
            cnt["edits_C_vs_A"] += e_ca; cnt["edits_H_vs_C"] += e_ch; cnt["edits_H_vs_A"] += e_ah
        for i in range(len(c)):
            a_i, t_ok = truth[i]
            h_i, p_ok = pred[i]
            if t_ok:
                key = "TA" if p_ok else "FR"
            elif p_ok:
                key = "FA"
            else:
                key = "CD" if (h_i is not None and a_i is not None and same_or_sandhi(a_i, h_i, slot[i])) \
                    or (h_i is None and a_i is None) else "DE"
            for cnt in (tot, s):
                cnt[key] += 1
            if key == "FR":                       # what kind of deviation the model reported on a correct unit
                fr_type[err_type(c[i], h_i)] += 1
            if not t_ok:
                et = err_type(c[i], a_i)
                by_type[et][key] += 1
                if et == "tone":
                    tone_conf[(C.tone_of(c[i]), C.tone_of(a_i), (C.tone_of(h_i) or "x") if h_i else "-")] += 1
                if key == "FA":
                    missed[(c[i], a_i or "∅")] += 1
    return dict(tot=tot, by_spk=by_spk, by_type=by_type, tone_conf=tone_conf, missed=missed, fr_type=fr_type)


def summarise(cnt):
    TA, FR, FA, CD, DE = (cnt[k] for k in ("TA", "FR", "FA", "CD", "DE"))
    TR = CD + DE
    div = lambda a, b: a / b if b else float("nan")
    p, r = div(TR, TR + FR), div(TR, TR + FA)
    return dict(
        utts=cnt["utts"], canonical_units=TA + FR + FA + TR, true_errors=FA + TR,
        learner_error_rate=div(FA + TR, TA + FR + FA + TR),
        TA=TA, FR=FR, FA=FA, TR=TR, CD=CD, DE=DE,
        precision=p, recall=r, f1=div(2 * p * r, p + r),
        false_rejection_rate=div(FR, TA + FR), false_acceptance_rate=div(FA, FA + TR),
        diagnostic_accuracy=div(CD, TR),
        PER_H_vs_actual=div(cnt["edits_H_vs_A"], cnt["A_units"]),
        PER_H_vs_canonical=div(cnt["edits_H_vs_C"], cnt["C_units"]),
        PER_actual_vs_canonical=div(cnt["edits_C_vs_A"], cnt["C_units"]),
    )


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("latic_root")
    ap.add_argument("--ckpt", default=str(Path(__file__).parent / "head.pt"))
    ap.add_argument("--limit", type=int, default=0, help="only the first N utterances per speaker")
    args = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")

    import torch
    vocab = set(torch.load(args.ckpt, map_location="cpu", weights_only=True)["vocab"][1:])
    items, dropped = load_latic(args.latic_root, vocab)
    if args.limit:
        per = collections.Counter(); keep = []
        for it in items:
            if per[it["spk"]] < args.limit:
                keep.append(it); per[it["spk"]] += 1
        items = keep
    print(f"{len(items)} utterances; dropped: {dict(dropped)}")
    OUT.mkdir(exist_ok=True)
    hyps = run_inference(args.latic_root, items, OUT / "latic_hyp.jsonl", args.ckpt)
    ev = evaluate(items, hyps)

    res = dict(overall=summarise(ev["tot"]),
               per_speaker={k: summarise(v) for k, v in sorted(ev["by_spk"].items())},
               by_error_type={k: dict(n=sum(v.values()), detected=v["CD"] + v["DE"], correctly_diagnosed=v["CD"],
                                      autocorrected=v["FA"], recall=(v["CD"] + v["DE"]) / max(1, sum(v.values())))
                              for k, v in sorted(ev["by_type"].items())},
               tone_errors_canonical_actual_heard={"->".join(k): n for k, n in ev["tone_conf"].most_common()},
               false_rejections_by_kind=dict(ev["fr_type"]),
               top_missed_errors_canonical_to_actual={f"{c}->{a}": n for (c, a), n in ev["missed"].most_common(25)},
               dropped_utterances=dict(dropped), skipped_no_audio=ev["tot"]["utt_skipped"])
    (OUT / "latic_metrics.json").write_text(json.dumps(res, ensure_ascii=False, indent=2), encoding="utf-8")

    o = res["overall"]
    print(f"\n== LATIC, {o['utts']} utterances, {o['canonical_units']} canonical units, "
          f"{o['true_errors']} annotated errors ({100*o['learner_error_rate']:.1f}%)")
    print(f"PER model vs actual    {100*o['PER_H_vs_actual']:6.2f}%  (recognition of what learners said)")
    print(f"PER model vs canonical {100*o['PER_H_vs_canonical']:6.2f}%  (lower than the line above => leans to the prompt)")
    print(f"PER actual vs canonical{100*o['PER_actual_vs_canonical']:6.2f}%")
    print(f"precision {o['precision']:.3f}  recall {o['recall']:.3f}  F1 {o['f1']:.3f}  "
          f"FRR {o['false_rejection_rate']:.3f}  FAR {o['false_acceptance_rate']:.3f}  "
          f"diag.acc {o['diagnostic_accuracy']:.3f}")
    print("TA FR FA CD DE:", o["TA"], o["FR"], o["FA"], o["CD"], o["DE"])
    print("\nper speaker (P / R / F1 / FRR / PER vs actual):")
    for k, v in res["per_speaker"].items():
        print(f"  {k}: {v['precision']:.3f} / {v['recall']:.3f} / {v['f1']:.3f} / {v['false_rejection_rate']:.3f}"
              f" / {100*v['PER_H_vs_actual']:.1f}%   ({v['true_errors']} errors)")
    print("\nby annotated error type:")
    for k, v in res["by_error_type"].items():
        print(f"  {k:8s} n={v['n']:5d}  recall {v['recall']:.3f}  autocorrected {v['autocorrected']}"
              f"  correctly diagnosed {v['correctly_diagnosed']}")
    print("false rejections by kind of reported deviation:", dict(ev["fr_type"]))
    print(f"\nwrote {OUT / 'latic_metrics.json'}")


if __name__ == "__main__":
    main()
