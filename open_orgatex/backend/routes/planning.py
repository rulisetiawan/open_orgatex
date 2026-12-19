"""
Production Planning & Batch Dispatch Route (OrgaTEX SCX620 Parity)
Fully Integrated with Database (PostgreSQL pt_smm_jetflow.public & local SQLite orgatex_local.db)
"""

from fastapi import APIRouter, HTTPException, Depends, Response
from pydantic import BaseModel, Field
from typing import List, Optional, Dict, Any
from sqlalchemy.orm import Session
from sqlalchemy import func, text
import os
import json
import time
import struct
from datetime import datetime, timedelta

from ..database import get_db, IS_POSTGRES
from ..models.schema_pg import BatchHeader, Machine, MachineQueue

try:
    from ..utils.secom_codec import (
        create_batchref_binary,
        build_batchref_custom_params,
        colorref_to_hex,
        build_minimal_prg,
        generate_batch_zip,
        generate_multi_batch_zip,
        generate_queue_btd
    )
except (ImportError, ValueError):
    from utils.secom_codec import (
        create_batchref_binary,
        build_batchref_custom_params,
        colorref_to_hex,
        build_minimal_prg,
        generate_batch_zip,
        generate_multi_batch_zip,
        generate_queue_btd
    )

try:
    from .programs import get_compiled_prg_bytes, get_compiled_prg_bytes_for_batch, get_program
except Exception:
    get_compiled_prg_bytes = None
    get_compiled_prg_bytes_for_batch = None
    get_program = None

router = APIRouter(prefix="/api/planning", tags=["Planning"])

PLANNING_PATH = os.path.abspath("./open_orgatex/backend/data/planning.json")
TYPECONF_PATH = os.path.abspath("./open_orgatex/backend/data/typeconf_functions.json")
os.makedirs(os.path.dirname(PLANNING_PATH), exist_ok=True)

class CreateBatchRequest(BaseModel):
    batch_no: str = Field(..., description="Nomor Lot/Batch Produksi, misal PJT030, LOT-95-01")
    machine_no: str = Field(..., description="Kode Mesin, misal M_95, DA01, 10B, TD12")
    program_no: int = Field(1, description="Nomor Program M_xxxx.PRG")
    procedure_no: Optional[str] = None
    recipe_name: str = Field("Reactive Dyeing Standard Formula", description="Nama Resep")
    customer: Optional[str] = "PT. ARTA PERMAI"
    article: Optional[str] = "CM 30S RIB 100% Cotton"
    color_code: Optional[str] = "1650159"
    color_name: Optional[str] = "UNGU TUA"
    color_rgb: Optional[int] = Field(None, ge=0, le=0x00FFFFFF, description="Windows COLORREF 4-byte RGB")
    color_hex: Optional[str] = Field(None, description="Hex warna #RRGGBB (opsional, dikonversi ke color_rgb)")
    fabric_weight_kg: float = 350.0
    liquor_ratio: float = 6.0
    total_water_l: Optional[float] = None
    fabric_length: Optional[float] = 200.0
    fabric_type: Optional[str] = "COTTON"
    color_shade: Optional[str] = "SEDANG"
    fabric_gsm: Optional[float] = 180.0
    dye_type: Optional[str] = "REACTIVE"
    chamber_count: Optional[int] = 1
    redye: Optional[int] = Field(0, ge=0)
    import_state: Optional[int] = 0
    note1: Optional[str] = None
    type_of_procedure_no: Optional[int] = 1
    process_type_1: Optional[int] = 1
    process_type_2: Optional[int] = 1
    parameters: Optional[Dict[str, Optional[float]]] = None
    reference_no: Optional[str] = None
    status: str = "PLANNING"

class UpdateBatchStatusRequest(BaseModel):
    status: Optional[str] = None
    position: Optional[int] = None
    machine_no: Optional[str] = None

class ScheduleRequest(BaseModel):
    planned_start_time: Optional[datetime] = Field(None, description="Rencana mulai (ISO 8601 dengan zona waktu); null = hapus jadwal")

class ReorderRequest(BaseModel):
    machine_no: str
    ordered_ids: List[str]

class MultiExportRequest(BaseModel):
    batch_ids: Optional[List[str]] = None

