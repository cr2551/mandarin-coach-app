"""Make sure the trained head (head.pt) is present; download it from Google Drive if it is not.

    python fetch_head.py                 (writes ./head.pt, or $HEAD_PATH if set)

head.pt is git-ignored (17 MB of weights do not belong in the repo), so a fresh clone does not have it. The Dockerfile
runs this script at build time, and server.py calls ensure_head() at startup, so neither needs a manual copy step.
An existing file is never overwritten: to switch checkpoints, delete head.pt (or point HEAD_PATH elsewhere).
"""
import os
import sys
from pathlib import Path

# The Drive file must be shared as "Anyone with the link" for an unauthenticated download to work.
# https://drive.google.com/file/d/1Y0TPREi1FQ0crAZBX3LN-lAAM9qkQA2q/view?usp=sharing
DRIVE_FILE_ID = "1Y0TPREi1FQ0crAZBX3LN-lAAM9qkQA2q"
DEFAULT_PATH = Path(os.environ.get("HEAD_PATH", Path(__file__).parent / "head.pt"))
REQUIRED_KEYS = {"state_dict", "vocab", "use_pitch", "layer", "hubert", "head_cfg"}   # written by notebook section 10


def _check_checkpoint(path):
    """Raise ValueError unless `path` is a loadable head checkpoint. Drive answers some failed downloads with an HTML
    page (quota exceeded, file not shared), which would otherwise be saved under the right name and fail much later."""
    import torch
    try:
        ck = torch.load(path, map_location="cpu", weights_only=True)
    except Exception as e:
        raise ValueError(f"{path} is not a PyTorch checkpoint ({type(e).__name__}: {e})") from None
    missing = REQUIRED_KEYS - set(ck) if isinstance(ck, dict) else REQUIRED_KEYS
    if missing:
        raise ValueError(f"{path} is a checkpoint but lacks the keys {sorted(missing)}; is it the right file?")


def ensure_head(path=DEFAULT_PATH):
    """Return the path to head.pt, downloading it from Google Drive first if it does not exist."""
    path = Path(path)
    if path.exists():
        return path
    try:
        import gdown
    except ImportError:
        raise SystemExit(f"{path} is missing and gdown is not installed to download it.\n"
                         "Run `pip install gdown` (it is in requirements.txt), or copy head.pt there yourself.")
    print(f"{path} not found; downloading it from Google Drive...", flush=True)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".part")   # only a complete, verified file ever gets the real name
    try:
        if gdown.download(id=DRIVE_FILE_ID, output=str(tmp), quiet=False) is None:
            raise ValueError("gdown returned no file")
        _check_checkpoint(tmp)
    except Exception as e:
        tmp.unlink(missing_ok=True)
        raise SystemExit(f"Could not download head.pt from Google Drive: {e}\n"
                         f"Check that the file is shared as 'Anyone with the link', or download it manually from\n"
                         f"https://drive.google.com/file/d/{DRIVE_FILE_ID}/view and save it as {path}.")
    tmp.replace(path)
    print(f"Saved {path} ({path.stat().st_size / 1e6:.1f} MB)", flush=True)
    return path


if __name__ == "__main__":
    ensure_head(Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_PATH)
