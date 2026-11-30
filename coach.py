"""Inference code for the Mandarin pronunciation coach.

Everything here is copied (and lightly adapted) from the training notebook so that the app computes
features EXACTLY the way the model saw them during training:
  - label scheme / text -> pinyin units        (notebook section 3)
  - F0 features (WORLD DIO + StoneMask)        (section 4)
  - ConvBLSTMHead + CTC greedy decoding        (section 5)
  - Coach: audio + expected sentence -> report (section 10)
If you change something in the notebook (label scheme, F0 settings, head sizes), change it here too.
"""
import math
import re
import threading

import numpy as np
import pyworld as pw
import torch
import torch.nn as nn
import torch.nn.functional as F
from pypinyin import Style, lazy_pinyin
from scipy.signal import resample_poly
from torch.nn.utils.rnn import pack_padded_sequence, pad_packed_sequence
from transformers import HubertModel, Wav2Vec2FeatureExtractor

SR = 16000
HOP = 320                      # HuBERT stride in samples (20 ms)
N_ACOUSTIC, N_PITCH = 768, 3
MAX_SECONDS = 30               # refuse very long recordings (memory/latency)
MIN_SECONDS = 0.3


# ------------------------------------------------------------------ text -> pinyin units (notebook section 3)
CJK_ONLY = re.compile(r"^[一-鿿]+$")
# whitespace + common Chinese/ASCII punctuation: people will type these, so we strip them instead of failing
PUNCT = re.compile(r"[\s,.!?;:'\"()\[\]{}<>\-_/\\~`@#$%^&*+=|"
                   r"，。！？、；：“”‘’（）《》—…·]")


def prepare_text(text):
    """Strip spaces/punctuation. Returns the cleaned string (may still contain non-Chinese characters)."""
    return PUNCT.sub("", text or "")


def text_to_syllables(text):
    """Chinese sentence -> list of (char, initial, toned_final), or None if it can't be converted cleanly.
    Same options as training: strict initials, neutral tone = 5, tone sandhi on, ü written with 'ü'."""
    text = prepare_text(text)
    if not CJK_ONLY.match(text):
        return None
    ini = lazy_pinyin(text, style=Style.INITIALS, strict=True)
    fin = lazy_pinyin(text, style=Style.FINALS_TONE3, strict=True, neutral_tone_with_five=True, tone_sandhi=True)
    if len(ini) != len(text) or len(fin) != len(text):
        return None
    out = []
    for ch, i, f in zip(text, ini, fin):
        if f == "":
            return None
        out.append((ch, i, f.replace("v", "ü")))
    return out


def tone_of(u):
    return u[-1] if u and u[-1].isdigit() else None


def strip_tone(u):
    return u[:-1] if tone_of(u) else u


def units_to_syllables(units):
    """['n','i2','h','ao3'] -> ['ni2','hao3'] (an initial is glued to the final that follows it)."""
    out, i = [], 0
    while i < len(units):
        if not tone_of(units[i]) and i + 1 < len(units) and tone_of(units[i + 1]):
            out.append(units[i] + units[i + 1]); i += 2
        else:
            out.append(units[i]); i += 1
    return out


