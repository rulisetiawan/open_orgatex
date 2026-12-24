"""
Planning Board untuk mesin di luar celup (calator, dryer, kalender, continuous, dst).

Hanya rencana kerja di database: tidak ada yang dikirim ke controller. Satu lot boleh punya satu
rencana di tiap proses. Mulai dan selesai ditandai operator.
"""
import json
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import Column, DateTime, Integer, MetaData, Numeric, String, Text, inspect, text
from sqlalchemy.orm import Session, declarative_base

from ..database import get_db
from ..services.process_machines import MACHINE_PROCESS, MACHINES, PROCESS_LABELS, PROCESSES

router = APIRouter(prefix="/api/process-planning", tags=["Process Planning"])

# Base sendiri: tabel baru dibuat saat rencana pertama disimpan, bukan saat aplikasi dinyalakan.
PlanBase = declarative_base(metadata=MetaData())


class ProcessPlan(PlanBase):
    __tablename__ = "process_plans"

    id = Column(Integer, primary_key=True, autoincrement=True)
    process = Column(String(30), nullable=False, index=True)
    machine_no = Column(String(50), nullable=True, index=True)  # kosong = belum dialokasikan
    status = Column(String(20), nullable=False, default="PLANNING")  # PLANNING | QUEUED | RUNNING | DONE
    position = Column(Integer, nullable=False, default=1)
    batch_no = Column(String(100), nullable=False, index=True)
    customer = Column(String(150))
    article = Column(String(255))
    color_name = Column(String(100))
    color_hex = Column(String(7))
    fabric_weight_kg = Column(Numeric(12, 2))
    fabric_length_m = Column(Numeric(12, 2))
    note = Column(Text)
    extra_data_json = Column(Text)  # JSON dinamis bebas (key-value dari sistem eksternal / UI)
    planned_start_time = Column(DateTime(timezone=True))
    started_at = Column(DateTime(timezone=True))
    finished_at = Column(DateTime(timezone=True))
    created_at = Column(DateTime(timezone=True), nullable=False)


class PlanFields(BaseModel):
    batch_no: str = Field(..., min_length=1, max_length=100)
    customer: Optional[str] = Field(None, max_length=150)
    article: Optional[str] = Field(None, max_length=255)
    color_name: Optional[str] = Field(None, max_length=100)
    color_hex: Optional[str] = Field(None, pattern=r"^#[0-9A-Fa-f]{6}$")
    fabric_weight_kg: Optional[float] = Field(None, ge=0)
    fabric_length_m: Optional[float] = Field(None, ge=0)
    note: Optional[str] = None
    extra_data: Optional[Dict[str, Any]] = None
    planned_start_time: Optional[datetime] = None


class PlanCreate(PlanFields):
    process: str


class PlanMove(BaseModel):
    machine_no: Optional[str] = None  # null = kembali ke perencanaan
    position: int = Field(1, ge=1)


class PlanSchedule(BaseModel):
    planned_start_time: Optional[datetime] = None  # null = hapus jadwal


class PlanStatus(BaseModel):
    status: str


_table_ready = False
_extra_col_ready = False


def _ensure_extra_column(db: Session) -> None:
    global _extra_col_ready
    if _extra_col_ready:
        return
    bind = db.get_bind()
    cols = {c["name"] for c in inspect(bind).get_columns(ProcessPlan.__tablename__)}
    if "extra_data_json" not in cols:
        with bind.begin() as conn:
            conn.execute(text(f"ALTER TABLE {ProcessPlan.__tablename__} ADD COLUMN extra_data_json TEXT"))
    _extra_col_ready = True


def _has_table(db: Session) -> bool:
    global _table_ready
    if not _table_ready:
        _table_ready = inspect(db.get_bind()).has_table(ProcessPlan.__tablename__)
    if _table_ready:
        _ensure_extra_column(db)
    return _table_ready


def _parse_extra_data(raw: Optional[str]) -> Dict[str, Any]:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {"value": parsed}
    except Exception:
        return {}


