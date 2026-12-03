import struct
from pathlib import Path

files = sorted(Path(".").glob("*.TBM"), key=lambda p: p.name.lower())
for path in files:
    b = path.read_bytes()
    print(f"\n=== {path.name} (size={len(b)}) ===")
    for off in range(0, min(128, len(b) - 3), 4):
        u32 = struct.unpack_from("<I", b, off)[0]
        u16_a, u16_b = struct.unpack_from("<HH", b, off)
        if u32 != 0:
            print(f"  0x{off:02x}: u32={u32:10d} (0x{u32:08x}) | u16=({u16_a}, {u16_b})")
