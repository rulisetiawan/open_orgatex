import argparse
from pathlib import Path

PNG_SIG = b"\x89PNG\r\n\x1a\n"
PNG_END = b"IEND\xaeB`\x82"
JPEG_SIG = b"\xff\xd8\xff"
JPEG_END = b"\xff\xd9"


def extract_pngs(data: bytes, out_dir: Path, prefix: str) -> int:
    count = 0
    pos = 0
    while True:
        start = data.find(PNG_SIG, pos)
        if start == -1:
            break

        end_idx = data.find(PNG_END, start + len(PNG_SIG))
        if end_idx != -1:
            end = end_idx + len(PNG_END)
            blob = data[start:end]
            status = "complete"
            pos = end
        else:
            # Jika tidak ada IEND, potong sampai signature berikutnya atau akhir file
            next_sig = data.find(PNG_SIG, start + len(PNG_SIG))
            end = next_sig if next_sig != -1 else len(data)
            blob = data[start:end]
            status = "truncated_no_iend"
            pos = end

        count += 1
        out_path = out_dir / f"{prefix}_png_{count:03d}_at_0x{start:x}.png"
        out_path.write_bytes(blob)
        print(f"[PNG #{count}] offset=0x{start:x} ({start}) size={len(blob)}B [{status}] -> {out_path.name}")

    return count


def extract_jpegs(data: bytes, out_dir: Path, prefix: str) -> int:
    count = 0
    pos = 0
    while True:
        start = data.find(JPEG_SIG, pos)
        if start == -1:
            break

        # Cari marker EOI (FF D9) setelah header SOI (FF D8 FF xx xx)
        search_from = start + 4
        end_idx = data.find(JPEG_END, search_from)
        if end_idx != -1:
            end = end_idx + len(JPEG_END)
            blob = data[start:end]
            status = "complete"
            pos = end
        else:
            next_sig = data.find(JPEG_SIG, start + len(JPEG_SIG))
            end = next_sig if next_sig != -1 else len(data)
            blob = data[start:end]
            status = "truncated_no_eoi"
            pos = end

        count += 1
        out_path = out_dir / f"{prefix}_jpg_{count:03d}_at_0x{start:x}.jpg"
        out_path.write_bytes(blob)
        print(f"[JPG #{count}] offset=0x{start:x} ({start}) size={len(blob)}B [{status}] -> {out_path.name}")

    return count


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Pindai dan ekstrak potongan PNG/JPEG tertanam dari file biner .tbm."
    )
    parser.add_argument("input_file", type=Path, help="Path ke file .tbm")
    parser.add_argument(
        "-o",
        "--output-dir",
        type=Path,
        default=Path("extracted_images"),
        help="Folder hasil ekstraksi (default: extracted_images)",
    )
    args = parser.parse_args()

    if not args.input_file.is_file():
        raise FileNotFoundError(f"File tidak ditemukan: {args.input_file}")

    data = args.input_file.read_bytes()
    args.output_dir.mkdir(parents=True, exist_ok=True)
    prefix = args.input_file.stem

    print(f"Memindai {args.input_file} ({len(data)} bytes)...")
    png_count = extract_pngs(data, args.output_dir, prefix)
    jpg_count = extract_jpegs(data, args.output_dir, prefix)

    total = png_count + jpg_count
    print(f"\nSelesai. Total ditemukan: {total} (PNG: {png_count}, JPG: {jpg_count}).")
    if total == 0:
        print("Tidak ada signature PNG atau JPEG standar yang ditemukan di dalam file ini.")


if __name__ == "__main__":
    main()