def _to_dict(p: ProcessPlan) -> dict:
    iso = lambda d: d.isoformat() if d else None
    num = lambda n: float(n) if n is not None else None
    machine = MACHINES.get(p.machine_no, {})
    return {
        "process_label": PROCESS_LABELS.get(p.process, p.process),
        "machine_name": machine.get("name"), "area": machine.get("area"),
        "id": p.id, "process": p.process, "machine_no": p.machine_no, "status": p.status, "position": p.position,
        "batch_no": p.batch_no, "customer": p.customer, "article": p.article,
        "color_name": p.color_name, "color_hex": p.color_hex,
        "fabric_weight_kg": num(p.fabric_weight_kg), "fabric_length_m": num(p.fabric_length_m),
        "note": p.note, "extra_data": _parse_extra_data(p.extra_data_json),
        "planned_start_time": iso(p.planned_start_time),
        "started_at": iso(p.started_at), "finished_at": iso(p.finished_at),
    }


def _get(db: Session, plan_id: int) -> ProcessPlan:
    plan = db.get(ProcessPlan, plan_id) if _has_table(db) else None
    if not plan:
        raise HTTPException(status_code=404, detail="Rencana tidak ditemukan. Muat ulang papan.")
    return plan


def _lane(db: Session, process: str, machine_no: Optional[str]) -> List[ProcessPlan]:
    """Antrean satu mesin, atau daftar perencanaan bila machine_no kosong. Yang jalan selalu paling depan."""
    rows = (
        db.query(ProcessPlan)
        .filter(
            ProcessPlan.process == process,
            ProcessPlan.machine_no == machine_no if machine_no else ProcessPlan.machine_no.is_(None),
            ProcessPlan.status != "DONE",
        )
        .order_by(ProcessPlan.position, ProcessPlan.id)
        .with_for_update()
        .all()
    )
    return sorted(rows, key=lambda p: p.status != "RUNNING")


def _renumber(rows: List[ProcessPlan]) -> None:
    for i, row in enumerate(rows, start=1):
        row.position = i


def _apply(plan: ProcessPlan, req: PlanFields) -> None:
    for key in PlanFields.model_fields:
        if key == "extra_data":
            if req.extra_data is not None:
                plan.extra_data_json = json.dumps(req.extra_data, ensure_ascii=False, default=str) if req.extra_data else None
            continue
        value = getattr(req, key)
        if isinstance(value, str):
            value = value.strip() or None
        if isinstance(value, datetime) and value.tzinfo is None:
            value = value.astimezone()
        setattr(plan, key, value)
    if not plan.batch_no:
        raise HTTPException(status_code=400, detail="Nomor batch wajib diisi.")


def _reject_duplicate(db: Session, process: str, batch_no: str, own_id: Optional[int] = None) -> None:
    twin = (
        db.query(ProcessPlan.id)
        .filter(ProcessPlan.process == process, ProcessPlan.batch_no == batch_no, ProcessPlan.status != "DONE")
        .filter(ProcessPlan.id != (own_id or 0))
        .first()
    )
    if twin:
        raise HTTPException(status_code=409, detail=f"Batch {batch_no} sudah ada di papan {PROCESS_LABELS[process]}.")


@router.get("/processes")
def list_processes():
    return PROCESSES


@router.get("")
def list_plans(process: Optional[str] = None, db: Session = Depends(get_db)):
    """Rencana yang belum selesai. Tanpa process = semua proses (untuk kalender)."""
    if not _has_table(db):
        return []
    query = db.query(ProcessPlan).filter(ProcessPlan.status != "DONE")
    if process:
        query = query.filter(ProcessPlan.process == process)
    return [_to_dict(p) for p in query.order_by(ProcessPlan.position, ProcessPlan.id).all()]


@router.get("/reminders")
def list_reminders(db: Session = Depends(get_db)):
    """Rencana terjadwal yang belum jalan, dari yang terlambat sampai dua hari ke depan."""
    if not _has_table(db):
        return []
    rows = (
        db.query(ProcessPlan)
        .filter(
            ProcessPlan.planned_start_time < datetime.now(timezone.utc) + timedelta(days=2),
            ProcessPlan.status.in_(["PLANNING", "QUEUED"]),
        )
        .order_by(ProcessPlan.planned_start_time)
        .limit(500)
        .all()
    )
    return [_to_dict(p) for p in rows]


