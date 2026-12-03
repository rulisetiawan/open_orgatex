import struct
from pathlib import Path
from PIL import Image

out = Path("raw_all")
out.mkdir(exist_ok=True)

for p in sorted(Path(".").glob("*.TBM"), key=lambda x: x.name.lower()):
    b = p.read_bytes()
    w = struct.unpack_from("<I", b, 0x28)[0]
    hdr_off = struct.unpack_from("<I", b, 0x08)[0]
    if w <= 0 or w > 4096:
        continue
    for off in [0, hdr_off]:
        if off >= len(b):
            continue
        raw = b[off:]
        h = len(raw) // w
        if h <= 0:
            continue
        img = Image.frombytes("L", (w, h), raw[: w * h])
        fname = out / f"{p.stem}_w{w}_off{off}.png"
        img.save(fname)
        print(f"Saved {fname.name} ({w}x{h})")
