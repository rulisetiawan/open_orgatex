import json
import logging
import re
from typing import Any, Dict, List, Optional, Union

from fastapi import APIRouter, Body, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..auth import verify_api_key
from ..database import get_db
from ..models import BatchHeader, Machine, MachineQueue, ProgramComponent, ProgramHeader

logger = logging.getLogger("da_integration_api.planning")

router = APIRouter(tags=["Batch Planning & Import"])


class OrgaTexImportBatchItem(BaseModel):
    """Payload kontrak pihak ketiga (ERP / Recipe System -> OrgaTEX Batch Planning)."""

    model_config = ConfigDict(
        extra="allow",
        json_schema_extra={
            "example": {
                "Dyelot": "DL-2026-001",
                "Customer": "PT. ARTA PERMAI",
                "Article": "CM 30S RIB",
                "ColourNo": "1650159",
                "ColourDescript": "UNGU TUA",
                "Color": 8388736,
                "Redye": 0,
                "Machine": "F016",
                "ProcedureNo": "REACTIVE COTTON 60C",
                "Weight": 350.5,
                "ImportState": 0,
                "LiquorQuantity": 2103,
                "Note1": "PAB001,PAB002,PAB003",
                "TypeOfProcedureNo": 1,
                "ProcessType1": 1,
                "ProcessType2": 1,
                "LiquorRatio": 6,
                "Length": 200,
                "Parameter11": 2,
                "Parameter15": 12.5,
                "Parameter16": 45.0,
                "Parameter17": 3.75,
                "Parameter18": 150.0,
                "Parameter20": 6,
            }
        },
    )

    Dyelot: str = Field(..., min_length=1, description="Nomor data / Dyelot batch")
    Customer: Optional[str] = Field("", description="Nama Customer")
    Article: Optional[str] = Field("", description="Jenis Kain")
    ColourNo: Optional[str] = Field("", description="No Warna")
    ColourDescript: Optional[str] = Field("", description="Nama Warna")
    Color: Optional[int] = Field(
        None,
        ge=0,
        le=0x00FFFFFF,
        description="Windows COLORREF 4-byte RGB (bit 0..7=R, 8..15=G, 16..23=B, 24..31=0)",
    )
    Redye: int = Field(0, ge=0, description="Celupan ke berapa, mulai dari 0")
    Machine: str = Field(..., min_length=1, description="Nama / Kode Mesin")
    ProcedureNo: Union[str, int] = Field(..., description="Nama atau Nomor Program Celup")
    Weight: float = Field(..., ge=0, description="Berat Order")
    ImportState: int = Field(0, description="Isi 4 jika ingin langsung di-release (QUEUED), selain itu PLANNING")
    LiquorQuantity: Optional[float] = Field(None, ge=0, description="Vlot Air (Liter)")
    Note1: Optional[str] = Field(None, description="List no data dalam 1 batch")
    TypeOfProcedureNo: int = Field(1, description="Tipe eksekusi program celup, default 1")
    ProcessType1: int = Field(1, description="Tipe Proses, default 1 (Dyeing)")
    ProcessType2: int = Field(1, description="Tipe Order, default 1")
    LiquorRatio: float = Field(6.0, ge=0, description="Liquor Ratio, default 6")
    Length: float = Field(200.0, ge=0, description="Panjang kain, default 200")
    Parameter11: Optional[float] = Field(2.0, description="Cycle Time")
    Parameter15: Optional[float] = Field(None, description="Soda Addition")
    Parameter16: Optional[float] = Field(None, description="Salt Addition")
    Parameter17: Optional[float] = Field(None, description="Dye Addition")
    Parameter18: Optional[float] = Field(None, description="Water Addition")
    Parameter20: Optional[float] = Field(6.0, description="Fabric Width")


def colorref_to_hex(color_ref: Optional[int]) -> Optional[str]:
    if color_ref is None:
        return None
    val = int(color_ref)
    if val < 0 or val > 0x00FFFFFF:
        raise ValueError(f"Invalid COLORREF value: {val}")
    r = val & 0xFF
    g = (val >> 8) & 0xFF
    b = (val >> 16) & 0xFF
    return f"#{r:02X}{g:02X}{b:02X}"


