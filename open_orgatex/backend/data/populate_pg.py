"""
Reset and populate 68 factory machines into PostgreSQL inside Docker container,
handling foreign key constraints gracefully.
"""

import os
import sys
from sqlalchemy import text

from open_orgatex.backend import database
from open_orgatex.backend.models.schema_pg import Machine
from open_orgatex.backend.services.process_machines import PROCESSES as NON_DYEING_PROCESSES

MACHINES_DATA = [
    # ==========================================
    # Prod 1 Area A & B (Subnet: 172.16.110.0/24, Gateway: 172.16.110.1)
    # ==========================================
    {"no": "1A", "orgatex_id": "A001", "ip": "172.16.110.101", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 1 Area A"},
    {"no": "2A", "orgatex_id": "A002", "ip": "172.16.110.102", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 1 Area A"},
    {"no": "3A", "orgatex_id": "A003", "ip": "172.16.110.103", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 1 Area A"},
    {"no": "4A", "orgatex_id": "A004", "ip": "172.16.110.104", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 1 Area A"},
    {"no": "5A", "orgatex_id": "A005", "ip": "172.16.110.105", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 1 Area A"},
    {"no": "6A", "orgatex_id": "A006", "ip": "172.16.110.106", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 1 Area A"},

    {"no": "1B", "orgatex_id": "B001", "ip": "172.16.110.151", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 1 Area B"},
    {"no": "2B", "orgatex_id": "B002", "ip": "172.16.110.152", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 1 Area B"},
    {"no": "3B", "orgatex_id": "B003", "ip": "172.16.110.153", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 1 Area B"},
    {"no": "4B", "orgatex_id": "B004", "ip": "172.16.110.154", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 1 Area B"},
    {"no": "5B", "orgatex_id": "B005", "ip": "172.16.110.155", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 1 Area B"},
    {"no": "6B", "orgatex_id": "B006", "ip": "172.16.110.156", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 1 Area B"},
    {"no": "7B", "orgatex_id": "B007", "ip": "172.16.110.157", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 1 Area B"},
    {"no": "8B", "orgatex_id": "B008", "ip": "172.16.110.158", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 1 Area B"},
    {"no": "9B", "orgatex_id": "B009", "ip": "172.16.110.159", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 1 Area B"},
    {"no": "10B", "orgatex_id": "B010", "ip": "172.16.110.160", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 1 Area B"},
    {"no": "11B", "orgatex_id": "B011", "ip": "172.16.110.161", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 1 Area B"},
    {"no": "12B", "orgatex_id": "B012", "ip": "172.16.110.162", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 1 Area B"},
    {"no": "13B", "orgatex_id": "B013", "ip": "172.16.110.163", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 1 Area B"},
    {"no": "14B", "orgatex_id": "B014", "ip": "172.16.110.164", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 1 Area B"},
    {"no": "15B", "orgatex_id": "B015", "ip": "172.16.110.165", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 1 Area B"},
    {"no": "16B", "orgatex_id": "B016", "ip": "172.16.110.166", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 1 Area B"},
    {"no": "17B", "orgatex_id": "B017", "ip": "172.16.110.167", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 1 Area B"},
    {"no": "18B", "orgatex_id": "B018", "ip": "172.16.110.168", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 1 Area B"},

    # ==========================================
    # Prod 2 Area E & F (Subnet: 172.16.120.0/24, Gateway: 172.16.120.1)
    # ==========================================
    {"no": "1E", "orgatex_id": "E001", "ip": "172.16.120.101", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 2 Area E"},
    {"no": "2E", "orgatex_id": "E002", "ip": "172.16.120.102", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 2 Area E"},
    {"no": "3E", "orgatex_id": "E003", "ip": "172.16.120.103", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 2 Area E"},
    {"no": "4E", "orgatex_id": "E004", "ip": "172.16.120.104", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 2 Area E"},
    {"no": "5E", "orgatex_id": "E005", "ip": "172.16.120.105", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 2 Area E"},
    {"no": "6E", "orgatex_id": "E006", "ip": "172.16.120.106", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 2 Area E"},
    {"no": "7E", "orgatex_id": "E007", "ip": "172.16.120.107", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 2 Area E"},
    {"no": "8E", "orgatex_id": "E008", "ip": "172.16.120.108", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 2 Area E"},
    {"no": "9E", "orgatex_id": "E009", "ip": "172.16.120.109", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 2 Area E"},
    {"no": "10E", "orgatex_id": "E010", "ip": "172.16.120.110", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 2 Area E"},
    {"no": "11E", "orgatex_id": "E011", "ip": "172.16.120.111", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 2 Area E"},
    {"no": "12E", "orgatex_id": "E012", "ip": "172.16.120.112", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 2 Area E"},
    {"no": "13E", "orgatex_id": "E013", "ip": "172.16.120.113", "name": "Setex", "type": "SECOM 777 (Versi Lama)", "group": "Prod 2 Area E"},

    {"no": "1F", "ip": "172.16.120.151", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 2 Area F"},
    {"no": "2F", "ip": "172.16.120.152", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 2 Area F"},
    {"no": "3F", "ip": "172.16.120.153", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 2 Area F"},
    {"no": "4F", "ip": "172.16.120.154", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 2 Area F"},
    {"no": "5F", "ip": "172.16.120.155", "name": "Setex", "type": "SECOM 777 (Versi Lama)", "group": "Prod 2 Area F"},
    {"no": "6F", "ip": "172.16.120.156", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 2 Area F"},

    # ==========================================
    # Prod 3 Area C & D (Subnet: 172.16.130.0/24, Gateway: 172.16.130.1)
    # ==========================================
    {"no": "1C", "orgatex_id": "C001", "ip": "172.16.130.101", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 3 Area C"},
    {"no": "2C", "orgatex_id": "C002", "ip": "172.16.130.102", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 3 Area C"},
    {"no": "3C", "ip": "172.16.130.103", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 3 Area C"},
    {"no": "4C", "orgatex_id": "C004", "ip": "172.16.130.104", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 3 Area C"},
    {"no": "5C", "orgatex_id": "C005", "ip": "172.16.130.105", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 3 Area C"},
    {"no": "6C", "orgatex_id": "C006", "ip": "172.16.130.106", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 3 Area C"},
    {"no": "7C", "orgatex_id": "C007", "ip": "172.16.130.107", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 3 Area C"},
    {"no": "8C", "orgatex_id": "C008", "ip": "172.16.130.108", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 3 Area C"},
    {"no": "9C", "orgatex_id": "C009", "ip": "172.16.130.109", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 3 Area C"},
    {"no": "10C", "orgatex_id": "C010", "ip": "172.16.130.110", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 3 Area C"},
    {"no": "11C", "orgatex_id": "C011", "ip": "172.16.130.111", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 3 Area C"},
    {"no": "12C", "orgatex_id": "C012", "ip": "172.16.130.112", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 3 Area C"},
    {"no": "13C", "orgatex_id": "C013", "ip": "172.16.130.113", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 3 Area C"},
    {"no": "14C", "orgatex_id": "C014", "ip": "172.16.130.114", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 3 Area C"},
    {"no": "15C", "orgatex_id": "C015", "ip": "172.16.130.115", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 3 Area C"},
    {"no": "16C", "orgatex_id": "C016", "ip": "172.16.130.116", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 3 Area C"},
    {"no": "17C", "orgatex_id": "C017", "ip": "172.16.130.117", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 3 Area C"},

    {"no": "11D", "orgatex_id": "D011", "ip": "172.16.130.161", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 3 Area D"},
    {"no": "12D", "orgatex_id": "D012", "ip": "172.16.130.162", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 3 Area D"},
    {"no": "13D", "orgatex_id": "D013", "ip": "172.16.130.163", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 3 Area D"},
    {"no": "14D", "orgatex_id": "D014", "ip": "172.16.130.164", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 3 Area D"},
    {"no": "15D", "orgatex_id": "D015", "ip": "172.16.130.165", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 3 Area D"},
    {"no": "16D", "orgatex_id": "D016", "ip": "172.16.130.166", "name": "Novatech", "type": "Novatech Digital", "group": "Prod 3 Area D"},
    {"no": "18D", "orgatex_id": "D018", "ip": "172.16.130.168", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 3 Area D"},
    {"no": "19D", "orgatex_id": "D019", "ip": "172.16.130.169", "name": "Setex", "type": "SECOM 777 (Windows CE)", "group": "Prod 3 Area D"},

    # ==========================================
    # Dyeing Sample / DA Area (Controller SETEX 797CE)
    # ==========================================
    {"no": "DA01", "ip": "192.168.1.95", "name": "SETEX 797CE", "type": "SETEX 797CE (Windows CE)", "group": "Dyeing Sample / DA", "share_folder_path": "/Flashdisk/SC797CE"},

    # ==========================================
    # Bagian DONPRO (Controller SETEX 797CE)
    # ==========================================
    {"no": "16F", "ip": "169.254.150.140", "name": "DONPRO", "type": "SETEX 797CE (Windows CE)", "group": "Bagian DONPRO", "share_folder_path": "/Flashdisk/SC797CE", "capacity_kg": 600.0, "tanks_count": 3},
    {"no": "17F", "ip": "169.254.150.141", "name": "DONPRO", "type": "SETEX 797CE (Windows CE)", "group": "Bagian DONPRO", "share_folder_path": "/Flashdisk/SC797CE", "capacity_kg": 600.0, "tanks_count": 3},
]

# Mesin selain celup yang sudah terpasang MiniPC (kode mesin -> konfigurasi awal).
# scan_ftp tetap False karena bukan controller OrgaTEX/SETEX.
NON_DYEING_MINIPC_CONFIG = {
    "KL-DPN-01": {"ip_address": "129.16.11.252", "controller_type": "MiniPC", "os_family": "MiniPC", "status": "ONLINE"},
    "KL-DPN-02": {"ip_address": "129.16.11.251", "controller_type": "MiniPC", "os_family": "MiniPC", "status": "ONLINE"},
    "KL-BLK-01": {"ip_address": "KALENDER-BELAKANG-1", "controller_type": "MiniPC", "os_family": "MiniPC", "status": "ONLINE"},
    "KL-BLK-02": {"ip_address": "KALENDER-BELAKANG-2", "controller_type": "MiniPC", "os_family": "MiniPC", "status": "ONLINE"},
    "KL-BLK-03": {"ip_address": "KALENDER-BELAKANG-3", "controller_type": "MiniPC", "os_family": "MiniPC", "status": "ONLINE"},
    "KL-BLK-04": {"ip_address": "KALENDER-BELAKANG-4", "controller_type": "MiniPC", "os_family": "MiniPC", "status": "ONLINE"},
    "CL-TMR-01": {"ip_address": "CALATOR-TIMUR-1", "controller_type": "MiniPC", "os_family": "MiniPC", "status": "ONLINE"},
    "CL-TMR-02": {"ip_address": "CALATOR-TIMUR-2", "controller_type": "MiniPC", "os_family": "MiniPC", "status": "ONLINE"},
    "CL-TMR-03": {"ip_address": "CALATOR-TIMUR-3", "controller_type": "MiniPC", "os_family": "MiniPC", "status": "ONLINE"},
    "CL-TMR-04": {"ip_address": "CALATOR-TIMUR-4", "controller_type": "MiniPC", "os_family": "MiniPC", "status": "ONLINE"},
    "CL-TMR-05": {"ip_address": "CALATOR-TIMUR-5", "controller_type": "MiniPC", "os_family": "MiniPC", "status": "ONLINE"},
    "CL-TMR-06": {"ip_address": "CALATOR-TIMUR-6", "controller_type": "MiniPC", "os_family": "MiniPC", "status": "ONLINE"},
    "CL-TMR-07": {"ip_address": "CALATOR-TIMUR-7", "controller_type": "MiniPC", "os_family": "MiniPC", "status": "ONLINE"},
}


def seed_non_dyeing_machines(db=None):
    """
    Memasukkan 67 mesin selain celup (calator, dryer, continuous, setting, kalender,
    finishing, inspecting) ke tabel `machines` secara aman:
    - `scan_ftp=False` agar worker FTP/ingestion tidak memindai mesin non-OrgaTEX.
    - Mesin di NON_DYEING_MINIPC_CONFIG langsung diisi IP MiniPC & status ONLINE.
    - Mesin lain default `ip_address='0.0.0.0'` dan `status='OFFLINE'`.
    - Tidak menimpa `ip_address` / `controller_type` / `status` bila sudah diisi manual.
    """
    should_close = False
    if db is None:
        db = database.SessionLocal()
        should_close = True

    try:
        inserted = 0
        updated = 0
        skipped = 0
        for proc in NON_DYEING_PROCESSES:
            label = proc["label"]
            for m in proc["machines"]:
                no = m["machine_no"]
                area = m["area"]
                cfg = NON_DYEING_MINIPC_CONFIG.get(no)
                existing = db.query(Machine).filter(Machine.machine_no == no).first()
                if existing:
                    # Jangan timpa mesin yang sudah dikonfigurasi MiniPC / IP-nya.
                    if existing.ip_address in (None, "", "0.0.0.0"):
                        existing.scan_ftp = False
                        if cfg:
                            existing.ip_address = cfg["ip_address"]
                            existing.controller_type = cfg["controller_type"]
                            existing.os_family = cfg["os_family"]
                            existing.status = cfg["status"]
                            updated += 1
                            continue
                    skipped += 1
                    continue
                db.add(Machine(
                    machine_no=no,
                    orgatex_id=None,
                    display_name=m["name"],
                    ip_address=cfg["ip_address"] if cfg else "0.0.0.0",
                    tcp_port=0,
                    ftp_port=0,
                    controller_type=cfg["controller_type"] if cfg else "Non-OrgaTEX (No MiniPC)",
                    os_family=cfg["os_family"] if cfg else "None",
                    group_name=f"{label} ({area})",
                    capacity_kg=0.0,
                    default_liquor_ratio=0.0,
                    tanks_count=0,
                    share_folder_path="",
                    polling_interval_sec=0,
                    is_active=True,
                    scan_ftp=False,
                    status=cfg["status"] if cfg else "OFFLINE",
                ))
                inserted += 1
        db.commit()
        print(f"Non-dyeing machines seeded: inserted={inserted}, updated_minipc={updated}, existing_kept={skipped}")
        return {"inserted": inserted, "updated_minipc": updated, "existing_kept": skipped}
    finally:
        if should_close:
            db.close()


def sync_machine_codes_from_scada(db=None, scada_url: str = None):
    """
    Sinkronisasi `eng_machine_code` dan `scada_machine_code` (`machine_code`) dari
    `pt_smm_scada.public.asset_machine_mapping` ke `pt_smm_jetflow.public.machines`.
    Cocokkan berdasarkan:
    1. `asset_id == machine_no` (mesin selain celup: CL-*, DR-*, KL-*, CT-*, FIN-*, INSP-*)
    2. `asset_id == map_machine_to_asset(machine_no)` (mesin celup: 1A -> JF-LA-01, 3B -> JF-LB-03)
    """
    from sqlalchemy import create_engine
    from open_orgatex.backend.services.da_bridge_service import map_machine_to_asset

    should_close = False
    if db is None:
        db = database.SessionLocal()
        should_close = True

    scada_engine = create_engine(scada_url or database.SCADA_DATABASE_URL, connect_args={"connect_timeout": 5})
    try:
        with scada_engine.connect() as conn:
            rows = conn.execute(text(
                "SELECT asset_id, machine_code, eng_machine_code "
                "FROM public.asset_machine_mapping "
                "WHERE asset_id IS NOT NULL AND active = TRUE "
                "ORDER BY CASE WHEN eng_machine_code IS NOT NULL THEN 0 ELSE 1 END, machine_id"
            )).fetchall()

        mapping = {}
        for asset_id, machine_code, eng_code in rows:
            key = str(asset_id).strip().upper()
            if not key:
                continue
            prev = mapping.get(key)
            if not prev:
                mapping[key] = (
                    str(eng_code).strip() if eng_code else None,
                    str(machine_code).strip() if machine_code else None,
                )
            else:
                prev_eng, prev_code = prev
                mapping[key] = (
                    prev_eng or (str(eng_code).strip() if eng_code else None),
                    prev_code or (str(machine_code).strip() if machine_code else None),
                )

        updated = 0
        machines = db.query(Machine).all()
        for m in machines:
            no_upper = m.machine_no.strip().upper()
            match = mapping.get(no_upper)
            if not match:
                asset_id = map_machine_to_asset(m.machine_no, {})
                if asset_id:
                    match = mapping.get(asset_id.strip().upper())
            if not match:
                continue
            eng_code, scada_code = match
            changed = False
            if eng_code and m.eng_machine_code != eng_code:
                m.eng_machine_code = eng_code
                changed = True
            if scada_code and m.scada_machine_code != scada_code:
                m.scada_machine_code = scada_code
                changed = True
            if changed:
                updated += 1

        db.commit()
        print(f"Synced SCADA machine codes: updated={updated}, scada_assets={len(mapping)}")
        return {"updated": updated, "scada_assets": len(mapping)}
    finally:
        scada_engine.dispose()
        if should_close:
            db.close()


def run(db=None):
    should_close = False
    if db is None:
        database.init_db()
        db = database.SessionLocal()
        should_close = True
    print("Database connection:", getattr(database, "DATABASE_URL", "unknown"))
    print("IS_POSTGRES:", getattr(database, "IS_POSTGRES", False))

    # 1. Insert or update the machines first
    for m in MACHINES_DATA:
        no = m["no"]
        is_setex = "setex" in m["name"].lower() or "donpro" in m["name"].lower() or "797" in m.get("type", "").lower() or "777" in m.get("type", "").lower() or "757" in m.get("type", "").lower()
        disp_name = f"Mesin {no} ({m['name']})" if not m["name"].startswith("SETEX") else f"{m['name']} Mesin {no}"
        share_path = m.get("share_folder_path", f"/Network/F/OT/{no}/")
        cap_kg = float(m.get("capacity_kg", 350.0))
        tanks_cnt = int(m.get("tanks_count", 2))

        existing = db.query(Machine).filter(Machine.machine_no == no).first()
        if existing:
            if m.get("orgatex_id") is not None:
                existing.orgatex_id = m.get("orgatex_id")
            existing.display_name = disp_name
            existing.ip_address = m["ip"]
            existing.tcp_port = 50100 if is_setex else 50000
            existing.ftp_port = 21
            existing.controller_type = m["type"]
            existing.os_family = "WindowsCE" if is_setex else "EmbeddedLinux"
            existing.group_name = m["group"]
            existing.capacity_kg = cap_kg
            existing.default_liquor_ratio = 8.0
            existing.tanks_count = tanks_cnt
            existing.share_folder_path = share_path
            existing.status = "ONLINE"
        else:
            new_m = Machine(
                machine_no=no,
                orgatex_id=m.get("orgatex_id"),
                display_name=disp_name,
                ip_address=m["ip"],
                tcp_port=50100 if is_setex else 50000,
                ftp_port=21,
                controller_type=m["type"],
                os_family="WindowsCE" if is_setex else "EmbeddedLinux",
                group_name=m["group"],
                capacity_kg=cap_kg,
                default_liquor_ratio=8.0,
                tanks_count=tanks_cnt,
                share_folder_path=share_path,
                polling_interval_sec=5,
                is_active=True,
                status="ONLINE"
            )
            db.add(new_m)

    db.commit()
    print(f"Upserted all {len(MACHINES_DATA)} machines into database.")

    # 1.05 Seed non-dyeing machines (scan_ftp=False, OFFLINE until MiniPC installed)
    seed_non_dyeing_machines(db)

    # 1.1 Ensure any 192.168.1.95 or M_95 record is strictly SETEX 797CE
    try:
        for m95 in db.query(Machine).filter((Machine.machine_no == 'M_95') | (Machine.ip_address == '192.168.1.95')):
            m95.controller_type = "SETEX 797CE (Windows CE)"
            m95.share_folder_path = "/Flashdisk/SC797CE"
            if m95.machine_no == 'M_95':
                m95.display_name = "SETEX 797CE Mesin DA01 (M_95)"
        db.commit()
    except Exception as e:
        db.rollback()
        print("Note updating M_95/192.168.1.95:", e)

    # 2. Re-point any batches or foreign keys away from deprecated machines
    deprecated_codes = ['TD12', 'TD13', 'TD14', 'A002', 'A003', 'M01', 'TEST_M1', 'TEST_AUTO']
    try:
        # Check if batch_headers table exists
        db.execute(text("UPDATE batch_headers SET machine_no = '1A' WHERE machine_no IN ('TD12', 'TD13', 'TD14', 'A002', 'A003', 'M01');"))
        db.commit()
        print("Updated batch_headers to point to '1A'.")
    except Exception as e:
        db.rollback()
        print("batch_headers update note:", e)

    try:
        db.execute(text("UPDATE dyelots SET machine_no = '1A' WHERE machine_no IN ('TD12', 'TD13', 'TD14', 'A002', 'A003', 'M01');"))
        db.commit()
        print("Updated dyelots to point to '1A'.")
    except Exception as e:
        db.rollback()
        print("dyelots update note:", e)

    # 3. Now safely delete deprecated machines
    for code in deprecated_codes:
        dep = db.query(Machine).filter(Machine.machine_no == code).first()
        if dep:
            try:
                db.delete(dep)
                db.commit()
                print(f"Deleted deprecated machine {code}.")
            except Exception as e:
                db.rollback()
                print(f"Could not delete {code}: {e}")

    # Verify total
    total = db.query(Machine).count()
    print(f"==================================================")
    print(f"Total machines currently in PostgreSQL: {total}")
    print(f"==================================================")
    if should_close:
        db.close()

if __name__ == "__main__":
    run()