# ------------------------------------------------------------------ audio / features (notebook section 4)
def to_16k_mono(wav, sr):
    """Any sample rate / channel layout -> 16 kHz mono float32 (browser recordings are 44.1 or 48 kHz)."""
    if wav.ndim > 1:
        wav = wav.mean(1)
    if sr != SR:
        g = math.gcd(int(sr), SR)
        wav = resample_poly(wav, SR // g, int(sr) // g)
    return wav.astype(np.float32)


def n_hubert_frames(n_samples):
    return (n_samples - 400) // HOP + 1


def f0_features(wav, n_frames, sr=SR, f0_floor=60.0, f0_ceil=500.0):
    """[n_frames, 3] = (z-scored logF0, voiced flag, delta). Identical to the notebook."""
    x = wav.astype(np.float64)
    f0, t = pw.dio(x, sr, f0_floor=f0_floor, f0_ceil=f0_ceil, frame_period=20.0)
    f0 = pw.stonemask(x, f0, t, sr)
    f0 = f0[:n_frames] if len(f0) >= n_frames else np.pad(f0, (0, n_frames - len(f0)))
    voiced = f0 > 0
    z = np.zeros(n_frames, dtype=np.float32)
    if voiced.sum() >= 5:
        lf0 = np.log(f0[voiced])
        mu, sd = lf0.mean(), lf0.std() + 1e-6
        z[voiced] = np.clip((lf0 - mu) / sd, -4, 4)
    d = np.zeros(n_frames, dtype=np.float32)
    ok = voiced[1:-1] & voiced[:-2] & voiced[2:]
    d[1:-1][ok] = ((z[2:] - z[:-2]) / 2)[ok]
    return np.stack([z, voiced.astype(np.float32), d], axis=1)


def f0_hz(wav, sr=SR, f0_floor=60.0, f0_ceil=500.0):
    """Raw F0 in Hz every 20 ms (frame i is at i * 0.02 s; 0 = unvoiced), for display only.
    Same tracker and settings as f0_features, but not normalised and not cut to the HuBERT frame count.
    The page converts it to semitones relative to the speaker's median, which (unlike the z-score the model
    sees) keeps the pitch *range*, so a flat-sounding learner still looks flat next to the reference."""
    x = wav.astype(np.float64)
    f0, t = pw.dio(x, sr, f0_floor=f0_floor, f0_ceil=f0_ceil, frame_period=20.0)
    return pw.stonemask(x, f0, t, sr)


def f0_hz_list(f0):
    return [round(float(v), 1) if v > 0 else None for v in f0]


# ------------------------------------------------------------------ the trained head (notebook section 5)
class ConvBLSTMHead(nn.Module):
    def __init__(self, V, n_pitch=0, conv=384, lstm=256, layers=2, dropout=0.2):
        super().__init__()
        self.n_pitch = n_pitch
        self.ln = nn.LayerNorm(N_ACOUSTIC)
        self.drop = nn.Dropout(dropout)
        self.conv = nn.Conv1d(N_ACOUSTIC + n_pitch, conv, kernel_size=5, stride=2, padding=2)
        self.lstm = nn.LSTM(conv, lstm, num_layers=layers, bidirectional=True, batch_first=True,
                            dropout=dropout if layers > 1 else 0.0)
        self.out = nn.Linear(2 * lstm, V)

    def forward(self, x, lens):
        a = self.ln(x[..., :N_ACOUSTIC])
        if self.n_pitch:
            a = torch.cat([a, x[..., N_ACOUSTIC:]], -1)
        h = F.gelu(self.conv(self.drop(a).transpose(1, 2))).transpose(1, 2)
        out_lens = (lens + 1) // 2
        packed = pack_padded_sequence(h, out_lens.cpu(), batch_first=True, enforce_sorted=False)
        y, _ = self.lstm(packed)
        y, _ = pad_packed_sequence(y, batch_first=True, total_length=h.size(1))
        return self.out(self.drop(y)).log_softmax(-1), out_lens


def greedy_decode(log_probs, lens):
    """CTC greedy decoding: best class per frame, merge repeats, drop blanks (id 0)."""
    best = log_probs.argmax(-1).cpu().numpy()
    out = []
    for b, L in enumerate(lens.cpu().numpy()):
        seq, prev = [], -1
        for t in range(int(L)):
            k = best[b, t]
            if k != prev and k != 0:
                seq.append(int(k))
            prev = k
        out.append(seq)
    return out


def align(ref, hyp):
    """Levenshtein alignment -> (distance, ops); ops = (op, ref_item, hyp_item), op in ok/sub/del/ins."""
    n, m = len(ref), len(hyp)
    D = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n + 1):
        D[i][0] = i
    for j in range(m + 1):
        D[0][j] = j
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            D[i][j] = min(D[i-1][j-1] + (ref[i-1] != hyp[j-1]), D[i-1][j] + 1, D[i][j-1] + 1)
    ops, i, j = [], n, m
    while i > 0 or j > 0:
        if i > 0 and j > 0 and D[i][j] == D[i-1][j-1] + (ref[i-1] != hyp[j-1]):
            ops.append(("ok" if ref[i-1] == hyp[j-1] else "sub", ref[i-1], hyp[j-1])); i -= 1; j -= 1
        elif i > 0 and D[i][j] == D[i-1][j] + 1:
            ops.append(("del", ref[i-1], None)); i -= 1
        else:
            ops.append(("ins", None, hyp[j-1])); j -= 1
    return D[n][m], ops[::-1]


