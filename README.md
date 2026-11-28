# Mandarin pronunciation coach: local test app

A tiny web app around the model you trained in the notebook. Click the mic button, read a sentence, click again,
and the page shows, per character, whether the model heard the expected sound and tone.

## Run it

1. Copy `head.pt` from your Google Drive folder `csc4343_mandarin_mdd` into this folder (next to `server.py`).
   (Or point `HEAD_PATH` at it.)
2. Python 3.10+; in a fresh virtual environment:
   ```
   pip install -r requirements.txt
   python server.py
   ```
   The first start downloads the Chinese HuBERT (~380 MB) from Hugging Face and caches it.
3. Open **http://localhost:8000** (use `localhost`: browsers only allow microphone access on localhost or https),
   allow the microphone, click the button, read the sentence, click the button again.

It runs on CPU (a short sentence should take a second or two); it uses the GPU automatically if PyTorch can see one.

## How it works

- The page records raw microphone samples (AudioWorklet), encodes them as a 16-bit WAV in the browser, and POSTs it to
  `/api/analyze?text=<sentence>`. No ffmpeg or MediaRecorder formats involved.
- `coach.py` resamples to 16 kHz, runs the frozen HuBERT, takes layer `layer` from the checkpoint, adds the F0 features
  if the checkpoint was trained with pitch, runs the head, CTC-decodes to pinyin units, aligns them with the units
  expected from the sentence, and labels each character ok / wrong tone / wrong sound / not heard.
- `coach.py` is copied from the notebook. If you change labels, F0 settings or head sizes there, change them here too.

## Troubleshooting

- **"Could not start the microphone"**: use `http://localhost:8000` (not your LAN IP), and allow the permission.
- **`pip install pyworld` fails** (most likely on Windows or a very new Python): it needs a C++ compiler. Try an older
  Python (3.10/3.11) or install the build tools.
- **Everything is flagged**: look at the "What the model heard" line first. If it's empty or garbage, check the level meter
  and the "peak level" in the result; then try ticking the noise-suppression option (or leaving it off) and re-recording.
- Not for deployment: no authentication, one request at a time, binds to 127.0.0.1 only.
