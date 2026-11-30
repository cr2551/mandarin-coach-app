"""FastAPI server for the Mandarin pronunciation coach test app.

Run:   python server.py            (then open http://localhost:8000)
Env:   HEAD_PATH=/path/to/head.pt  (default: ./head.pt next to this file)
       PORT=8000, HOST=127.0.0.1   (keep HOST local: there is no authentication. The Docker image sets
                                    HOST=0.0.0.0 inside the container and publishes the port on 127.0.0.1 only)
"""
import io
import os
import time
from contextlib import asynccontextmanager
from pathlib import Path

import numpy as np
import soundfile as sf
import uvicorn
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

import coach as C
import speaker as S

HERE = Path(__file__).parent
HEAD_PATH = Path(os.environ.get("HEAD_PATH", HERE / "head.pt"))
state = {}


@asynccontextmanager
async def lifespan(app):
    if not HEAD_PATH.exists():
        raise SystemExit(f"\nCannot find the trained head at {HEAD_PATH}.\n"
                         "Copy head.pt from your Google Drive folder (csc4343_mandarin_mdd) next to server.py, "
                         "or set the HEAD_PATH environment variable.\n")
    t0 = time.time()
    print(f"Loading {HEAD_PATH} and the Chinese HuBERT (the first run downloads ~380 MB)...", flush=True)
    state["coach"] = C.Coach(HEAD_PATH)
    k = state["coach"]
    print(f"Ready in {time.time()-t0:.0f}s | device={k.device} | HuBERT layer {k.layer} | pitch channel: {k.use_pitch}", flush=True)
    state["speaker"] = None
    if S.available():
        try:
            state["speaker"] = S.Speaker()
            print("Reference TTS loaded (sherpa-onnx Matcha, Baker voice).", flush=True)
        except Exception as e:                       # TTS is optional: the coach still works without it
            print(f"Reference TTS not available: {e}", flush=True)
    else:
        print("Reference TTS model not found; run `python fetch_tts_model.py` to enable /api/tts.", flush=True)
    yield


app = FastAPI(title="Mandarin pronunciation coach (test)", lifespan=lifespan)


@app.middleware("http")
async def revalidate_static(request: Request, call_next):
    """Make browsers re-check the page's JS/CSS on every load (cheap: unchanged files get a 304 via ETag), so an
    edited app.js is never shadowed by a stale cached copy."""
    response = await call_next(request)
    if not request.url.path.startswith("/api/"):
        response.headers.setdefault("Cache-Control", "no-cache")
    return response


@app.get("/api/health")
def health():
    k = state["coach"]
    return dict(ok=True, device=k.device, layer=k.layer, use_pitch=k.use_pitch, vocab_size=len(k.vocab),
                tts=state.get("speaker") is not None)


@app.get("/api/expected")
def expected(text: str = ""):
    """Preview of the pronunciation the app will expect (pinyin with tone digits, incl. tone sandhi)."""
    clean = C.prepare_text(text)
    if not clean:
        return dict(syllables=[])
    syl = C.text_to_syllables(clean)
    if syl is None:
        raise HTTPException(400, "Use Chinese characters only (punctuation and spaces are fine).")
    return dict(syllables=[dict(char=ch, pinyin=i + f) for ch, i, f in syl])


def _analyze(body: bytes, text: str):
    try:
        wav, sr = sf.read(io.BytesIO(body), dtype="float32")
    except Exception as e:
        raise HTTPException(400, f"Could not read the audio as WAV: {e}")
    wav = C.to_16k_mono(wav, sr)
    dur = len(wav) / C.SR
    if dur < C.MIN_SECONDS:
        raise HTTPException(400, f"Recording too short ({dur:.2f}s). Hold the recording for at least a second.")
    if dur > C.MAX_SECONDS:
        raise HTTPException(400, f"Recording too long ({dur:.0f}s); the limit is {C.MAX_SECONDS}s.")
    peak = float(np.abs(wav).max())
    t0 = time.time()
    try:
        res = state["coach"].analyze(wav, text.strip() or None)
    except ValueError as e:
        raise HTTPException(400, str(e))
    res.update(duration=round(dur, 2), peak=round(peak, 4), seconds_to_process=round(time.time() - t0, 2))
    return res


@app.post("/api/analyze")
async def analyze(request: Request, text: str = ""):
    """Body = a WAV file (the page sends 16-bit mono PCM at the browser's native sample rate)."""
    body = await request.body()
    if not body:
        raise HTTPException(400, "Empty request body.")
    return await run_in_threadpool(_analyze, body, text)


def _tts(text: str, speed: float):
    clean = C.prepare_text(text)
    if not clean:
        raise HTTPException(400, "Nothing to say.")
    if not C.CJK_ONLY.match(clean):
        raise HTTPException(400, "Use Chinese characters only (punctuation and spaces are fine).")
    if len(clean) > S.MAX_CHARS:
        raise HTTPException(400, f"Sentence too long for the reference voice (max {S.MAX_CHARS} characters).")
    wav, sr = state["speaker"].synth(clean, speed)
    buf = io.BytesIO()
    sf.write(buf, wav, sr, format="WAV", subtype="PCM_16")
    return buf.getvalue()


@app.get("/api/tts")
async def tts(text: str = "", speed: float = 1.0):
    """Reference pronunciation as a 16-bit WAV (offline Matcha-TTS). speed: 0.4-1.5, larger = faster."""
    if state.get("speaker") is None:
        raise HTTPException(503, "Reference voice not installed (run `python fetch_tts_model.py`).")
    data = await run_in_threadpool(_tts, text, speed)
    return Response(data, media_type="audio/wav", headers={"Cache-Control": "max-age=3600"})


def _pitch(body: bytes):
    try:
        wav, sr = sf.read(io.BytesIO(body), dtype="float32")
    except Exception as e:
        raise HTTPException(400, f"Could not read the audio as WAV: {e}")
    wav = C.to_16k_mono(wav, sr)
    dur = len(wav) / C.SR
    if dur < 0.1 or dur > C.MAX_SECONDS:
        raise HTTPException(400, f"Audio length {dur:.2f}s is outside 0.1-{C.MAX_SECONDS}s.")
    return dict(f0_hz=C.f0_hz_list(C.f0_hz(wav)), frame_sec=C.HOP / C.SR, duration=round(dur, 3))


@app.post("/api/pitch")
async def pitch(request: Request):
    """Body = a WAV file. Returns raw F0 in Hz every 20 ms (null = unvoiced); no speech model involved."""
    body = await request.body()
    if not body:
        raise HTTPException(400, "Empty request body.")
    return await run_in_threadpool(_pitch, body)


# the page itself (must be mounted last so it doesn't shadow /api/*)
app.mount("/", StaticFiles(directory=HERE / "static", html=True), name="static")

if __name__ == "__main__":
    if not HEAD_PATH.exists():           # fail early with a plain message instead of a stack trace
        raise SystemExit(f"Cannot find the trained head at {HEAD_PATH}.\n"
                         "Copy head.pt from your Google Drive folder (csc4343_mandarin_mdd) next to server.py, "
                         "or set the HEAD_PATH environment variable.")
    uvicorn.run(app, host=os.environ.get("HOST", "127.0.0.1"), port=int(os.environ.get("PORT", "8000")))