def _batch_to_dict(b: BatchHeader, position: Optional[int] = None) -> Dict[str, Any]:
    weight = float(b.fabric_weight_kg) if b.fabric_weight_kg is not None else 350.0
    lr = float(b.liquor_ratio) if b.liquor_ratio is not None else 8.0
    water = float(b.total_water_l) if b.total_water_l is not None else round(weight * lr, 1)
    
    created_str = ""
    if b.created_at:
        try:
            created_str = b.created_at.strftime("%Y-%m-%d %H:%M:%S")
        except Exception:
            created_str = str(b.created_at)[:19]

    pos = position if position is not None else (b.position or 1)
    params_dict: Dict[str, Any] = {}
    if getattr(b, "parameters_json", None):
        try:
            params_dict = json.loads(b.parameters_json)
        except Exception:
            params_dict = {}

    color_rgb = getattr(b, "color_rgb", None)
    color_hex = None
    if color_rgb is not None:
        try:
            color_hex = colorref_to_hex(color_rgb)
        except Exception:
            color_hex = None

    resolved_formula_params: List[Dict[str, Any]] = []
    if getattr(b, "resolved_formula_params_json", None):
        try:
            resolved_formula_params = json.loads(b.resolved_formula_params_json)
        except Exception:
            resolved_formula_params = []

    clean_batch_no = (b.batch_no or f"{b.batch_ref_no}").strip()
    if clean_batch_no.startswith("LOT-"):
        clean_batch_no = clean_batch_no[4:]

    return {
        "id": f"b-{b.batch_ref_no}",
        "db_id": b.id,
        "reference_no": b.batch_ref_no,
        "batch_no": clean_batch_no,
        "redye": getattr(b, "redye", 0) or 0,
        "machine_no": b.machine_no,
        "program_no": b.program_no or 1,
        "procedure_no": getattr(b, "procedure_no", None),
        "recipe_name": b.recipe_name or "Reactive Dyeing Standard Formula",
        "customer": b.customer or "-",
        "article": b.article or "-",
        "color_code": b.color_code or "-",
        "color_name": b.color_name or "-",
        "color_rgb": color_rgb,
        "color_hex": color_hex,
        "fabric_weight_kg": weight,
        "liquor_ratio": lr,
        "total_water_l": water,
        "fabric_length": float(b.fabric_length) if getattr(b, "fabric_length", None) is not None else 200.0,
        "fabric_type": getattr(b, "fabric_type", None) or "",
        "color_shade": getattr(b, "color_shade", None) or "",
        "fabric_gsm": float(b.fabric_gsm) if getattr(b, "fabric_gsm", None) is not None else None,
        "dye_type": getattr(b, "dye_type", None) or "",
        "chamber_count": getattr(b, "chamber_count", None) or 1,
        "import_state": getattr(b, "import_state", 0) or 0,
        "note1": getattr(b, "note1", None),
        "type_of_procedure_no": getattr(b, "type_of_procedure_no", 1) or 1,
        "process_type_1": getattr(b, "process_type_1", 1) or 1,
        "process_type_2": getattr(b, "process_type_2", 1) or 1,
        "parameters": params_dict,
        "resolved_formula_params": resolved_formula_params,
        "status": b.status or "QUEUED",
        "position": pos,
        "planned_start_time": b.planned_start_time.isoformat() if getattr(b, "planned_start_time", None) else None,
        "started_at": b.started_at.isoformat() if getattr(b, "started_at", None) else None,
        "completed_at": b.completed_at.isoformat() if getattr(b, "completed_at", None) else None,
        "updated_at": b.updated_at.isoformat() if getattr(b, "updated_at", None) else None,
        "created_at": created_str
    }

def sync_local_queue_files(batches_list: List[Dict[str, Any]]):
    """
    Automatically generates and synchronizes:
    1. live QUEUE.BTD (12,288 bytes) for each machine on local disk:
       open_orgatex/backend/data/OT/MACHINES/{machine}/BATCHES/QUEUE.BTD
    2. Batch folders per batch_ref_no on local disk:
       open_orgatex/backend/data/OT/BATCH/{batch_ref_no}/
       containing BATCHREF.REF and M_{prog_no:04d}.PRG
    """
    try:
        data_dir = os.path.dirname(PLANNING_PATH)
        machine_map: Dict[str, List[Dict[str, Any]]] = {}
        for b in batches_list:
            mach = str(b.get("machine_no", "")).strip().upper()
            if mach:
                machine_map.setdefault(mach, []).append(b)

        base_batch_dir = os.path.join(data_dir, "OT", "BATCH")
        os.makedirs(base_batch_dir, exist_ok=True)

        for mach, b_list in machine_map.items():
            # Hanya batch aktif dalam antrean produksi (QUEUED, RUNNING) yang masuk QUEUE.BTD
            b_active = [b for b in b_list if str(b.get("status", "")).upper() in ("QUEUED", "RUNNING")]
            # Sort by position, then created_at/id
            b_list_sorted = sorted(b_active, key=lambda x: (int(x.get("position", 1) or 1), str(x.get("id", ""))))
            q_records = []
            for idx, b in enumerate(b_list_sorted, start=1):
                ref_no = str(b.get("reference_no", "062340")).zfill(6)
                prog_no = int(b.get("program_no", 1))
                prg_name = f"M_{prog_no:04d}.PRG"
                recipe_name = b.get("recipe_name", f"Prog {prog_no}")
                
                custom_params = build_batchref_custom_params(
                    fabric_weight=float(b.get("fabric_weight_kg", 350.0)),
                    parameters=b.get("parameters")
                )
                custom_texts = {8: str(b["note1"])} if b.get("note1") else None
                batchref_bin = create_batchref_binary(
                    reference_no=ref_no,
                    machine_no=mach,
                    batch_no=str(b.get("batch_no", f"LOT-{ref_no}")),
                    program_no=prog_no,
                    recipe_no=b.get("recipe_name", ""),
                    customer=b.get("customer", ""),
                    article=b.get("article", ""),
                    color_code=b.get("color_code", ""),
                    color_name=b.get("color_name", ""),
                    fabric_weight=float(b.get("fabric_weight_kg", 350.0)),
                    program_title=recipe_name,
                    custom_texts=custom_texts,
                    custom_params=custom_params
                )
                q_rec = bytearray(batchref_bin[:759])
                struct.pack_into("<HH", q_rec, 755, 0, idx)
                q_records.append(bytes(q_rec))

                # Mirror batch folder locally: OT/BATCH/{ref_no}/
                batch_folder = os.path.join(base_batch_dir, ref_no)
                os.makedirs(batch_folder, exist_ok=True)
                try:
                    with open(os.path.join(batch_folder, "BATCHREF.REF"), "wb") as f_ref:
                        f_ref.write(batchref_bin)
                except Exception:
                    pass

                prg_bytes = None
                if get_compiled_prg_bytes_for_batch:
                    try:
                        prg_bytes = get_compiled_prg_bytes_for_batch(prog_no, b, machine_code=mach)
                    except Exception:
                        pass
                if not prg_bytes and get_compiled_prg_bytes:
                    try:
                        prg_bytes = get_compiled_prg_bytes(prog_no)
                    except Exception:
                        pass
                if not prg_bytes or len(prg_bytes) < 65:
                    prg_bytes = build_minimal_prg(prog_no, recipe_name)

                try:
                    with open(os.path.join(batch_folder, prg_name), "wb") as f_prg:
                        f_prg.write(prg_bytes)
                except Exception:
                    pass

            q_bytes = generate_queue_btd(q_records, mach)
            if q_bytes:
                mach_queue_dir = os.path.join(data_dir, "OT", "MACHINES", mach, "BATCHES")
                os.makedirs(mach_queue_dir, exist_ok=True)
                queue_path = os.path.join(mach_queue_dir, "QUEUE.BTD")
                try:
                    with open(queue_path, "wb") as f:
                        f.write(q_bytes)
                except Exception:
                    pass
    except Exception as e:
        print(f"Notice: local QUEUE.BTD / BATCH sync skipped: {e}")

