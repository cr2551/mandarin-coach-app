"""Offline Mandarin text-to-speech for the reference audio (sherpa-onnx + Matcha-TTS, Baker voice).

The browser's own speech voices can't be used for the pitch comparison: the Web Speech API plays straight to the
speakers and never hands the page the samples. So the server synthesises the reference as a WAV instead.

Model files: run `python fetch_tts_model.py` once (~130 MB into ./models/tts). The model was trained on the Baker
corpus, whose licence is non-commercial: fine for a course project, not for a product.
"""
import os
import threading
from pathlib import Path

import numpy as np

TTS_DIR = Path(os.environ.get("TTS_DIR", Path(__file__).parent / "models" / "tts"))
MODEL_DIR = TTS_DIR / "matcha-icefall-zh-baker"
VOCODER = TTS_DIR / "vocos-22khz-univ.onnx"
MAX_CHARS = 60
# Silence added around every clip. The model's output starts and ends exactly on the speech, and browsers often lose
# the last few ms of a clip (and an audio device waking up can eat the first ones): with no margin, that is the
# syllable itself, so short clips sounded cut off.
LEAD_SEC, TAIL_SEC, FADE_SEC = 0.08, 0.25, 0.01
# A lone character spoken at the model's running-speech pace is ~0.2 s, much shorter than a syllable said on its
# own (citation form, with phrase-final lengthening), so its tone contour was rushed: synthesise those slower.
CITATION_SPEED = 0.75


def pad(samples, sr, lead=LEAD_SEC, tail=TAIL_SEC, fade=FADE_SEC):
    """Return samples with `lead`/`tail` seconds of silence around them, after a short fade-out of the last `fade`
    seconds (the model's last sample is near zero but not exactly, and a step to silence would click)."""
    x = np.asarray(samples, dtype=np.float32).copy()
    n = min(len(x), int(round(fade * sr)))
    if n > 1:
        x[-n:] *= np.cos(np.linspace(0.0, np.pi / 2, n, dtype=np.float32))   # 1 -> 0
    z = lambda s: np.zeros(int(round(s * sr)), dtype=np.float32)
    return np.concatenate([z(lead), x, z(tail)])


class Speaker:
    """Loads the TTS model once; synth(text, speed) -> (float32 mono samples, sample_rate)."""

    def __init__(self, num_threads=2):
        import sherpa_onnx as so                     # imported here so the app still starts without it
        d = MODEL_DIR
        cfg = so.OfflineTtsConfig(
            model=so.OfflineTtsModelConfig(
                matcha=so.OfflineTtsMatchaModelConfig(
                    acoustic_model=str(d / "model-steps-3.onnx"), vocoder=str(VOCODER),
                    lexicon=str(d / "lexicon.txt"), tokens=str(d / "tokens.txt"), dict_dir=str(d / "dict")),
                num_threads=num_threads),
            # text normalisation rules shipped with the model (numbers, dates, phone numbers -> words)
            rule_fsts=",".join(str(d / f) for f in ("phone.fst", "date.fst", "number.fst")))
        self.tts = so.OfflineTts(cfg)
        self.sample_rate = self.tts.sample_rate
        self._lock = threading.Lock()

    def synth(self, text, speed=1.0):
        speed = float(np.clip(speed, 0.4, 1.5))      # larger = faster
        if len(text) == 1:
            speed *= CITATION_SPEED
        with self._lock:
            audio = self.tts.generate(text, sid=0, speed=speed)
        return pad(audio.samples, audio.sample_rate), audio.sample_rate


def available():
    return (MODEL_DIR / "tokens.txt").exists() and VOCODER.exists()