# ------------------------------------------------------------------ syllable timing (CTC forced alignment)
HEAD_SEC = 2 * HOP / SR          # the head's conv has stride 2 -> one output frame every 40 ms
HEAD_OFFSET = 0.0125             # HuBERT frame k is centred at 0.02k + 0.0125 s (400-sample window, 320 hop)


def ctc_forced_align(lp, targets, blank=0):
    """Viterbi over CTC log-probs [T, V], restricted to paths that spell exactly `targets` (ids, no blanks).
    The path walks the extended sequence  _ t1 _ t2 _ ... tL _  : at each frame it may stay, step +1, or skip a
    blank (+2) when the two non-blank labels differ (a blank is REQUIRED between identical labels, e.g. a1 _ a1).
    Returns [(first_frame, last_frame)] per target, or None if T is too short to fit them all."""
    T, L = lp.shape[0], len(targets)
    ext = np.full(2 * L + 1, blank, dtype=np.int64)
    ext[1::2] = targets
    S = len(ext)
    NEG = -1e30
    can_skip = np.zeros(S, dtype=bool)
    can_skip[2:] = (ext[2:] != blank) & (ext[2:] != ext[:-2])
    emit = lp[:, ext]                                   # [T, S]
    dp = np.full(S, NEG)
    dp[0] = emit[0, 0]
    if S > 1:
        dp[1] = emit[0, 1]
    back = np.zeros((T, S), dtype=np.int8)              # 0 = stay, 1 = from s-1, 2 = from s-2
    for t in range(1, T):
        one = np.concatenate(([NEG], dp[:-1]))
        two = np.where(can_skip, np.concatenate(([NEG, NEG], dp[:-2])), NEG)
        cand = np.stack([dp, one, two])
        back[t] = cand.argmax(0)
        dp = cand.max(0) + emit[t]
    ends = [S - 1, S - 2] if S > 1 else [S - 1]
    s = max(ends, key=lambda k: dp[k])
    if dp[s] < NEG / 2:
        return None
    states = np.empty(T, dtype=np.int64)
    for t in range(T - 1, -1, -1):
        states[t] = s
        s -= back[t, s]
    spans = []
    for k in range(L):
        frames = np.nonzero(states == 2 * k + 1)[0]
        spans.append((int(frames[0]), int(frames[-1])))
    return spans


def _cut_before(t_prev, t_next, voiced, fps=0.02):
    """Boundary between two syllables whose spikes are at t_prev (last unit of the earlier one) and t_next (first unit
    of the later one). A vowel's spike comes EARLY in the vowel (a long tone-3 vowel continues well past it), so
    "halfway between spikes" cuts vowels short. Instead, if the pitch track has an unvoiced stretch in between
    (a consonant closure such as m/b/t, or a pause), cut where that stretch STARTS; otherwise cut just before the
    next syllable's first spike."""
    fallback = max(t_prev + 0.04, t_next - 0.04)
    if voiced is None:
        return fallback
    lo, hi = int(np.ceil((t_prev + 0.04) / fps)), int(np.floor((t_next + 0.02) / fps))
    unv = [i for i in range(max(lo, 0), min(hi, len(voiced) - 1) + 1) if not voiced[i]]
    if not unv:
        return fallback
    end = unv[-1]
    start = end
    while start - 1 >= max(lo, 0) and not voiced[start - 1]:
        start -= 1
    if start == max(lo, 0) and start > 0 and not voiced[start - 1]:
        # unvoiced since before the window (e.g. a creaky tone-3 vowel the pitch tracker lost, followed by an
        # unvoiced consonant): there is no voiced->unvoiced change to snap to, so don't guess from voicing
        return fallback
    # a long unvoiced run is a pause (+ consonant): give the pause to the earlier syllable, keep <=120 ms for the onset
    return max(start * fps, (end + 1) * fps - 0.12)