def _sync_planning_json(batches_list: List[Dict[str, Any]]):
    """Keep local JSON backup in sync without generating QUEUE.BTD/batch files on disk."""
    try:
        with open(PLANNING_PATH, "w", encoding="utf-8") as f:
            json.dump(batches_list, f, indent=2, ensure_ascii=False)
    except Exception:
        pass

def _find_batch(db: Session, batch_id: str) -> Optional[BatchHeader]:
    clean_id = str(batch_id).strip()
    # Try exact reference number match
    ref = clean_id.replace("b-", "")
    target = db.query(BatchHeader).filter(BatchHeader.batch_ref_no == ref).first()
    if target:
        return target
    
    # Try by numeric ID
    if clean_id.isdigit():
        target = db.query(BatchHeader).filter(BatchHeader.id == int(clean_id)).first()
        if target:
            return target

    # Try by batch_no (Lot No)
    target = db.query(BatchHeader).filter(BatchHeader.batch_no == clean_id).first()
    return target

def _resolve_batch_formulas_json(
    db: Session,
    program_no: Optional[int],
    machine_no: Optional[str],
    batch_context: Dict[str, Any],
) -> Optional[str]:
    """Evaluates all `param_formulas` bindings on a program for the given batch inputs."""
    if not program_no or not get_program:
        return None
    try:
        from ..services.formula_engine import build_batch_context, resolve_program_steps_for_batch
        from .formulas import load_formula_map

        mach_clean = (machine_no or "").strip().upper().replace("MESIN_", "")
        prog_mach = None if mach_clean in ("", "PLANNING", "UNASSIGNED") else mach_clean

        prg_data = None
        try:
            prg_data = get_program(int(program_no), machine_code=prog_mach, db=db)
        except HTTPException:
            if prog_mach:
                prg_data = get_program(int(program_no), machine_code=None, db=db)
            else:
                return None

        steps = (prg_data or {}).get("steps") or []
        needed_ids = set()
        for st in steps:
            for fn in st.get("functions") or []:
                for binding in (fn.get("param_formulas") or {}).values():
                    if isinstance(binding, dict) and binding.get("formula_id"):
                        needed_ids.add(int(binding["formula_id"]))
                    elif isinstance(binding, (int, str)) and str(binding).isdigit():
                        needed_ids.add(int(binding))
        if not needed_ids:
            return None

        mach_cap = 350.0
        if prog_mach:
            m_obj = db.query(Machine).filter(Machine.machine_no == prog_mach).first()
            if m_obj and m_obj.capacity_kg is not None:
                mach_cap = float(m_obj.capacity_kg)
        ctx = build_batch_context(batch_context, machine_capacity_kg=mach_cap, machine_no=prog_mach)
        f_map = load_formula_map(db, list(needed_ids))
        _, resolved_items = resolve_program_steps_for_batch(steps, f_map, ctx)
        if resolved_items:
            return json.dumps(resolved_items, ensure_ascii=False)
    except Exception:
        pass
    return None