@router.post("", status_code=201)
def create_plan(req: PlanCreate, db: Session = Depends(get_db)):
    if req.process not in PROCESS_LABELS:
        raise HTTPException(status_code=400, detail="Proses tidak dikenal.")
    if not _has_table(db):
        PlanBase.metadata.create_all(bind=db.get_bind())
    plan = ProcessPlan(process=req.process, status="PLANNING", created_at=datetime.now(timezone.utc))
    _apply(plan, req)
    _reject_duplicate(db, plan.process, plan.batch_no)
    plan.position = len(_lane(db, req.process, None)) + 1
    db.add(plan)
    db.commit()
    return _to_dict(plan)


@router.put("/{plan_id}")
def update_plan(plan_id: int, req: PlanFields, db: Session = Depends(get_db)):
    plan = _get(db, plan_id)
    _reject_duplicate(db, plan.process, req.batch_no.strip(), plan.id)
    _apply(plan, req)
    db.commit()
    return _to_dict(plan)


@router.put("/{plan_id}/move")
def move_plan(plan_id: int, req: PlanMove, db: Session = Depends(get_db)):
    plan = _get(db, plan_id)
    if plan.status not in ("PLANNING", "QUEUED"):
        raise HTTPException(status_code=409, detail=f"Batch {plan.batch_no} sedang jalan atau sudah selesai, jadi tidak bisa dipindah.")
    if req.machine_no and MACHINE_PROCESS.get(req.machine_no) != plan.process:
        raise HTTPException(status_code=400, detail=f"Mesin {req.machine_no} bukan mesin {PROCESS_LABELS[plan.process]}.")

    old_machine = plan.machine_no
    target = [p for p in _lane(db, plan.process, req.machine_no) if p.id != plan.id]
    first = sum(p.status == "RUNNING" for p in target)  # tidak boleh mendahului yang sedang jalan
    target.insert(max(first, req.position - 1), plan)
    plan.machine_no = req.machine_no or None
    plan.status = "QUEUED" if req.machine_no else "PLANNING"
    _renumber(target)
    if old_machine != plan.machine_no:
        db.flush()
        _renumber(_lane(db, plan.process, old_machine))
    db.commit()
    return _to_dict(plan)


@router.put("/{plan_id}/schedule")
def schedule_plan(plan_id: int, req: PlanSchedule, db: Session = Depends(get_db)):
    """Hanya mengubah rencana mulai; antrean dan mesin tetap."""
    plan = _get(db, plan_id)
    if plan.status not in ("PLANNING", "QUEUED"):
        raise HTTPException(status_code=409, detail=f"Batch {plan.batch_no} sedang jalan atau sudah selesai, jadi tidak bisa dijadwalkan.")
    start = req.planned_start_time
    plan.planned_start_time = start.astimezone() if start and start.tzinfo is None else start
    db.commit()
    return _to_dict(plan)


@router.put("/{plan_id}/status")
def set_status(plan_id: int, req: PlanStatus, db: Session = Depends(get_db)):
    """QUEUED -> RUNNING -> DONE, dan RUNNING -> QUEUED bila salah tandai."""
    plan = _get(db, plan_id)
    if (plan.status, req.status) not in (("QUEUED", "RUNNING"), ("RUNNING", "DONE"), ("RUNNING", "QUEUED")):
        raise HTTPException(status_code=409, detail="Status batch sudah berubah. Muat ulang papan.")
    lane = _lane(db, plan.process, plan.machine_no)
    now = datetime.now(timezone.utc)
    if req.status == "RUNNING":
        busy = next((p for p in lane if p.status == "RUNNING"), None)
        if busy:
            raise HTTPException(status_code=409, detail=f"{plan.machine_no} masih mengerjakan batch {busy.batch_no}.")
        plan.started_at = now
        lane = [plan] + [p for p in lane if p.id != plan.id]
    elif req.status == "DONE":
        plan.finished_at = now
        lane = [p for p in lane if p.id != plan.id]
    else:
        plan.started_at = None
    plan.status = req.status
    _renumber(lane)
    db.commit()
    return _to_dict(plan)


@router.delete("/{plan_id}")
def delete_plan(plan_id: int, db: Session = Depends(get_db)):
    plan = _get(db, plan_id)
    if plan.status == "RUNNING":
        raise HTTPException(status_code=409, detail=f"Batch {plan.batch_no} sedang jalan. Tandai selesai atau kembalikan ke antrean dulu.")
    process, machine_no = plan.process, plan.machine_no
    db.delete(plan)
    db.flush()
    _renumber(_lane(db, process, machine_no))
    db.commit()
    return {"status": "deleted"}
