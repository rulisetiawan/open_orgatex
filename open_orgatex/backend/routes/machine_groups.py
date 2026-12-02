"""
Machine Groups CRUD Route (/api/machine-groups)
Manages MachineGroup definitions and keeps Machine.group_name & FormulaMachineGroup synchronized.
"""

from typing import List, Optional, Dict, Any
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session, selectinload

from ..database import get_db
from ..models.schema_pg import Machine, MachineGroup, ParameterFormula, FormulaMachineGroup
from ..services.machine_config_service import get_machine_config_summary

router = APIRouter(prefix="/api/machine-groups", tags=["Machine Groups"])


class MachineGroupCreateIn(BaseModel):
    name: str
    description: Optional[str] = None
    color: Optional[str] = "#3C50E0"
    machine_nos: Optional[List[str]] = None


class MachineGroupUpdateIn(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    color: Optional[str] = None
    is_active: Optional[bool] = None
    machine_nos: Optional[List[str]] = None


def _sync_groups_from_machines(db: Session) -> None:
    """Ensure every distinct non-empty Machine.group_name exists in machine_groups table."""
    existing = {g.name for g in db.query(MachineGroup).all()}
    distinct_names = (
        db.query(Machine.group_name)
        .filter(Machine.group_name.isnot(None))
        .distinct()
        .all()
    )
    added = False
    for (raw_name,) in distinct_names:
        clean = (raw_name or "").strip()
        if clean and clean not in existing:
            db.add(MachineGroup(name=clean, description="Auto-synced dari konfigurasi mesin"))
            existing.add(clean)
            added = True
    if added:
        try:
            db.commit()
        except Exception:
            db.rollback()


@router.get("")
@router.get("/")
def list_machine_groups(db: Session = Depends(get_db)):
    _sync_groups_from_machines(db)

    groups = db.query(MachineGroup).order_by(MachineGroup.name.asc()).all()
    machines = db.query(Machine).order_by(Machine.machine_no.asc()).all()
    formulas = (
        db.query(ParameterFormula)
        .options(selectinload(ParameterFormula.machine_groups))
        .filter(ParameterFormula.is_active == True)  # noqa: E712
        .all()
    )

    machines_by_group: Dict[str, List[Dict[str, Any]]] = {}
    for m in machines:
        g_name = (m.group_name or "Dyeing Section").strip()
        cfg = get_machine_config_summary(m.machine_no)
        machines_by_group.setdefault(g_name, []).append({
            "machine_no": m.machine_no,
            "display_name": m.display_name,
            "controller_type": m.controller_type or "",
            "ip_address": m.ip_address,
            "capacity_kg": float(m.capacity_kg) if m.capacity_kg is not None else 350.0,
            "is_active": bool(m.is_active),
            "has_machconf": bool(cfg.get("has_machconf", False)),
        })

    formula_count_by_group: Dict[str, int] = {}
    for f in formulas:
        if f.apply_all_groups:
            for g in groups:
                formula_count_by_group[g.name] = formula_count_by_group.get(g.name, 0) + 1
        else:
            for mg in (f.machine_groups or []):
                gn = mg.machine_group_name
                formula_count_by_group[gn] = formula_count_by_group.get(gn, 0) + 1

    result = []
    for g in groups:
        members = machines_by_group.get(g.name, [])
        result.append({
            "id": g.id,
            "name": g.name,
            "description": g.description or "",
            "color": g.color or "#3C50E0",
            "is_active": bool(g.is_active),
            "machine_count": len(members),
            "machconf_count": sum(1 for m in members if m["has_machconf"]),
            "formula_count": formula_count_by_group.get(g.name, 0),
            "machines": members,
        })
    return {"groups": result}


@router.post("")
@router.post("/")
def create_machine_group(payload: MachineGroupCreateIn, db: Session = Depends(get_db)):
    clean_name = (payload.name or "").strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Nama grup mesin wajib diisi.")
    existing = db.query(MachineGroup).filter(MachineGroup.name == clean_name).first()
    if existing:
        raise HTTPException(status_code=409, detail=f"Grup mesin '{clean_name}' sudah ada.")

    grp = MachineGroup(
        name=clean_name,
        description=(payload.description or "").strip() or None,
        color=(payload.color or "#3C50E0").strip(),
    )
    db.add(grp)

    if payload.machine_nos:
        clean_nos = {str(m).strip().upper() for m in payload.machine_nos if str(m).strip()}
        if clean_nos:
            db.query(Machine).filter(Machine.machine_no.in_(clean_nos)).update(
                {Machine.group_name: clean_name}, synchronize_session=False
            )

    db.commit()
    db.refresh(grp)
    return {"status": "ok", "id": grp.id, "name": grp.name}


@router.put("/{group_id}")
def update_machine_group(group_id: int, payload: MachineGroupUpdateIn, db: Session = Depends(get_db)):
    grp = db.query(MachineGroup).filter(MachineGroup.id == group_id).first()
    if not grp:
        raise HTTPException(status_code=404, detail="Grup mesin tidak ditemukan.")

    old_name = grp.name
    new_name = (payload.name or "").strip() if payload.name is not None else old_name
    if not new_name:
        raise HTTPException(status_code=400, detail="Nama grup mesin tidak boleh kosong.")

    if new_name != old_name:
        dup = db.query(MachineGroup).filter(MachineGroup.name == new_name, MachineGroup.id != group_id).first()
        if dup:
            raise HTTPException(status_code=409, detail=f"Grup mesin '{new_name}' sudah ada.")
        grp.name = new_name
        db.query(Machine).filter(Machine.group_name == old_name).update(
            {Machine.group_name: new_name}, synchronize_session=False
        )
        db.query(FormulaMachineGroup).filter(FormulaMachineGroup.machine_group_name == old_name).update(
            {FormulaMachineGroup.machine_group_name: new_name}, synchronize_session=False
        )

    if payload.description is not None:
        grp.description = payload.description.strip() or None
    if payload.color is not None:
        grp.color = payload.color.strip() or "#3C50E0"
    if payload.is_active is not None:
        grp.is_active = bool(payload.is_active)

    if payload.machine_nos is not None:
        target_nos = {str(m).strip().upper() for m in payload.machine_nos if str(m).strip()}
        # Unassign machines currently in this group that are no longer selected
        current_members = db.query(Machine).filter(Machine.group_name == grp.name).all()
        for m in current_members:
            if m.machine_no.upper() not in target_nos:
                m.group_name = "Dyeing Section"
        # Assign selected machines to this group
        if target_nos:
            db.query(Machine).filter(Machine.machine_no.in_(target_nos)).update(
                {Machine.group_name: grp.name}, synchronize_session=False
            )

    db.commit()
    db.refresh(grp)
    return {"status": "ok", "id": grp.id, "name": grp.name}


@router.delete("/{group_id}")
def delete_machine_group(group_id: int, db: Session = Depends(get_db)):
    grp = db.query(MachineGroup).filter(MachineGroup.id == group_id).first()
    if not grp:
        raise HTTPException(status_code=404, detail="Grup mesin tidak ditemukan.")

    db.query(Machine).filter(Machine.group_name == grp.name).update(
        {Machine.group_name: "Dyeing Section"}, synchronize_session=False
    )
    db.query(FormulaMachineGroup).filter(FormulaMachineGroup.machine_group_name == grp.name).delete(
        synchronize_session=False
    )
    db.delete(grp)
    db.commit()
    return {"status": "ok", "deleted_id": group_id}