def syllable_segments(lp, syllables, vocab, duration, voiced=None):
    """Where each expected syllable is in the audio, from the head's log-probs [T', V] at 25 Hz.
    CTC is "spiky": a unit usually occupies 1-2 frames with blanks around it, so the alignment gives each unit a
    POSITION, not edges. The edges come from _cut_before (snapping to unvoiced stretches when `voiced`, a 20 ms
    voicing track from the pitch tracker, is given); the last syllable ends where its voicing ends. Approximate.
    `evidence` = how strongly the model saw this syllable's sounds at those frames, tone ignored (so a wrong tone still
    counts as present). Low evidence or a very short segment usually means the syllable was skipped or garbled, and
    the alignment just squeezed it in somewhere: those are marked reliable=False."""
    idx = {u: i for i, u in enumerate(vocab)}
    units, owner = [], []
    for k, (ch, ini, fin) in enumerate(syllables):
        for u in ([ini] if ini else []) + [fin]:
            if u not in idx:
                return None
            units.append(idx[u]); owner.append(k)
    spans = ctc_forced_align(lp, units)
    if spans is None:
        return None
    probs = np.exp(lp)
    same_sound = {}                                     # unit id -> ids of the same sound in any tone
    for u in set(units):
        base = strip_tone(vocab[u])
        same_sound[u] = [i for i, v in enumerate(vocab) if i and strip_tone(v) == base]
    n = len(syllables)
    first = [min(spans[j][0] for j in range(len(units)) if owner[j] == k) for k in range(n)]
    last = [max(spans[j][1] for j in range(len(units)) if owner[j] == k) for k in range(n)]
    ev = [1.0] * n
    for j, u in enumerate(units):
        a, b = spans[j]
        e = float(probs[a:b + 1][:, same_sound[u]].sum(1).max())
        ev[owner[j]] = min(ev[owner[j]], e)
    centre = lambda f: f * HEAD_SEC + HEAD_OFFSET
    cuts = [max(0.0, centre(first[0]) - 0.10)]
    cuts += [_cut_before(centre(last[k]), centre(first[k + 1]), voiced) for k in range(n - 1)]
    end = centre(last[-1]) + 0.12
    if voiced is not None:                              # follow the last vowel's voicing (up to 350 ms past its spike)
        i = int(round(centre(last[-1]) / 0.02))
        if 0 <= i < len(voiced) and voiced[i]:
            j = i
            while j + 1 < len(voiced) and voiced[j + 1] and (j + 1) * 0.02 < centre(last[-1]) + 0.35:
                j += 1
            end = (j + 1) * 0.02
    cuts += [min(duration, max(end, cuts[-1] + 0.04))]
    out = []
    for k, (ch, ini, fin) in enumerate(syllables):
        start, end = cuts[k], cuts[k + 1]
        out.append(dict(char=ch, pinyin=ini + fin, start=round(start, 3), end=round(end, 3),
                        evidence=round(ev[k], 3), reliable=bool(ev[k] >= 0.1 and end - start >= 0.08)))
    return out


