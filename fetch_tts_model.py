"""Download the offline Mandarin TTS model used by /api/tts (run once; ~130 MB).

    python fetch_tts_model.py

Model: Matcha-TTS trained on the Baker (标贝) Mandarin corpus, single female voice, exported to ONNX by the
sherpa-onnx project (k2-fsa), plus the Vocos 22 kHz vocoder that turns its mel spectrogram into a waveform.
Files go to ./models/tts/ (git-ignored). Override with TTS_DIR.
"""
import os
import sys
import tarfile
import urllib.request
from pathlib import Path

BASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download"
MODEL_URL = f"{BASE}/tts-models/matcha-icefall-zh-baker.tar.bz2"
VOCODER_URL = f"{BASE}/vocoder-models/vocos-22khz-univ.onnx"

TTS_DIR = Path(os.environ.get("TTS_DIR", Path(__file__).parent / "models" / "tts"))
MODEL_DIR = TTS_DIR / "matcha-icefall-zh-baker"
VOCODER = TTS_DIR / "vocos-22khz-univ.onnx"


def download(url, dest):
    print(f"Downloading {url}", flush=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    with urllib.request.urlopen(url) as r, open(tmp, "wb") as f:
        total = int(r.headers.get("Content-Length", 0))
        done = 0
        while chunk := r.read(1 << 20):
            f.write(chunk)
            done += len(chunk)
            if total:
                print(f"\r  {done / 1e6:6.1f} / {total / 1e6:.1f} MB", end="", flush=True)
    print()
    tmp.replace(dest)


def main():
    TTS_DIR.mkdir(parents=True, exist_ok=True)
    if not (MODEL_DIR / "tokens.txt").exists():
        archive = TTS_DIR / "matcha-icefall-zh-baker.tar.bz2"
        download(MODEL_URL, archive)
        print("Extracting...", flush=True)
        with tarfile.open(archive) as t:
            t.extractall(TTS_DIR, filter="data")       # "data" filter refuses absolute paths / .. / links outside
        archive.unlink()
    if not VOCODER.exists():
        download(VOCODER_URL, VOCODER)
    if not (MODEL_DIR / "tokens.txt").exists():
        sys.exit(f"Unexpected archive layout; look inside {TTS_DIR}")
    print(f"TTS model ready in {TTS_DIR}")


if __name__ == "__main__":
    main()