@router.get("", include_in_schema=False)
@router.get("/")
def get_batches(
    machine_no: Optional[str] = None,
    status: Optional[str] = None,
    limit_completed: int = 200,
    db: Session = Depends(get_db)
):
    """
    Mengambil seluruh daftar batch dalam antrean perencanaan OrgaTEX
    langsung dari Database (PostgreSQL pt_smm_jetflow.public / SQLite lokal).
    Membatasi riwayat COMPLETED default 200 terbaru agar respons tetap cepat.
    """
    query = db.query(BatchHeader)
    if machine_no and machine_no != "SEMUA":
        query = query.filter(BatchHeader.machine_no == machine_no.upper())
    if status and status != "SEMUA":
        st_up = status.upper()
        query = query.filter(BatchHeader.status == st_up)
        if st_up == "COMPLETED":
            batch_records = (
                query.order_by(BatchHeader.completed_at.desc().nullslast(), BatchHeader.id.desc())
                .limit(max(1, min(1000, limit_completed)))
                .all()
            )
            return [_batch_to_dict(b) for b in batch_records]

    # Urutkan berdasarkan position lalu created_at descending
    active_records = (
        query.filter(func.upper(BatchHeader.status) != "COMPLETED")
        .order_by(BatchHeader.position.asc(), BatchHeader.created_at.desc())
        .all()
    )
    completed_records = []
    if (not status or status == "SEMUA") and limit_completed > 0:
        cq = db.query(BatchHeader).filter(func.upper(BatchHeader.status) == "COMPLETED")
        if machine_no and machine_no != "SEMUA":
            cq = cq.filter(BatchHeader.machine_no == machine_no.upper())
        completed_records = (
            cq.order_by(BatchHeader.completed_at.desc().nullslast(), BatchHeader.id.desc())
            .limit(max(1, min(1000, limit_completed)))
            .all()
        )
    return [_batch_to_dict(b) for b in active_records] + [_batch_to_dict(b) for b in completed_records]