# ------------------------------------------------------------------ the Coach
class Coach:
    """Loads head.pt + the frozen HuBERT once; analyze() turns (16 kHz audio, expected sentence) into feedback."""

    def __init__(self, ckpt_path, device=None):
        self.device = device or ("cuda" if torch.cuda.is_available() else "cpu")
        ck = torch.load(ckpt_path, map_location="cpu", weights_only=True)
        self.vocab, self.layer, self.use_pitch = ck["vocab"], ck["layer"], ck["use_pitch"]
        self.hubert_name = ck["hubert"]
        self.head = ConvBLSTMHead(len(self.vocab), n_pitch=N_PITCH if self.use_pitch else 0, **ck["head_cfg"])
        self.head.load_state_dict(ck["state_dict"])
        self.head.eval().to(self.device)
        # frozen encoder (downloaded from the Hugging Face hub on first run, ~380 MB, then cached)
        self.fe = Wav2Vec2FeatureExtractor.from_pretrained(self.hubert_name)
        self.hubert = HubertModel.from_pretrained(self.hubert_name).eval().to(self.device)
        self.half = self.device == "cuda"                   # training features were computed in fp16 on GPU
        if self.half:
            self.hubert = self.hubert.half()
        for p in self.hubert.parameters():
            p.requires_grad_(False)
        self._lock = threading.Lock()                       # one request at a time (single-user test app)

    # -- audio -> heard units ---------------------------------------------------------------
    @torch.no_grad()
    def hear(self, wav):
        """16 kHz mono float32 -> (heard unit strings, f0 feature array [T, 3])."""
        x = self.fe(wav, sampling_rate=SR, return_tensors="pt").input_values.to(self.device)
        if self.half:
            x = x.half()
        hs = self.hubert(x, output_hidden_states=True).hidden_states[self.layer][0]
        feats = hs.float().cpu().numpy().astype(np.float16).astype(np.float32)   # same fp16 rounding as the cache
        T = feats.shape[0]
        f0 = f0_features(wav, T).astype(np.float16).astype(np.float32)
        inp = np.concatenate([feats, f0], axis=1) if self.use_pitch else feats
        inp = torch.from_numpy(inp)[None].to(self.device)
        lp, ol = self.head(inp, torch.tensor([T], device=self.device))
        heard = [self.vocab[k] for k in greedy_decode(lp, ol)[0]]
        return heard, f0, lp[0, : int(ol[0])].float().cpu().numpy()

    # -- expected vs heard -------------------------------------------------------------------
    @staticmethod
    def compare(syllables, heard):
        """Align expected units against heard units; group the verdicts per expected character.
        Returns (chars, extras). chars[i] = dict(char, expected, status, details, heard)."""
        exp = []                                    # (unit, syllable index)
        for k, (ch, i, f) in enumerate(syllables):
            if i:
                exp.append((i, k))
            exp.append((f, k))
        _, ops = align([u for u, _ in exp], heard)
        rank = {"ok": 0, "tone": 1, "sound": 2, "missing": 3}
        chars = [dict(char=ch, expected=i + f, status="ok", details=[], heard=[]) for ch, i, f in syllables]
        extras, ri = [], 0
        for op, r, h in ops:
            if op == "ins":
                extras.append(h); continue
            c = chars[exp[ri][1]]; ri += 1
            if op == "ok":
                c["heard"].append(h); continue
            if op == "sub":
                if strip_tone(r) == strip_tone(h):
                    kind, msg = "tone", f"tone {tone_of(r)} expected, heard tone {tone_of(h)}"
                else:
                    kind, msg = "sound", f"expected {r}, heard {h}"
                c["heard"].append(h)
            else:
                kind, msg = "missing", f"{r} not heard"
            c["details"].append(msg)
            if rank[kind] > rank[c["status"]]:
                c["status"] = kind
        return chars, extras

    def analyze(self, wav, text=None):
        """Main entry point. wav: 16 kHz mono float32. text: expected sentence or None."""
        with self._lock:
            heard, f0, lp = self.hear(wav)
        res = dict(heard_units=heard, heard_syllables=units_to_syllables(heard),
                   f0=[round(float(z), 3) if v > 0 else None for z, v in zip(f0[:, 0], f0[:, 1])],
                   voiced_fraction=float(f0[:, 1].mean()) if len(f0) else 0.0,
                   f0_hz=f0_hz_list(hz := f0_hz(wav)), frame_sec=HOP / SR)
        if text:
            syl = text_to_syllables(text)
            if syl is None:
                raise ValueError("The sentence must contain only Chinese characters (punctuation and spaces are fine).")
            chars, extras = self.compare(syl, heard)
            res.update(chars=chars, extras=extras,
                       segments=syllable_segments(lp, syl, self.vocab, len(wav) / SR, voiced=hz > 0),
                       counts={k: sum(c["status"] == k for c in chars) for k in ("ok", "tone", "sound", "missing")})
        return res
