"""
Verification test for External Non-Dyeing Process Planning API:
- GET /api/v1/thirdparty/processes
- POST /api/v1/thirdparty/process-plans/import (single/bulk, machine auto-infer, color_rgb)
- POST /api/BatchService/ImportProcessPlans (alias)
- GET /api/v1/thirdparty/process-plans (filtering & include_done)
- PATCH /api/v1/thirdparty/process-plans/{plan_id}/status (QUEUED -> RUNNING -> DONE)
- POST /api/v1/thirdparty/process-plans/{plan_id}/move (machine move & position reorder)
- PUT /api/v1/thirdparty/process-plans/{plan_id}/schedule
- DELETE /api/v1/thirdparty/process-plans/{plan_id}
"""

import os
import sys
import tempfile

tmp_dir = tempfile.mkdtemp(prefix="otx_proc_plan_test_")
tmp_db = os.path.join(tmp_dir, "test_orgatex.db").replace("\\", "/")
os.environ["OFFLINE_MODE"] = "true"
os.environ["DATABASE_URL"] = f"sqlite:///{tmp_db}"
os.environ["ORGATEX_API_KEY"] = "test-secret-key"

sys.path.insert(0, os.path.abspath("."))

from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from open_orgatex.backend.routes.third_party_api import (
    ExternalProcessPlanItem,
    ExternalProcessPlanMoveRequest,
    ExternalProcessPlanScheduleRequest,
    ExternalProcessPlanStatusRequest,
    delete_external_process_plan,
    get_external_process_plan,
    import_process_plans,
    list_external_process_plans,
    list_external_processes,
    move_external_process_plan,
    schedule_external_process_plan,
    update_external_process_plan_extra_data,
    update_external_process_plan_status,
)
from open_orgatex.backend.models.schema_pg import Base as MainBase, Machine
from open_orgatex.backend.routes.orgatex_exact_api import otx_import_process_plans

engine = create_engine(f"sqlite:///{tmp_db}", connect_args={"check_same_thread": False})
MainBase.metadata.create_all(bind=engine)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

with TestingSessionLocal() as seed_db:
    seed_db.add_all([
        Machine(
            machine_no="CL-DPN-01",
            eng_machine_code="CLT-DPN-1",
            scada_machine_code="D01",
            display_name="Calator Depan 1",
            ip_address="0.0.0.0",
            scan_ftp=False,
            status="OFFLINE",
        ),
        Machine(
            machine_no="KL-DPN-01",
            eng_machine_code="CND-DPN-1",
            scada_machine_code="D01",
            display_name="Kalender Depan 1",
            ip_address="129.16.11.252",
            scan_ftp=False,
            status="ONLINE",
        ),
        Machine(
            machine_no="DR-BLK-01",
            eng_machine_code="DRY-STX-2",
            scada_machine_code="S02",
            display_name="Dryer Belakang 1",
            ip_address="0.0.0.0",
            scan_ftp=False,
            status="OFFLINE",
        ),
    ])
    seed_db.commit()