@router.get("/typeconf-functions")
def get_typeconf_functions():
    """Mengambil kamus 105 fungsi Secom 777 hasil ekstraksi TYPECONF.CNF."""
    if os.path.exists(TYPECONF_PATH):
        try:
            with open(TYPECONF_PATH, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return {"functions": {}, "parameters": {}}


@router.get("/batch/{batch_id}")
def get_batch_detail(batch_id: str, db: Session = Depends(get_db)):
    """Mengambil detail satu batch berdasarkan id, batch_ref_no, atau batch_no."""
    target = _find_batch(db, batch_id)
    if not target:
        raise HTTPException(status_code=404, detail=f"Batch '{batch_id}' tidak ditemukan.")
    return _batch_to_dict(target)

@router.post("", include_in_schema=False)
@router.post("/")
def create_batch(req: CreateBatchRequest, db: Session = Depends(get_db)):
    """
    Menambahkan batch baru ke antrean mesin pada database.
    Otomatis menghasilkan 6-digit referensi OrgaTEX unik dan menentukan posisi antrean.
    """
    mach = req.machine_no.strip().upper()

    # Pastikan mesin terdaftar di database machines
    machine_obj = db.query(Machine).filter(Machine.machine_no == mach).first()
    if not machine_obj:
        # Auto-create entry for new machine if not yet created
        is_797 = mach in ("DA01", "M_95") or "797" in mach
        machine_obj = Machine(
            machine_no=mach,
            display_name=f"SETEX 797CE Mesin {mach}" if is_797 else f"Mesin {mach}",
            ip_address="192.168.1.95" if is_797 else "172.16.110.100",
            tcp_port=50100 if is_797 else 50000,
            ftp_port=21,
            controller_type="SETEX 797CE (Windows CE)" if is_797 else "SECOM 777 (Windows CE)",
            os_family="WindowsCE",
            group_name="Dyeing Sample / DA" if is_797 else "Dyeing Section",
            capacity_kg=req.fabric_weight_kg or 350.0,
            default_liquor_ratio=req.liquor_ratio or 8.0,
            share_folder_path="/Flashdisk/SC797CE" if is_797 else "/Storage/sc777ce",
            status="ONLINE",
            is_active=True
        )
        db.add(machine_obj)
        db.commit()

    # Tentukan 6-digit nomor referensi unik
    if req.reference_no and req.reference_no.strip():
        ref_no = req.reference_no.strip().zfill(6)
    else:
        # Ambil max reference_no yang numerik dari database
        all_refs = db.query(BatchHeader.batch_ref_no).all()
        existing_numeric = [
            int(r[0]) for r in all_refs 
            if r[0] and str(r[0]).isdigit()
        ]
        max_ref = max(existing_numeric) if existing_numeric else 62343
        ref_no = str(max_ref + 1).zfill(6)

    # Cek duplikasi referensi
    existing_ref = db.query(BatchHeader).filter(BatchHeader.batch_ref_no == ref_no).first()
    if existing_ref:
        raise HTTPException(status_code=400, detail=f"Nomor Referensi {ref_no} sudah digunakan dalam antrean database.")

    # Hitung posisi antrean berikutnya untuk mesin terkait
    max_pos = db.query(func.max(BatchHeader.position)).filter(BatchHeader.machine_no == mach).scalar()
    next_position = (max_pos or 0) + 1

    total_water = (
        float(req.total_water_l)
        if req.total_water_l is not None and req.total_water_l > 0
        else round(req.fabric_weight_kg * req.liquor_ratio, 1)
    )

    color_rgb_val = req.color_rgb
    if color_rgb_val is None and req.color_hex:
        hx = req.color_hex.strip().lstrip("#")
        if len(hx) == 6:
            try:
                r_v = int(hx[0:2], 16)
                g_v = int(hx[2:4], 16)
                b_v = int(hx[4:6], 16)
                color_rgb_val = r_v | (g_v << 8) | (b_v << 16)
            except ValueError:
                color_rgb_val = None

    clean_params: Dict[str, float] = {}
    if isinstance(req.parameters, dict):
        for k, v in req.parameters.items():
            if v is None or v == "":
                continue
            try:
                slot = int(str(k).strip().lower().replace("parameter", ""))
                if 1 <= slot <= 20:
                    clean_params[str(slot)] = float(v)
            except (ValueError, TypeError):
                continue
    params_json = json.dumps(clean_params) if clean_params else None

    import_state_val = int(req.import_state) if req.import_state is not None else (4 if (req.status or "").upper() == "QUEUED" else 0)
    effective_status = "QUEUED" if (import_state_val == 4 and (req.status or "PLANNING").upper() == "PLANNING") else (req.status or "QUEUED")
    procedure_no_val = (req.procedure_no or req.recipe_name or str(req.program_no)).strip()

    # Evaluasi formula parameter step (jika program menggunakan formula fx)
    batch_ctx_in = req.dict()
    batch_ctx_in["parameters"] = clean_params
    resolved_formula_json = _resolve_batch_formulas_json(db, req.program_no, mach, batch_ctx_in)

    new_batch = BatchHeader(
        batch_ref_no=ref_no,
        batch_no=req.batch_no.strip().upper(),
        machine_no=mach,
        program_no=req.program_no,
        procedure_no=procedure_no_val,
        recipe_name=req.recipe_name,
        customer=req.customer or "-",
        article=req.article or "-",
        color_code=req.color_code or "-",
        color_name=req.color_name or "-",
        color_rgb=color_rgb_val,
        fabric_weight_kg=req.fabric_weight_kg,
        liquor_ratio=req.liquor_ratio,
        total_water_l=total_water,
        fabric_length=req.fabric_length if req.fabric_length is not None else 200.0,
        fabric_type=(req.fabric_type or "").strip().upper() or None,
        color_shade=(req.color_shade or "").strip().upper() or None,
        fabric_gsm=req.fabric_gsm,
        dye_type=(req.dye_type or "").strip().upper() or None,
        chamber_count=req.chamber_count or 1,
        redye=int(req.redye or 0),
        import_state=import_state_val,
        note1=(req.note1 or "").strip() or None,
        type_of_procedure_no=int(req.type_of_procedure_no if req.type_of_procedure_no is not None else 1),
        process_type_1=int(req.process_type_1 if req.process_type_1 is not None else 1),
        process_type_2=int(req.process_type_2 if req.process_type_2 is not None else 1),
        parameters_json=params_json,
        resolved_formula_params_json=resolved_formula_json,
        status=effective_status,
        position=next_position
    )

    db.add(new_batch)

    # Simpan juga ke antrean mesin database (MachineQueue)
    existing_mq = db.query(MachineQueue).filter(
        MachineQueue.machine_no == mach,
        MachineQueue.batch_ref_no == ref_no
    ).first()
    if not existing_mq:
        db.add(MachineQueue(
            machine_no=mach,
            batch_ref_no=ref_no,
            batch_no=req.batch_no.strip().upper(),
            program_no=req.program_no,
            recipe_name=req.recipe_name,
            customer=req.customer or "-",
            article=req.article or "-",
            color_code=req.color_code or "-",
            color_name=req.color_name or "-",
            fabric_weight_kg=req.fabric_weight_kg,
            liquor_ratio=req.liquor_ratio,
            total_water_l=total_water,
            status=effective_status,
            position=next_position
        ))

    db.commit()
    db.refresh(new_batch)

    import threading

    # Sinkronisasi planning.json backup di background thread agar respons HTTP instan (<50ms)
    all_batches = [_batch_to_dict(b) for b in db.query(BatchHeader).order_by(BatchHeader.created_at.desc()).all()]
    threading.Thread(target=_sync_planning_json, args=(all_batches,), daemon=True).start()

    # Sinkronisasi ke FTP Controller OrgaTEX (192.168.1.95) di background thread khusus mesin DA01
    if mach == "DA01" and effective_status.upper() in ("QUEUED", "RUNNING"):
        def _bg_ftp_sync():
            try:
                from ..services.ftp_sync_service import sync_single_batch_to_ftp
                sync_single_batch_to_ftp(ref_no)
            except Exception as fe:
                print(f"Warning: background FTP sync on create_batch skipped: {fe}")
        threading.Thread(target=_bg_ftp_sync, daemon=True).start()

    batch_dict = _batch_to_dict(new_batch)
    return {
        "status": "success",
        "message": f"Batch {batch_dict['batch_no']} (Ref: {ref_no}) berhasil ditambahkan ke mesin {mach} di database.",
        "batch": batch_dict
    }

@router.put("/{batch_id}")
def update_batch(batch_id: str, req: UpdateBatchStatusRequest, db: Session = Depends(get_db)):
    """Mengubah status, posisi antrean, atau mesin target batch pada database."""
    target = _find_batch(db, batch_id)
    if not target:
        raise HTTPException(status_code=404, detail=f"Batch '{batch_id}' tidak ditemukan di database.")

    current_status = (target.status or "PLANNING").strip().upper()
    if current_status in ("QUEUED", "RUNNING"):
        raise HTTPException(
            status_code=400,
            detail=f"Batch '{target.batch_no}' berstatus {current_status} (Antrian/Proses) dan tidak dapat diedit lagi. Hanya status Planning yang dapat diubah."
        )

    if req.status is not None:
        target.status = req.status
    if req.position is not None:
        target.position = req.position
    if req.machine_no is not None:
        new_mach = req.machine_no.strip().upper()
        # Ensure target machine exists
        m_obj = db.query(Machine).filter(Machine.machine_no == new_mach).first()
        if not m_obj:
            is_797 = new_mach in ("DA01", "M_95") or "797" in new_mach
            m_obj = Machine(
                machine_no=new_mach,
                display_name=f"SETEX 797CE Mesin {new_mach}" if is_797 else f"Mesin {new_mach}",
                ip_address="192.168.1.95" if is_797 else "172.16.110.100",
                controller_type="SETEX 797CE (Windows CE)" if is_797 else "SECOM 777 (Windows CE)",
                status="ONLINE",
                is_active=True
            )
            db.add(m_obj)
            db.commit()
        target.machine_no = new_mach
        # Re-evaluasi formula untuk mesin baru (kapasitas & MACHCONF.CNF mesin baru)
        target_ctx = _batch_to_dict(target)
        target.resolved_formula_params_json = _resolve_batch_formulas_json(
            db, target.program_no, new_mach, target_ctx
        )

    # Sinkronisasi ke MachineQueue di database
    mq = db.query(MachineQueue).filter(MachineQueue.batch_ref_no == target.batch_ref_no).first()
    if mq:
        if req.status is not None:
            mq.status = req.status
        if req.position is not None:
            mq.position = req.position
        if req.machine_no is not None:
            mq.machine_no = target.machine_no

    db.commit()
    db.refresh(target)

    import threading
    all_batches = [_batch_to_dict(b) for b in db.query(BatchHeader).all()]
    threading.Thread(target=_sync_planning_json, args=(all_batches,), daemon=True).start()

    return {"status": "success", "batch": _batch_to_dict(target)}

@router.get("/reminders")
def get_schedule_reminders(db: Session = Depends(get_db)):
    """Batch terjadwal yang belum jalan, dari yang terlambat sampai dua hari ke depan (untuk pengingat)."""
    until = datetime.now().astimezone() + timedelta(days=2)
    rows = (
        db.query(BatchHeader.batch_ref_no, BatchHeader.batch_no, BatchHeader.machine_no, BatchHeader.status, BatchHeader.planned_start_time)
        .filter(
            BatchHeader.planned_start_time.isnot(None),
            BatchHeader.planned_start_time < until,
            func.upper(BatchHeader.status).in_(["PLANNING", "QUEUED"]),
        )
        .order_by(BatchHeader.planned_start_time.asc())
        .limit(500)
        .all()
    )
    return [
        {
            "id": f"b-{r.batch_ref_no}",
            "batch_no": r.batch_no or r.batch_ref_no,
            "machine_no": r.machine_no,
            "status": r.status,
            "planned_start_time": r.planned_start_time.isoformat(),
        }
        for r in rows
    ]

@router.put("/{batch_id}/schedule")
def schedule_batch(batch_id: str, req: ScheduleRequest, db: Session = Depends(get_db)):
    """
    Menyimpan atau menghapus rencana mulai batch. Hanya mengubah planned_start_time di database:
    status, posisi antrean, mesin, dan berkas di controller tidak disentuh.
    """
    target = _find_batch(db, batch_id)
    if not target:
        raise HTTPException(status_code=404, detail=f"Batch '{batch_id}' tidak ditemukan di database.")
    if (target.status or "PLANNING").strip().upper() not in ("PLANNING", "QUEUED"):
        raise HTTPException(status_code=400, detail=f"Batch '{target.batch_no}' berstatus {target.status} sehingga tidak bisa dijadwalkan.")

    start = req.planned_start_time
    if start is not None and start.tzinfo is None:
        start = start.astimezone()  # tanpa zona waktu = jam lokal server
    target.planned_start_time = start
    db.commit()
    db.refresh(target)
    return {"status": "success", "batch": _batch_to_dict(target)}

@router.delete("/{batch_id}")
def delete_batch(batch_id: str, db: Session = Depends(get_db)):
    """Menghapus batch dari database antrean."""
    target = _find_batch(db, batch_id)
    if not target:
        raise HTTPException(status_code=404, detail=f"Batch '{batch_id}' tidak ditemukan di database.")

    current_status = (target.status or "PLANNING").strip().upper()
    if current_status in ("QUEUED", "RUNNING"):
        raise HTTPException(
            status_code=400,
            detail=f"Batch '{target.batch_no}' berstatus {current_status} (Antrian/Proses) dan tidak dapat dihapus. Hanya status Planning yang dapat dihapus."
        )

    b_info = f"{target.batch_no} (Ref: {target.batch_ref_no})"
    b_ref = target.batch_ref_no
    b_no = target.batch_no
    db.delete(target)
    
    # Hapus juga dari MachineQueue di database
    db.query(MachineQueue).filter(
        (MachineQueue.batch_ref_no == b_ref) | (MachineQueue.batch_no == b_no)
    ).delete()
    db.commit()

    import threading
    all_batches = [_batch_to_dict(b) for b in db.query(BatchHeader).all()]
    threading.Thread(target=_sync_planning_json, args=(all_batches,), daemon=True).start()

    return {"status": "success", "message": f"Batch {b_info} telah berhasil dihapus dari database."}

@router.post("/reorder", include_in_schema=False)
@router.post("/reorder/")
def reorder_machine_queue(req: ReorderRequest, db: Session = Depends(get_db)):
    """Mengatur ulang posisi urutan (1, 2, 3...) untuk satu mesin tertentu di database."""
    mach = req.machine_no.upper()

    for idx, b_id in enumerate(req.ordered_ids, start=1):
        target = _find_batch(db, b_id)
        if target and target.machine_no == mach:
            target.position = idx
            mq = db.query(MachineQueue).filter(
                MachineQueue.machine_no == mach,
                MachineQueue.batch_ref_no == target.batch_ref_no
            ).first()
            if mq:
                mq.position = idx

    db.commit()
    import threading
    all_batches = [_batch_to_dict(b) for b in db.query(BatchHeader).all()]
    threading.Thread(target=_sync_planning_json, args=(all_batches,), daemon=True).start()

    # Sinkronisasi antrean ke FTP Controller untuk mesin DA01 di background thread
    if mach == "DA01":
        def _bg_reorder_ftp():
            try:
                from ..services.ftp_sync_service import sync_all_batches_to_ftp
                sync_all_batches_to_ftp()
            except Exception as fe:
                print(f"Warning: background FTP sync on reorder skipped: {fe}")
        threading.Thread(target=_bg_reorder_ftp, daemon=True).start()

    return {"status": "success", "message": f"Urutan antrean mesin {mach} berhasil diperbarui di database."}

@router.get("/queue/{machine_no}")
def get_machine_queue(machine_no: str, db: Session = Depends(get_db)):
    """
    Mengambil daftar antrean aktif untuk satu mesin langsung dari database (tabel machine_queues).
    """
    mach = machine_no.upper()
    q_items = db.query(MachineQueue).filter(
        MachineQueue.machine_no == mach
    ).order_by(MachineQueue.position.asc(), MachineQueue.id.asc()).all()

    return [
        {
            "id": q.id,
            "machine_no": q.machine_no,
            "batch_ref_no": q.batch_ref_no,
            "batch_no": q.batch_no,
            "program_no": q.program_no,
            "recipe_name": q.recipe_name,
            "position": q.position,
            "status": q.status,
            "dispatched_at": q.dispatched_at.strftime("%Y-%m-%d %H:%M:%S") if q.dispatched_at else None,
            "dispatched_to_ip": q.dispatched_to_ip
        }
        for q in q_items
    ]

@router.get("/export-zip/{batch_id}")
def export_batch_zip(batch_id: str, db: Session = Depends(get_db)):
    """
    Mengunduh berkas offline ZIP paket batch OrgaTEX dari database:
      - OT/BATCH/{ref}/BATCHREF.REF (762 byte Secom biner)
      - OT/BATCH/{ref}/M_{prog:04d}.PRG (SECOM 777 process program)
      - OT/MACHINES/{machine}/BATCHES/QUEUE.BTD (Database antrean mesin)
      - planning-manifest.json
    """
    target = _find_batch(db, batch_id)
    if not target:
        raise HTTPException(status_code=404, detail=f"Batch '{batch_id}' tidak ditemukan.")

    batch_dict = _batch_to_dict(target)
    prog_no = int(target.program_no or 1)
    prg_bytes = None
    if get_compiled_prg_bytes_for_batch:
        try:
            prg_bytes = get_compiled_prg_bytes_for_batch(prog_no, batch_dict, db=db, machine_code=target.machine_no)
        except Exception:
            pass
    if not prg_bytes and get_compiled_prg_bytes:
        try:
            prg_bytes = get_compiled_prg_bytes(prog_no)
        except Exception:
            pass

    zip_bytes = generate_batch_zip(batch_dict, prg_bytes=prg_bytes, include_queue=True)
    ref = target.batch_ref_no
    lot = target.batch_no or "PLAN"
    filename = f"Batch_{ref}_{lot}.zip"

    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename={filename}"}
    )

