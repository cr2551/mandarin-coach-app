"""Check static/phrases.js: every phrase must convert to pinyin units that the trained model knows.

    python check_phrases.py

Prints each phrase with the pinyin the app will expect (tone sandhi applied), so readings of characters with more than
one pronunciation (了, 得, 行, 长...) can be checked by eye. Exits with an error if any phrase can't be used.
"""
import re
import sys
from pathlib import Path

import torch

import coach as C

HERE = Path(__file__).parent
sys.stdout.reconfigure(encoding="utf-8")

src = (HERE / "static" / "phrases.js").read_text(encoding="utf-8")
pairs = re.findall(r'\[\s*"([^"]+)"\s*,\s*"([^"]*)"\s*\]', src)
vocab = set(torch.load(HERE / "head.pt", map_location="cpu", weights_only=True)["vocab"])

bad, seen = 0, set()
for zh, en in pairs:
    syl = C.text_to_syllables(zh)
    problem = None
    if syl is None:
        problem = "cannot convert (non-Chinese characters, or a syllable without a final)"
    else:
        missing = [u for _, i, f in syl for u in ([i] if i else []) + [f] if u not in vocab]
        if missing:
            problem = f"units not in the model's vocabulary: {missing}"
    if C.prepare_text(zh) in seen:
        problem = "duplicate"
    seen.add(C.prepare_text(zh))
    pinyin = " ".join(i + f for _, i, f in syl) if syl else ""
    print(f"{'BAD ' if problem else 'ok  '} {zh:<16} {pinyin:<40} {en}" + (f"\n       -> {problem}" if problem else ""))
    bad += bool(problem)

print(f"\n{len(pairs)} phrases, {bad} problem(s)")
sys.exit(1 if bad else 0)