def _resolve_machine(db: Session, machine_raw: str, weight: float, liquor_ratio: float):
    clean = machine_raw.strip()
    upper = clean.upper()

    m = db.query(Machine).filter(func.upper(Machine.orgatex_id) == upper).first()
    if m:
        return m, None

    m = db.query(Machine).filter(func.upper(Machine.machine_no) == upper).first()
    if m:
        return m, None

    m = db.query(Machine).filter(func.upper(Machine.display_name) == upper).first()
    if m:
        return m, None

    is_797 = upper in ("DA01", "M_95") or "797" in upper
    new_m = Machine(
        machine_no=upper,
        orgatex_id=upper,
        display_name=clean if clean != upper else (f"SETEX 797CE Mesin {upper}" if is_797 else f"Mesin {upper}"),
        ip_address="192.168.1.95" if is_797 else "172.16.110.100",
        tcp_port=50100 if is_797 else 50000,
        ftp_port=21,
        controller_type="SETEX 797CE (Windows CE)" if is_797 else "SECOM 777 (Windows CE)",
        os_family="WindowsCE",
        group_name="Dyeing Sample / DA" if is_797 else "Dyeing Section",
        capacity_kg=weight or 350.0,
        default_liquor_ratio=liquor_ratio or 6.0,
        share_folder_path="/Flashdisk/SC797CE" if is_797 else "/Storage/sc777ce",
        status="ONLINE",
        is_active=True,
    )
    db.add(new_m)
    db.flush()
    return new_m, f"Mesin '{clean}' belum terdaftar di master, otomatis dibuat sebagai '{upper}'."


def _resolve_procedure_no(db: Session, procedure_raw: Union[str, int]):
    proc_str = str(procedure_raw).strip()
    if not proc_str:
        return 1, "", "ProcedureNo kosong, fallback ke program_no=1."

    if proc_str.isdigit():
        return int(proc_str), proc_str, None

    proc_upper = proc_str.upper()
    comp = (
        db.query(ProgramComponent)
        .filter(
            ProgramComponent.level == 1,
            (func.upper(ProgramComponent.name) == proc_upper) | (func.upper(ProgramComponent.number) == proc_upper),
        )
        .first()
    )
    if comp:
        digits = re.sub(r"\D", "", str(comp.number or ""))
        prog_no = int(digits) if digits else int(comp.id)
        return prog_no, proc_str, None

    hdr = db.query(ProgramHeader).filter(func.upper(ProgramHeader.program_name) == proc_upper).first()
    if hdr:
        return int(hdr.program_no), proc_str, None

    m = re.match(r"^(?:M_|PRG[\s_-]*)(\d{1,4})(?:\.PRG)?$", proc_upper)
    if m:
        return int(m.group(1)), proc_str, None

    return 1, proc_str, f"ProcedureNo '{proc_str}' tidak ditemukan di master program, menggunakan fallback program_no=1."


def _extract_batch_parameters(item: OrgaTexImportBatchItem) -> Dict[str, float]:
    params: Dict[str, float] = {}
    raw_dict = item.model_dump()
    for key, val in raw_dict.items():
        if val is None:
            continue
        m = re.match(r"^Parameter(\d{1,2})$", str(key), re.IGNORECASE)
        if m:
            slot = int(m.group(1))
            if 1 <= slot <= 20:
                params[str(slot)] = float(val)
    return params


def _batch_to_dict(b: BatchHeader) -> Dict[str, Any]:
    params_dict: Dict[str, Any] = {}
    if b.parameters_json:
        try:
            params_dict = json.loads(b.parameters_json)
        except Exception:
            params_dict = {}
    return {
        "batch_ref_no": b.batch_ref_no,
        "dyelot": b.batch_no,
        "redye": b.redye or 0,
        "machine_no": b.machine_no,
        "procedure_no": b.procedure_no,
        "program_no": b.program_no,
        "recipe_name": b.recipe_name,
        "customer": b.customer,
        "article": b.article,
        "color_code": b.color_code,
        "color_name": b.color_name,
        "color_rgb": b.color_rgb,
        "color_hex": colorref_to_hex(b.color_rgb) if b.color_rgb is not None else None,
        "weight": float(b.fabric_weight_kg) if b.fabric_weight_kg is not None else 0.0,
        "liquor_ratio": float(b.liquor_ratio) if b.liquor_ratio is not None else 6.0,
        "liquor_quantity": float(b.total_water_l) if b.total_water_l is not None else 0.0,
        "length": float(b.fabric_length) if b.fabric_length is not None else 200.0,
        "import_state": b.import_state or 0,
        "note1": b.note1,
        "type_of_procedure_no": b.type_of_procedure_no or 1,
        "process_type_1": b.process_type_1 or 1,
        "process_type_2": b.process_type_2 or 1,
        "parameters": params_dict,
        "status": b.status,
        "position": b.position,
        "created_at": b.created_at.isoformat() if b.created_at else None,
    }