@router.get("/export-queue-btd/{machine_no}")
def export_machine_queue_btd(machine_no: str, db: Session = Depends(get_db)):
    """
    Mengunduh langsung berkas biner QUEUE.BTD (12.288 byte) untuk satu mesin tertentu.
    """
    mach = machine_no.upper()
    batches = db.query(BatchHeader).filter(
        BatchHeader.machine_no == mach,
        BatchHeader.status.in_(["QUEUED", "RUNNING"])
    ).all()
    if not batches:
        raise HTTPException(status_code=404, detail=f"Tidak ada batch antrean aktif (QUEUED/RUNNING) untuk mesin '{mach}'.")

    batches_dicts = [_batch_to_dict(b) for b in batches]
    batches_dicts.sort(key=lambda x: (int(x.get("position", 1) or 1), str(x.get("id", ""))))

    q_records = []
    for idx, b in enumerate(batches_dicts, start=1):
        ref_no = str(b.get("reference_no", "062340")).zfill(6)
        prog_no = int(b.get("program_no", 1))
        custom_params = build_batchref_custom_params(
            fabric_weight=float(b.get("fabric_weight_kg", 350.0)),
            parameters=b.get("parameters")
        )
        custom_texts = {8: str(b["note1"])} if b.get("note1") else None
        batchref_bin = create_batchref_binary(
            reference_no=ref_no,
            machine_no=mach,
            batch_no=str(b.get("batch_no", f"LOT-{ref_no}")),
            program_no=prog_no,
            recipe_no=b.get("recipe_name", ""),
            customer=b.get("customer", ""),
            article=b.get("article", ""),
            color_code=b.get("color_code", ""),
            color_name=b.get("color_name", ""),
            fabric_weight=float(b.get("fabric_weight_kg", 350.0)),
            program_title=b.get("recipe_name", f"Prog {prog_no}"),
            custom_texts=custom_texts,
            custom_params=custom_params
        )
        q_rec = bytearray(batchref_bin[:759])
        struct.pack_into("<HH", q_rec, 755, 0, idx)
        q_records.append(bytes(q_rec))

    q_bytes = generate_queue_btd(q_records, mach)
    if not q_bytes:
        raise HTTPException(
            status_code=500,
            detail="Gagal mengompilasi berkas QUEUE.BTD dengan QueueTool.exe. Pastikan backend dijalankan di lingkungan Windows (native) karena QueueTool & BtrieveInterface.dll memerlukan subsistem Windows 32-bit."
        )

    return Response(
        content=q_bytes,
        media_type="application/octet-stream",
        headers={"Content-Disposition": f"attachment; filename=QUEUE_{mach}.BTD"}
    )

