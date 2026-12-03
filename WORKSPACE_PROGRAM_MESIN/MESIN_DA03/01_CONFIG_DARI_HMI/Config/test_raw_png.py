from pathlib import Path
from PIL import Image

out = Path("raw_test")
out.mkdir(exist_ok=True)

configs = [
    ("HFUNICON.TBM", 160, 0),
    ("HFUNICON.TBM", 160, 128),
    ("HFUNICON.TBM", 160, 256),
    ("HFUNICON.TBM", 160, 512),
    ("LOGOP757.TBM", 682, 0),
    ("LOGOP757.TBM", 682, 128),
    ("LOGOP757.TBM", 682, 512),
    ("LOGOP757.TBM", 682, 1536),
]

for fn, w, off in configs:
    raw = open(fn, "rb").read()[off:]
    h = len(raw) // w
    if h <= 0:
        continue
    img = Image.frombytes("L", (w, h), raw[: w * h])
    target = out / f"{Path(fn).stem}_w{w}_off{off}.png"
    img.save(target)
    print(f"Saved {target.name} ({w}x{h})")
