"""Endpoint pengelolaan jembatan Orgatex -> Dashboard DA."""

import asyncio
from typing import Any, Dict, List

from fastapi import APIRouter

from ..services.da_bridge_service import BridgeConfig, DABridgeService, load_asset_overrides, map_machine_to_asset
from .. import database
from ..models.schema_pg import Machine

router = APIRouter(prefix="/api/da-bridge", tags=["Integrasi Dashboard DA"])


@router.get("/status")
def bridge_status() -> Dict[str, Any]:
    """Konfigurasi aktif, hasil push terakhir, dan jumlah batch/run yang dilacak."""
    return DABridgeService.status()


@router.get("/preview")
def bridge_preview() -> Dict[str, Any]:
    """Payload yang akan dikirim ke DA pada siklus berikutnya, tanpa mengirimnya."""
    return DABridgeService.preview()


@router.get("/mapping")
def bridge_mapping() -> List[Dict[str, Any]]:
    """Pemetaan nomor mesin Orgatex ke asset_id Dashboard DA."""
    overrides = load_asset_overrides(BridgeConfig().map_path)
    for db in database.get_db():
        machines = db.query(Machine).order_by(Machine.machine_no).all()
        return [{"machine_no": m.machine_no, "asset_id": map_machine_to_asset(m.machine_no, overrides),
                 "sumber": "override" if m.machine_no.upper() in overrides else "otomatis"} for m in machines]
    return []


@router.post("/push")
async def bridge_push_now() -> Dict[str, Any]:
    """Menjalankan satu siklus push sekarang juga."""
    return await asyncio.to_thread(DABridgeService.run_once)