@router.get("/export-multi-zip", include_in_schema=False)
@router.get("/export-multi-zip/")
@router.post("/export-multi-zip", include_in_schema=False)
@router.post("/export-multi-zip/")
def export_multi_batches(req: Optional[MultiExportRequest] = None, db: Session = Depends(get_db)):
    """
    Mengunduh berkas offline ZIP paket multi-batch OrgaTEX:
      - OT/BATCH/{ref}/BATCHREF.REF untuk tiap batch
      - OT/BATCH/{ref}/M_{prog}.PRG untuk tiap program
      - OT/MACHINES/{machine}/BATCHES/QUEUE.BTD (antrean gabungan per mesin)
      - planning-manifest.json
    """
    all_records = db.query(BatchHeader).all()
    all_dicts = [_batch_to_dict(b) for b in all_records]

    if req and req.batch_ids:
        clean_ids = [str(x).strip() for x in req.batch_ids]
        selected = [
            b for b in all_dicts 
            if b["id"] in clean_ids or b["reference_no"] in clean_ids or str(b["db_id"]) in clean_ids
        ]
    else:
        selected = all_dicts

    if not selected:
        raise HTTPException(status_code=400, detail="Tidak ada batch yang dipilih untuk diekspor.")

    prg_map = {}
    if get_compiled_prg_bytes:
        for b in selected:
            p_no = int(b.get("program_no", 1))
            if p_no not in prg_map:
                try:
                    prg_map[p_no] = get_compiled_prg_bytes(p_no)
                except Exception:
                    pass

    zip_bytes = generate_multi_batch_zip(selected, prg_map=prg_map)
    filename = f"OrgaTEX_MultiBatch_Package_{time.strftime('%Y%m%d_%H%M%S')}.zip"

    return Response(
        content=zip_bytes,
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename={filename}"}
    )

