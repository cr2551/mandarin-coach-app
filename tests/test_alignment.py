"""Tests for the CTC forced aligner used to find syllable timings (coach.ctc_forced_align / syllable_segments).

Run:  python -m pytest tests -q
"""
import itertools
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import coach as C  # noqa: E402


def collapse(path, blank=0):
    out, prev = [], None
    for k in path:
        if k != prev and k != blank:
            out.append(k)
        prev = k
    return out


def brute_force_best(lp, targets):
    """Best-scoring frame labelling (over ALL label sequences) that CTC-collapses to `targets`."""
    T, V = lp.shape
    best, best_path = -np.inf, None
    for path in itertools.product(range(V), repeat=T):
        if collapse(path) == list(targets):
            s = sum(lp[t, k] for t, k in enumerate(path))
            if s > best:
                best, best_path = s, path
    return best_path


def spans_of(path, targets, blank=0):
    """Frames covered by each target in a labelling (targets occur in order; a run = one target)."""
    spans, k, t = [], 0, 0
    while t < len(path):
        if path[t] != blank and k < len(targets) and path[t] == targets[k]:
            a = t
            while t + 1 < len(path) and path[t + 1] == path[a]:
                t += 1
            spans.append((a, t)); k += 1
        t += 1
    return spans


def log_softmax(x):
    x = x - x.max(-1, keepdims=True)
    return x - np.log(np.exp(x).sum(-1, keepdims=True))


@pytest.mark.parametrize("seed", range(25))
def test_matches_brute_force(seed):
    rng = np.random.default_rng(seed)
    T, V = 6, 4
    lp = log_softmax(rng.normal(size=(T, V)) * 2)
    targets = [int(x) for x in rng.integers(1, V, size=rng.integers(1, 4))]
    got = C.ctc_forced_align(lp, targets)
    path = brute_force_best(lp, targets)
    if path is None:
        assert got is None
    else:
        assert got == spans_of(path, targets)


def test_repeated_label_needs_a_blank():
    # targets a a (zero-initial repeat like 啊啊): 2 frames are not enough (a a collapses to one a), 3 are (a _ a)
    lp = np.log(np.full((2, 3), 1 / 3))
    assert C.ctc_forced_align(lp, [1, 1]) is None
    lp = np.log(np.full((3, 3), 1 / 3))
    assert C.ctc_forced_align(lp, [1, 1]) == [(0, 0), (2, 2)]


def test_known_spikes():
    # blank everywhere except spikes of unit 1 at frame 3 and unit 2 at frame 7
    T, V = 10, 3
    p = np.full((T, V), 0.01); p[:, 0] = 0.98
    p[3] = [0.02, 0.97, 0.01]; p[7] = [0.02, 0.01, 0.97]
    assert C.ctc_forced_align(np.log(p), [1, 2]) == [(3, 3), (7, 7)]


def test_segments_wrong_tone_is_present_missing_syllable_is_not():
    vocab = ["<blank>", "m", "a1", "a2", "a3", "h", "ao3"]
    syl = [("妈", "m", "a1"), ("麻", "m", "a2"), ("好", "h", "ao3")]
    T = 30
    p = np.full((T, len(vocab)), 1e-4); p[:, 0] = 1.0
    # 妈 said correctly, 麻 said with tone 3, 好 never said
    for f, u in [(3, 1), (5, 2), (12, 1), (14, 4)]:
        p[f] = 1e-4; p[f, u] = 1.0
    p /= p.sum(1, keepdims=True)
    seg = C.syllable_segments(np.log(p), syl, vocab, duration=T * C.HEAD_SEC)
    assert [s["char"] for s in seg] == ["妈", "麻", "好"]
    assert all(s["end"] > s["start"] for s in seg)
    assert all(seg[k]["end"] == seg[k + 1]["start"] for k in range(2))
    assert seg[0]["reliable"]
    assert seg[1]["reliable"]            # wrong tone: the sound is there, so the syllable is still located
    assert not seg[2]["reliable"]        # never said: squeezed in without evidence


def test_cut_snaps_to_unvoiced_gap():
    voiced = np.ones(60, dtype=bool)
    voiced[38] = False                                  # 0.76 s: closure of the next syllable's "m"
    # spikes at 0.61 (end of a long vowel) and 0.77 (next "m"): halfway would be 0.69, inside the vowel
    assert C._cut_before(0.61, 0.77, voiced) == pytest.approx(0.76)
    # no gap (e.g. 听音, voiced throughout): cut just before the next spike, not halfway
    assert C._cut_before(0.61, 0.77, np.ones(60, dtype=bool)) == pytest.approx(0.73)
    # long pause 0.70-1.00 before the next spike at 1.02: pause goes to the earlier syllable, onset keeps <= 120 ms
    v = np.ones(80, dtype=bool); v[35:50] = False
    assert C._cut_before(0.61, 1.02, v) == pytest.approx(0.88)
    # creaky tone-3 vowel lost by the pitch tracker: unvoiced from 0.26 (x) through 0.47 (h), spikes i3@0.33 h@0.45.
    # No voiced->unvoiced change inside the window, so fall back to just before the next spike
    v = np.ones(70, dtype=bool); v[13:24] = False
    assert C._cut_before(0.33, 0.45, v) == pytest.approx(0.41)


def test_too_short_audio_returns_none():
    vocab = ["<blank>", "m", "a1"]
    lp = np.log(np.full((1, 3), 1 / 3))
    assert C.syllable_segments(lp, [("妈", "m", "a1")], vocab, 0.04) is None