def run_tests():
    with TestingSessionLocal() as db:
        # 1. Master proses & mesin selain celup (diperkaya eng_machine_code & scada_machine_code)
        proc_resp = list_external_processes(db=db)
        assert proc_resp["count"] == 7, f"Expected 7 processes, got {proc_resp['count']}"
        keys = {p["key"] for p in proc_resp["processes"]}
        assert keys == {"calator", "dryer", "continuous", "setting", "kalender", "finishing", "inspecting"}
        cal = next(p for p in proc_resp["processes"] if p["key"] == "calator")
        cl1 = next(m for m in cal["machines"] if m["machine_no"] == "CL-DPN-01")
        assert cl1["eng_machine_code"] == "CLT-DPN-1" and cl1["scada_machine_code"] == "D01"
        # 2. Bulk import (1 queued with inferred process, 1 planning with COLORREF, 1 invalid machine)
        items = [
            ExternalProcessPlanItem(
                machine_no="CL-DPN-01",
                batch_no="DL-2026-001",
                customer="PT. ARTA PERMAI",
                article="CM 30S RIB",
                color_name="UNGU TUA",
                color_hex="#800080",
                fabric_weight_kg=350.5,
                fabric_length_m=200.0,
                planned_start_time="2026-12-22T10:00:00+07:00",
                note="Dari TD12",
                speed_mpm=28.5,
                operator="Budi",
                extra_data={"temp_c": 160, "tags": ["urgent"]},
            ),
            ExternalProcessPlanItem(
                process="dryer",
                batch_no="DL-2026-002",
                customer="PT. SINAR JAYA",
                color_rgb=255,  # pure red -> #FF0000
                fabric_weight_kg=200.0,
            ),
            ExternalProcessPlanItem(
                process="calator",
                machine_no="DR-BLK-01",  # mismatch: dryer machine for calator
                batch_no="DL-2026-ERR",
            ),
        ]
        res = import_process_plans(payload=items, db=db)
        assert res["status"] == "partial_success", res
        assert res["total_received"] == 3
        assert res["total_imported"] == 2
        assert res["total_failed"] == 1

        p1, p2 = res["imported"]
        assert p1["process"] == "calator" and p1["machine_no"] == "CL-DPN-01" and p1["status"] == "QUEUED"
        assert p1["color_hex"] == "#800080" and p1["position"] == 1
        assert p1["extra_data"] == {"speed_mpm": 28.5, "operator": "Budi", "temp_c": 160, "tags": ["urgent"]}
        assert p2["process"] == "dryer" and p2["machine_no"] is None and p2["status"] == "PLANNING"
        assert p2["color_hex"] == "#FF0000"
        assert p2["extra_data"] == {}

        # 3. Duplicate active rejection
        dup_res = import_process_plans(
            payload=ExternalProcessPlanItem(process="calator", batch_no="DL-2026-001"),
            db=db,
        )
        assert dup_res["status"] == "failed" and dup_res["total_failed"] == 1

        # 4. Alias endpoint (BatchService/ImportProcessPlans)
        alias_res = otx_import_process_plans(
            payload=ExternalProcessPlanItem(
                machine_no="CL-DPN-01",
                batch_no="DL-2026-003",
                fabric_weight_kg=120.0,
            ),
            db=db,
        )
        assert alias_res["status"] == "success" and alias_res["total_imported"] == 1
        p3 = alias_res["imported"][0]
        assert p3["position"] == 2

        # 5. Move & reorder
        moved = move_external_process_plan(
            plan_id=p3["id"],
            req=ExternalProcessPlanMoveRequest(machine_no="CL-DPN-01", position=1),
            db=db,
        )
        assert moved["position"] == 1

        # 6. Schedule update & clear
        sched = schedule_external_process_plan(
            plan_id=p2["id"],
            req=ExternalProcessPlanScheduleRequest(planned_start_time="2026-12-23T08:00:00+07:00"),
            db=db,
        )
        assert sched["planned_start_time"] is not None
        sched_cleared = schedule_external_process_plan(
            plan_id=p2["id"],
            req=ExternalProcessPlanScheduleRequest(planned_start_time=None),
            db=db,
        )
        assert sched_cleared["planned_start_time"] is None

        # 7. Status transitions: QUEUED -> RUNNING -> DONE
        running = update_external_process_plan_status(
            plan_id=p3["id"],
            req=ExternalProcessPlanStatusRequest(status="RUNNING"),
            db=db,
        )
        assert running["status"] == "RUNNING" and running["started_at"] is not None

        # Cannot delete RUNNING
        try:
            delete_external_process_plan(plan_id=p3["id"], db=db)
            raise AssertionError("Expected 409 when deleting RUNNING plan")
        except HTTPException as exc:
            assert exc.status_code == 409

        # Cannot start second batch on same machine
        try:
            update_external_process_plan_status(
                plan_id=p1["id"],
                req=ExternalProcessPlanStatusRequest(status="RUNNING"),
                db=db,
            )
            raise AssertionError("Expected 409 when machine already RUNNING")
        except HTTPException as exc:
            assert exc.status_code == 409

        done = update_external_process_plan_status(
            plan_id=p3["id"],
            req=ExternalProcessPlanStatusRequest(status="DONE"),
            db=db,
        )
        assert done["status"] == "DONE" and done["finished_at"] is not None

        # 8. List filtering
        active_list = list_external_process_plans(process="calator", status_filter=None, batch_no=None, limit=100, offset=0, db=db)
        assert active_list["total"] == 1 and active_list["plans"][0]["batch_no"] == "DL-2026-001"
        all_list = list_external_process_plans(process="calator", status_filter=None, batch_no=None, include_done=True, limit=100, offset=0, db=db)
        assert all_list["total"] == 2

        # 9. Dynamic JSON merge & replace
        merged = update_external_process_plan_extra_data(
            plan_id=p1["id"],
            payload={"shift": "B", "operator": None},
            replace=False,
            db=db,
        )
        assert merged["extra_data"] == {"speed_mpm": 28.5, "temp_c": 160, "tags": ["urgent"], "shift": "B"}
        replaced = update_external_process_plan_extra_data(
            plan_id=p1["id"],
            payload={"only": "new"},
            replace=True,
            db=db,
        )
        assert replaced["extra_data"] == {"only": "new"}

        # 9b. Mapping via eng_machine_code & scada_machine_code (alias `machine`)
        eng_res = import_process_plans(
            payload=ExternalProcessPlanItem(machine="CLT-DPN-1", batch_no="DL-ENG-001"),
            db=db,
        )
        assert eng_res["status"] == "success"
        assert eng_res["imported"][0]["machine_no"] == "CL-DPN-01"
        assert eng_res["imported"][0]["process"] == "calator"

        scada_res = import_process_plans(
            payload=ExternalProcessPlanItem(process="kalender", machine="D01", batch_no="DL-SCADA-001"),
            db=db,
        )
        assert scada_res["status"] == "success"
        assert scada_res["imported"][0]["machine_no"] == "KL-DPN-01"
        assert scada_res["imported"][0]["process"] == "kalender"

        ambig_res = import_process_plans(
            payload=ExternalProcessPlanItem(machine="D01", batch_no="DL-AMBIG-001"),
            db=db,
        )
        assert ambig_res["status"] == "failed" and "lebih dari satu mesin" in ambig_res["errors"][0]["error"]

        # 10. Detail & Delete
        detail = get_external_process_plan(plan_id=p2["id"], db=db)
        assert detail["batch_no"] == "DL-2026-002"
        deleted = delete_external_process_plan(plan_id=p2["id"], db=db)
        assert deleted["status"] == "deleted"

    print("ALL TESTS PASSED!")


if __name__ == "__main__":
    run_tests()
