# Mandarin pronunciation coach: local test app

A tiny web app around the model you trained in the notebook. Click the mic button, read a sentence, click again,
and the page shows, per character, whether the model heard the expected sound and tone.

## Run it with Docker (recommended)

Needs Docker (Docker Desktop on Windows/macOS) and internet access during the build. The trained head `head.pt` is not
in the repository: if it isn't in this folder, the build downloads it from Google Drive with `gdown`
(`fetch_head.py`). If it is there, that local copy is used.

```
docker compose up --build
```

Then open **http://localhost:8000**. Without Compose, the equivalent is:

```
docker build -t mandarin-coach .
docker run --rm -p 127.0.0.1:8000:8000 mandarin-coach
```

What the image contains (see `Dockerfile`):

- Python 3.12 slim, **CPU-only** PyTorch (no CUDA, so the image works on any machine), dependency versions pinned by
  `constraints.txt`. A multi-stage build keeps the C++ compiler `pyworld` needs out of the final image.
- `head.pt`, the Chinese HuBERT encoder named inside it, and the offline reference voice, all **baked in at build
  time**. The container then runs fully offline (`HF_HUB_OFFLINE=1`), and the first request doesn't wait for a
  ~500 MB download. The build itself needs internet access.
- A non-root user, a `HEALTHCHECK` on `/api/health`, and `HOST=0.0.0.0` *inside* the container only. The port is
  published on the host's `127.0.0.1`, because the app has no authentication and browsers only allow the microphone
  on `localhost` or https anyway.

To try another checkpoint without rebuilding, mount it: `-v "$PWD/head.pt:/app/head.pt:ro"` (or uncomment the
`volumes` lines in `docker-compose.yml`).

## Run it without Docker

1. Nothing to copy: if `head.pt` is missing next to `server.py` (or at `HEAD_PATH`), the server downloads it from
   Google Drive on first start. To fetch it ahead of time: `python fetch_head.py`.
2. Python 3.10+; in a fresh virtual environment:
   ```
   pip install -r requirements.txt
   python server.py
   ```
   The first start downloads the Chinese HuBERT (~380 MB) from Hugging Face and caches it.
   Optional but recommended: `python fetch_tts_model.py` (once, ~130 MB) installs the offline reference voice
   (Matcha-TTS trained on the Baker corpus, via sherpa-onnx; **non-commercial licence**). Without it, the Listen
   button falls back to the browser's own Chinese voice and the reference/comparison pitch plots are not shown.
3. Open **http://localhost:8000** (use `localhost`: browsers only allow microphone access on localhost or https),
   allow the microphone, click the button, read the sentence, click the button again.

It runs on CPU (a short sentence should take a second or two); it uses the GPU automatically if PyTorch can see one.

## How it works

- The page records raw microphone samples (AudioWorklet), encodes them as a 16-bit WAV in the browser, and POSTs it to
  `/api/analyze?text=<sentence>`. No ffmpeg or MediaRecorder formats involved.
- `coach.py` resamples to 16 kHz, runs the frozen HuBERT, takes layer `layer` from the checkpoint, adds the F0 features
  if the checkpoint was trained with pitch, runs the head, CTC-decodes to pinyin units, aligns them with the units
  expected from the sentence, and labels each character ok / wrong tone / wrong sound / not heard.
- Pitch players: the page plots F0 (from `/api/analyze`, and `/api/pitch` for the reference audio from `/api/tts`) in
  semitones relative to each speaker's median, with a cursor that follows playback; click/drag to seek. The comparison
  plot stretches each recording's voiced part to the same width (linear, no warping).
- `coach.py` is copied from the notebook. If you change labels, F0 settings or head sizes there, change them here too.

## Troubleshooting

- **"Could not start the microphone"**: use `http://localhost:8000` (not your LAN IP), and allow the permission.
- **`pip install pyworld` fails** (most likely on Windows or a very new Python): it needs a C++ compiler. Try an older
  Python (3.10/3.11) or install the build tools.
- **Everything is flagged**: look at the "What the model heard" line first. If it's empty or garbage, check the level meter
  and the "peak level" in the result; then try ticking the noise-suppression option (or leaving it off) and re-recording.
- Not for deployment: no authentication, one request at a time, binds to 127.0.0.1 only.