def process_batch_import(items: List[OrgaTexImportBatchItem], db: Session) -> Dict[str, Any]:
    if not items:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Payload batch tidak boleh kosong.")

    all_refs = db.query(BatchHeader.batch_ref_no).all()
    existing_numeric = [int(r[0]) for r in all_refs if r[0] and str(r[0]).isdigit()]
    next_ref_counter = (max(existing_numeric) if existing_numeric else 62343) + 1

    imported: List[Dict[str, Any]] = []
    errors: List[Dict[str, Any]] = []

    for idx, item in enumerate(items):
        dyelot = item.Dyelot.strip()
        dyelot_upper = dyelot.upper()
        item_warnings: List[str] = []

        try:
            dup = (
                db.query(BatchHeader)
                .filter(
                    func.upper(BatchHeader.batch_no) == dyelot_upper,
                    BatchHeader.redye == item.Redye,
                    ~BatchHeader.status.in_(["FINISHED", "COMPLETED", "CANCELLED"]),
                )
                .first()
            )
            if dup:
                errors.append(
                    {
                        "index": idx,
                        "dyelot": dyelot,
                        "redye": item.Redye,
                        "error": (
                            f"Dyelot '{dyelot}' (Redye {item.Redye}) sudah terdaftar aktif "
                            f"di mesin '{dup.machine_no}' (Ref: {dup.batch_ref_no}, Status: {dup.status})."
                        ),
                    }
                )
                continue

            machine_obj, mach_warn = _resolve_machine(db, item.Machine, item.Weight, item.LiquorRatio)
            if mach_warn:
                item_warnings.append(mach_warn)
            mach_no = machine_obj.machine_no

            prog_no, proc_str, proc_warn = _resolve_procedure_no(db, item.ProcedureNo)
            if proc_warn:
                item_warnings.append(proc_warn)

            ref_no = str(next_ref_counter).zfill(6)
            next_ref_counter += 1

            batch_status = "QUEUED" if item.ImportState == 4 else "PLANNING"
            max_pos = db.query(func.max(BatchHeader.position)).filter(BatchHeader.machine_no == mach_no).scalar()
            next_position = (max_pos or 0) + 1

            total_water = (
                float(item.LiquorQuantity)
                if item.LiquorQuantity is not None
                else round(float(item.Weight) * float(item.LiquorRatio), 2)
            )
            params_dict = _extract_batch_parameters(item)
            params_json = json.dumps(params_dict) if params_dict else None
            color_hex = colorref_to_hex(item.Color) if item.Color is not None else None

            new_batch = BatchHeader(
                batch_ref_no=ref_no,
                batch_no=dyelot_upper,
                machine_no=mach_no,
                program_no=prog_no,
                procedure_no=proc_str,
                recipe_name=proc_str or f"Program {prog_no}",
                customer=(item.Customer or "-").strip() or "-",
                article=(item.Article or "-").strip() or "-",
                color_code=(item.ColourNo or "-").strip() or "-",
                color_name=(item.ColourDescript or "-").strip() or "-",
                color_rgb=item.Color,
                redye=item.Redye,
                fabric_weight_kg=item.Weight,
                liquor_ratio=item.LiquorRatio,
                total_water_l=total_water,
                fabric_length=item.Length,
                import_state=item.ImportState,
                note1=item.Note1,
                type_of_procedure_no=item.TypeOfProcedureNo,
                process_type_1=item.ProcessType1,
                process_type_2=item.ProcessType2,
                parameters_json=params_json,
                status=batch_status,
                position=next_position,
            )
            db.add(new_batch)

            if batch_status == "QUEUED":
                db.add(
                    MachineQueue(
                        machine_no=mach_no,
                        batch_ref_no=ref_no,
                        batch_no=dyelot_upper,
                        program_no=prog_no,
                        recipe_name=proc_str or f"Program {prog_no}",
                        customer=(item.Customer or "-").strip() or "-",
                        article=(item.Article or "-").strip() or "-",
                        color_code=(item.ColourNo or "-").strip() or "-",
                        color_name=(item.ColourDescript or "-").strip() or "-",
                        fabric_weight_kg=item.Weight,
                        liquor_ratio=item.LiquorRatio,
                        total_water_l=total_water,
                        status=batch_status,
                        position=next_position,
                    )
                )

            db.commit()
            db.refresh(new_batch)

            imported.append(
                {
                    "index": idx,
                    "batch_ref_no": ref_no,
                    "dyelot": dyelot_upper,
                    "redye": item.Redye,
                    "machine_no": mach_no,
                    "orgatex_id": machine_obj.orgatex_id,
                    "procedure_no": proc_str,
                    "program_no": prog_no,
                    "weight": float(item.Weight),
                    "liquor_ratio": float(item.LiquorRatio),
                    "liquor_quantity": total_water,
                    "length": float(item.Length),
                    "import_state": item.ImportState,
                    "status": batch_status,
                    "position": next_position,
                    "color_rgb": item.Color,
                    "color_hex": color_hex,
                    "note1": item.Note1,
                    "parameters": params_dict,
                    "warnings": item_warnings,
                }
            )
        except Exception as exc:
            db.rollback()
            logger.error("Error importing batch index=%s dyelot=%s: %s", idx, dyelot, exc)
            errors.append(
                {
                    "index": idx,
                    "dyelot": dyelot,
                    "redye": item.Redye,
                    "error": str(exc),
                }
            )

    overall_status = "success"
    if errors and imported:
        overall_status = "partial_success"
    elif errors and not imported:
        overall_status = "failed"

    return {
        "status": overall_status,
        "total_received": len(items),
        "total_imported": len(imported),
        "total_failed": len(errors),
        "imported": imported,
        "errors": errors,
    }


