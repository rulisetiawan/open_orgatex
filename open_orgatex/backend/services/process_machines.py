"""
Mesin di luar celup untuk Planning Board. Kodenya sama dengan asset_id di Dashboard DA.

Sengaja tidak dimasukkan ke tabel machines: tabel itu dibaca worker FTP, process picture, dan
pengirim program, sedangkan mesin di sini tidak punya controller Orgatex.
"""

# (kunci, label, [(awalan kode, area, jumlah)])
_PROCESSES = [
    ("calator", "Calator", [("CL-DPN", "Depan", 3), ("CL-BLK", "Belakang", 9), ("CL-TMR", "Timur", 7)]),
    ("dryer", "Dryer", [("DR-DPN", "Depan", 1), ("DR-BLK", "Belakang", 2), ("DR-TMR", "Timur", 3)]),
    ("continuous", "Continuous", [("CT-FIN", "Finishing", 4)]),
    ("setting", "Setting", [("SD-FIN", "Dongnam", 4)]),
    ("kalender", "Kalender", [("KL-DPN", "Depan", 7), ("KL-BLK", "Belakang", 7), ("KL-TMR", "Timur", 7)]),
    ("finishing", "Finishing", [("FIN-FIN", "Finishing", 1)]),
    ("inspecting", "Inspecting", [("INSP-FIN", "Finishing", 12)]),
]

PROCESSES = [
    {
        "key": key,
        "label": label,
        "machines": [
            {
                "machine_no": f"{prefix}-{no:02d}",
                "name": f"{label} {no}" if len(areas) == 1 else f"{label} {area} {no}",
                "area": area,
            }
            for prefix, area, count in areas
            for no in range(1, count + 1)
        ],
    }
    for key, label, areas in _PROCESSES
]

PROCESS_LABELS = {p["key"]: p["label"] for p in PROCESSES}
MACHINE_PROCESS = {m["machine_no"]: p["key"] for p in PROCESSES for m in p["machines"]}
MACHINES = {m["machine_no"]: m for p in PROCESSES for m in p["machines"]}
