"""Tests for the reference-voice post-processing (speaker.pad) and single-character slow-down (Speaker.synth).

Run:  python -m pytest tests -q
"""
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import speaker as S  # noqa: E402

SR = 22050


def test_pad_adds_silence_and_keeps_speech():
    x = np.full(SR // 4, 0.5, dtype=np.float32)              # 0.25 s of "speech"
    y = S.pad(x, SR)
    lead, tail = round(S.LEAD_SEC * SR), round(S.TAIL_SEC * SR)
    assert len(y) == lead + len(x) + tail
    assert not y[:lead].any() and not y[-tail:].any()          # exact silence at both ends
    body = y[lead:lead + len(x)]
    fade = round(S.FADE_SEC * SR)
    np.testing.assert_array_equal(body[:-fade], x[:-fade])     # speech untouched except the fade-out
    assert body[-1] == pytest.approx(0.0, abs=1e-6)            # fade ends at zero: no click into the silence
    assert np.all(np.diff(body[-fade:]) <= 1e-7)               # and decreases monotonically


def test_pad_handles_tiny_and_empty_input():
    assert len(S.pad(np.zeros(0, np.float32), SR)) == round(S.LEAD_SEC * SR) + round(S.TAIL_SEC * SR)
    assert np.isfinite(S.pad(np.ones(1, np.float32), SR)).all()


class FakeTts:
    sample_rate = SR

    def __init__(self):
        self.calls = []

    def generate(self, text, sid=0, speed=1.0):
        self.calls.append((text, speed))
        return SimpleNamespace(samples=[0.1] * 100, sample_rate=SR)


@pytest.mark.parametrize("text,speed,expected", [
    ("马", 1.0, S.CITATION_SPEED),          # lone character: slowed to citation length
    ("马", 0.8, 0.8 * S.CITATION_SPEED),    # on top of the requested speed
    ("你好", 1.0, 1.0),                     # sentences keep running-speech pace
    ("你好", 9.0, 1.5),                     # clipped to the allowed range
])
def test_synth_speed(text, speed, expected):
    sp = S.Speaker.__new__(S.Speaker)                          # skip __init__: no model files needed
    sp.tts, sp._lock = FakeTts(), __import__("threading").Lock()
    wav, sr = sp.synth(text, speed)
    assert sr == SR
    assert sp.tts.calls[0][1] == pytest.approx(expected)
    assert len(wav) == 100 + round(S.LEAD_SEC * SR) + round(S.TAIL_SEC * SR)