@router.post(
    "/api/v1/batches/import",
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(verify_api_key)],
)
@router.post(
    "/api/v1/thirdparty/batches/import",
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(verify_api_key)],
    include_in_schema=False,
)
@router.post(
    "/api/BatchService/ImportBatches",
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(verify_api_key)],
    include_in_schema=False,
)
def import_batches(
    payload: Union[List[OrgaTexImportBatchItem], OrgaTexImportBatchItem] = Body(...),
    db: Session = Depends(get_db),
):
    """Bulk / single import batch planning OrgaTEX."""
    items = payload if isinstance(payload, list) else [payload]
    return process_batch_import(items, db)


@router.get("/api/v1/batches", dependencies=[Depends(verify_api_key)])
def list_batches(
    machine_no: Optional[str] = Query(None),
    batch_status: Optional[str] = Query(None, alias="status"),
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
):
    q = db.query(BatchHeader)
    if machine_no:
        q = q.filter(func.upper(BatchHeader.machine_no) == machine_no.strip().upper())
    if batch_status:
        q = q.filter(func.upper(BatchHeader.status) == batch_status.strip().upper())

    total = q.count()
    rows = q.order_by(BatchHeader.created_at.desc()).offset(offset).limit(limit).all()
    return {
        "total": total,
        "limit": limit,
        "offset": offset,
        "batches": [_batch_to_dict(r) for r in rows],
    }


@router.get("/api/v1/batches/{dyelot}", dependencies=[Depends(verify_api_key)])
def get_batch_detail(dyelot: str, db: Session = Depends(get_db)):
    key = dyelot.strip().upper()
    row = (
        db.query(BatchHeader)
        .filter((func.upper(BatchHeader.batch_no) == key) | (BatchHeader.batch_ref_no == dyelot.strip()))
        .order_by(BatchHeader.created_at.desc())
        .first()
    )
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Batch '{dyelot}' tidak ditemukan.")
    return {"batch": _batch_to_dict(row)}
