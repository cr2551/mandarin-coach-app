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
        return [self.vocab[k] for k in greedy_decode(lp, ol)[0]], f0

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
            heard, f0 = self.hear(wav)
        res = dict(heard_units=heard, heard_syllables=units_to_syllables(heard),
                   f0=[round(float(z), 3) if v > 0 else None for z, v in zip(f0[:, 0], f0[:, 1])],
                   voiced_fraction=float(f0[:, 1].mean()) if len(f0) else 0.0)
        if text:
            syl = text_to_syllables(text)
            if syl is None:
                raise ValueError("The sentence must contain only Chinese characters (punctuation and spaces are fine).")
            chars, extras = self.compare(syl, heard)
            res.update(chars=chars, extras=extras,
                       counts={k: sum(c["status"] == k for c in chars) for k in ("ok", "tone", "sound", "missing")})
        return res