@router.post("/dispatch", include_in_schema=False)
@router.post("/dispatch/")
def dispatch_to_machine(batch_no: str, db: Session = Depends(get_db)):
    """
    Dispatch status batch ke 'QUEUED' (Antrian) di database.
    """
    target = _find_batch(db, batch_no)
    if not target:
        raise HTTPException(status_code=404, detail=f"Batch '{batch_no}' tidak ditemukan di database.")

    target.status = "QUEUED"
    mq = db.query(MachineQueue).filter(MachineQueue.batch_ref_no == target.batch_ref_no).first()
    if mq:
        mq.status = "QUEUED"
    db.commit()

    import threading
    all_batches = [_batch_to_dict(b) for b in db.query(BatchHeader).all()]
    threading.Thread(target=_sync_planning_json, args=(all_batches,), daemon=True).start()

    # Sinkronisasi ke FTP Controller untuk mesin DA01 di background thread
    mach_code = str(target.machine_no or "DA01").strip().upper()
    if mach_code == "DA01":
        ref_to_sync = str(target.batch_ref_no).strip().zfill(6)
        def _bg_dispatch_ftp():
            try:
                from ..services.ftp_sync_service import sync_single_batch_to_ftp
                sync_single_batch_to_ftp(ref_to_sync)
            except Exception as fe:
                print(f"Warning: background FTP sync on dispatch skipped: {fe}")
        threading.Thread(target=_bg_dispatch_ftp, daemon=True).start()

    b_dict = _batch_to_dict(target)
    return {
        "status": "dispatched_virtual",
        "write_mode": "DATABASE_MANAGED",
        "message": f"Status Batch {b_dict['batch_no']} (Ref: {b_dict['reference_no']}) diubah ke 'QUEUED' (Antrian).",
        "batch": b_dict
    }
