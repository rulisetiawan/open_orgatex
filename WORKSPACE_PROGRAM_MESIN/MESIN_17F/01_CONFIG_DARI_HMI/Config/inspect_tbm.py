from pathlib import Path

files = sorted(Path(".").glob("*.TBM"), key=lambda p: p.name.lower())
for path in files:
    b = path.read_bytes()
    print(f"=== {path.name} len= {len(b)} ===")
    print("HEAD:", b[:64].hex(" "))
    print("TAIL:", b[-32:].hex(" "))
