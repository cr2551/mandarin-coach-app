# Mandarin pronunciation coach: FastAPI backend + static browser frontend, CPU inference.
#
#   docker build -t mandarin-coach .
#   docker run --rm -p 127.0.0.1:8000:8000 mandarin-coach        (then open http://localhost:8000)
#
# Or simply:  docker compose up --build
#
# The image is self-contained: head.pt (from the build context, or downloaded from Google Drive if absent), the Chinese HuBERT weights and the
# offline reference voice are all baked in at build time, so the container needs no network at runtime.

ARG PYTHON_VERSION=3.12

# ---------------------------------------------------------------------------------------------------------------
# Stage 1: build a virtualenv with every Python dependency (compilers live only in this stage).
# ---------------------------------------------------------------------------------------------------------------
FROM python:${PYTHON_VERSION}-slim AS builder

RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential \
 && rm -rf /var/lib/apt/lists/*

ENV VIRTUAL_ENV=/opt/venv PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
RUN python -m venv $VIRTUAL_ENV
ENV PATH="$VIRTUAL_ENV/bin:$PATH"

# CPU-only PyTorch first, from PyTorch's own index: the default PyPI wheel bundles CUDA (~2.5 GB more).
COPY requirements.txt constraints.txt /tmp/
RUN pip install --index-url https://download.pytorch.org/whl/cpu -c /tmp/constraints.txt torch \
 && pip install -r /tmp/requirements.txt -c /tmp/constraints.txt

# ---------------------------------------------------------------------------------------------------------------
# Stage 2: fetch the pretrained models once, so the first request doesn't wait for a ~500 MB download.
# ---------------------------------------------------------------------------------------------------------------
FROM builder AS models
ENV HF_HOME=/opt/hf TTS_DIR=/opt/models/tts
# Our trained head: used from the build context if head.pt is there, otherwise downloaded from Google Drive with gdown
# (head.pt is git-ignored, so a fresh clone won't have it). The [t] glob makes the COPY succeed either way: a wildcard
# that matches nothing is allowed as long as another source (fetch_head.py) exists.
WORKDIR /opt/head
COPY fetch_head.py head.p[t] ./
RUN python fetch_head.py /opt/head/head.pt
# The HuBERT name is read from head.pt, so the downloaded encoder always matches the checkpoint.
RUN python -c "import torch; from transformers import HubertModel, Wav2Vec2FeatureExtractor as FE; \
name = torch.load('/opt/head/head.pt', map_location='cpu', weights_only=True)['hubert']; \
FE.from_pretrained(name); HubertModel.from_pretrained(name); print('cached', name)"
COPY fetch_tts_model.py /tmp/
RUN python /tmp/fetch_tts_model.py

# ---------------------------------------------------------------------------------------------------------------
# Stage 3: slim runtime image (no compilers), non-root user.
# ---------------------------------------------------------------------------------------------------------------
FROM python:${PYTHON_VERSION}-slim AS runtime

# libsndfile is what the `soundfile` package wraps (its wheel bundles one; the system copy is a safe fallback).
# libgomp is the OpenMP runtime used by the CPU builds of torch / onnxruntime.
RUN apt-get update \
 && apt-get install -y --no-install-recommends libsndfile1 libgomp1 \
 && rm -rf /var/lib/apt/lists/*

RUN useradd --create-home --uid 1000 coach

ENV VIRTUAL_ENV=/opt/venv \
    PATH="/opt/venv/bin:$PATH" \
    HF_HOME=/opt/hf \
    HF_HUB_OFFLINE=1 \
    TRANSFORMERS_OFFLINE=1 \
    TTS_DIR=/opt/models/tts \
    HEAD_PATH=/app/head.pt \
    HOST=0.0.0.0 \
    PORT=8000 \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

COPY --from=builder /opt/venv /opt/venv
COPY --from=models  /opt/hf /opt/hf
COPY --from=models  /opt/models /opt/models

WORKDIR /app
COPY --chown=coach:coach server.py coach.py speaker.py fetch_head.py ./
COPY --chown=coach:coach --from=models /opt/head/head.pt ./head.pt
COPY --chown=coach:coach static ./static

USER coach
EXPOSE 8000

# /api/health only answers once the models are loaded (the lifespan hook runs before the server accepts requests).
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=4).status == 200 else 1)"

CMD ["python", "server.py"]
