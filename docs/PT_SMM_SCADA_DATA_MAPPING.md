# Dokumentasi Alur & Mapping Data ke `pt_smm_scada`

Dokumen ini mencatat seluruh data yang dikirim ke database **`pt_smm_scada`** beserta sumber aslinya (controller/file, service pengirim, topic EMQX, dan tabel tujuan).

> **Syarat Umum:** Penulisan ke `pt_smm_scada` oleh `da-db-writer` hanya berjalan jika `asset_id` mesin sudah terdaftar di tabel `pt_smm_scada.asset` (`isKnownScadaAsset`).

---

## 1. Arsitektur Alur Data

```mermaid
flowchart LR
    PLC["SETEX Controller (TCP 50000 & FTP 21)"]
    SC["da-setex-collector (Go)"]
    BW["da-batch-worker (Python)"]
    EMQX["EMQX Broker (smm/jetflow/{asset_id}/*)"]
    DBW["da-db-writer (Go)"]
    SCADA[("PostgreSQL: pt_smm_scada")]

    PLC -->|"TCP Object 1025 (IW)"| SC
    PLC -->|"FTP: STATUS.ACT, ALARM.ACT, .PRG, PR*.LOG, ALARMS.LOG, EVENTS.LOG"| BW
    SC -->|"telemetry"| EMQX
    BW -->|"status, batch_program, batch_curve, alarms, events"| EMQX
    EMQX --> DBW
    DBW --> SCADA
```

---

## 2. Daftar Tabel Tujuan di `pt_smm_scada` & Sumbernya

### A. `tag_definition`, `tag_latest`, dan `telemetry_sample`
- **`tag_definition`**: Master daftar tag per `asset_id`.
- **`tag_latest`**: Nilai terakhir (*live snapshot*) per tag.
- **`telemetry_sample`**: Riwayat time-series per tag (`asset_id`, `tag_code`, `source_ts`, `value_number`), dengan unique index `uq_telemetry_sample_asset_tag_ts (asset_id, tag_code, source_ts)` untuk mencegah duplikasi.

| Tag Code (`SMM.{ASSET_ID}.*`) | Role | Sumber Service | Sumber Asli di Controller / File | Topic EMQX | Tabel Tujuan di `pt_smm_scada` |
|---|---|---|---|---|---|
| `MAIN_TANK.TEMPERATURE_PV` | `PV` | `da-setex-collector` | TCP Object 1025 (IW) | `telemetry` | `tag_definition`, `tag_latest`, `telemetry_sample` |
| `MAIN_TANK.LEVEL_PV` | `PV` | `da-setex-collector` | TCP Object 1025 (IW) | `telemetry` | `tag_definition`, `tag_latest`, `telemetry_sample` |
| `MAIN_TANK.QUANTITY_L_PV` | `PV` | `da-setex-collector` | TCP Object 1025 (IW) | `telemetry` | `tag_definition`, `tag_latest`, `telemetry_sample` |
| `MAIN_TANK.CONDUCTIVITY_PV` | `PV` | `da-setex-collector` | TCP Object 1025 (IW) | `telemetry` | `tag_definition`, `tag_latest`, `telemetry_sample` |
| `MAIN_MOTOR.SPEED_PV` | `PV` | `da-setex-collector` | TCP Object 1025 (IW) | `telemetry` | `tag_definition`, `tag_latest`, `telemetry_sample` |
| `SERVICE_TANK.TEMPERATURE_PV`, `.LEVEL_PV`, `.LEVEL_L_PV` | `PV` | `da-setex-collector` | TCP Object 1025 (IW) | `telemetry` | `tag_definition`, `tag_latest`, `telemetry_sample` |
| `DOSING_TANK_01.TEMPERATURE_PV`, `.LEVEL_PV`, `.LEVEL_L_PV` | `PV` | `da-setex-collector` | TCP Object 1025 (IW) | `telemetry` | `tag_definition`, `tag_latest`, `telemetry_sample` |
| `DOSING_TANK_02.TEMPERATURE_PV`, `.LEVEL_PV`, `.LEVEL_L_PV` | `PV` | `da-setex-collector` | TCP Object 1025 (IW) | `telemetry` | `tag_definition`, `tag_latest`, `telemetry_sample` |
| `ADDITION_TANK.TEMPERATURE_PV` *(alias `DOSING_TANK_01`)*, `.LEVEL_PV`, `.LEVEL_L_PV` | `PV` | `da-setex-collector` | TCP Object 1025 (IW) | `telemetry` | `tag_definition`, `tag_latest`, `telemetry_sample` |
| `WATER_INLET.FLOW_PV`, `.COUNTER_PV` | `PV` / `TOTALIZER` | `da-setex-collector` | TCP Object 1025 (IW) | `telemetry` | `tag_definition`, `tag_latest`, `telemetry_sample` |
| `MACHINE.PROCESS_STEP_CODE`, `PROCESS.STEP_CODE` | `PV` | `da-batch-worker` | FTP `STATUS.ACT` | `status` | `tag_definition`, `tag_latest`, `telemetry_sample` |
| `MACHINE.RUN_ST`, `PAUSE_ST`, `PROGRAM_END_ST` | `ST` | `da-batch-worker` | FTP `STATUS.ACT` | `status` | `tag_definition`, `tag_latest`, `telemetry_sample` |
| `MACHINE.RUN_MODE_CODE`, `MACHINE.BLOCK_STATE` | `ST` | `da-batch-worker` | FTP `STATUS.ACT` | `status` | `tag_definition`, `tag_latest`, `telemetry_sample` |
| `MACHINE.ACTIVE_FUNCTION_CODE` | `PV` | `da-batch-worker` | FTP `STATUS.ACT` | `status` | `tag_definition`, `tag_latest`, `telemetry_sample` |
| `HMI.INTERVENT_ST` | `ST` | `da-batch-worker` | FTP `STATUS.ACT` / `.PRG` | `status`, `batch_program` | `tag_definition`, `tag_latest`, `telemetry_sample` |
| `MAIN_TANK.TEMPERATURE_SV` *(Opsi B)* | `SV` | `da-batch-worker` | FTP `PR<batch>.LOG` | `batch_curve` | `tag_definition`, `telemetry_sample` |
| `MAIN_TANK.TEMPERATURE_T2_PV` *(Opsi B, jika > 0)* | `PV` | `da-batch-worker` | FTP `PR<batch>.LOG` | `batch_curve` | `tag_definition`, `telemetry_sample` |
| `CIRCULATION_PUMP.SPEED_PV` *(Opsi B)* | `PV` | `da-batch-worker` | FTP `PR<batch>.LOG` | `batch_curve` | `tag_definition`, `telemetry_sample` |
| `REEL.SPEED_PV` *(Opsi B)* | `PV` | `da-batch-worker` | FTP `PR<batch>.LOG` | `batch_curve` | `tag_definition`, `telemetry_sample` |
| `VESSEL.PRESSURE_PV` *(Opsi B)* | `PV` | `da-batch-worker` | FTP `PR<batch>.LOG` | `batch_curve` | `tag_definition`, `telemetry_sample` |

> **Catatan Opsi B untuk `batch_curve`:** `temp_pv` (`MAIN_TANK.TEMPERATURE_PV`) dan `step_no` (`PROCESS.STEP_CODE`) dari `batch_curve` **tidak** dimasukkan ke `telemetry_sample` karena sudah dikirim secara live oleh `da-setex-collector` dan `status`, sehingga tidak terjadi data bertumpuk akibat perbedaan jam controller vs jam server.

---

### B. `production_batch`, `batch_process_run`, dan `asset_snapshot`
Tabel-tabel ini menyimpan identitas batch aktif/selesai, resep program, status mesin, dan ringkasan metrik untuk dashboard.

| Tabel | Data yang Disimpan | Sumber Service | Sumber Asli | Topic EMQX |
|---|---|---|---|---|
| `production_batch` | `batch_no`, `batch_status` (`RUNNING`/`COMPLETED`), metadata kain/order (`customer`, `fabric`, `color`, `weight`, `liquor_ratio`, dll.) | `da-batch-worker` & `da-setex-collector` | `STATUS.ACT`, `.PRG`, `PR<batch>.LOG` | `status`, `batch_program`, `batch_curve`, `telemetry` |
| `batch_process_run` | `batch_no`, `batch_ref`, `recipe_code`, `run_status` (`RUNNING`/`COMPLETED`/`INCOMPLETE`), `started_at`, `ended_at`, `progress_percent`, dan `payload_json` (`program`, `program_no`, `program_code`, `program_name`, `intervent_active`, `intervention_count`, `repeated_steps`, `batch_summary` [`water_l`, `steam_kg`, `power_kwh`], `ftp_error`) | `da-batch-worker` & `da-setex-collector` | `STATUS.ACT`, `.PRG`, `PR<batch>.LOG` | `status`, `batch_program`, `batch_curve`, `telemetry` |
| `asset_snapshot` | `machine_state` (`running`/`paused`/`idle`/`ftp_unreachable`), `batch_no`, `progress_percent`, `connected`, `values_json` (diringkas dari `tag_latest` + `batch_process_run` oleh `sync_jetflow_asset_snapshot()`) | `da-db-writer` (agregasi dari `tag_latest` & `batch_process_run`) | Gabungan `telemetry`, `status`, `batch_program`, `batch_curve` | `telemetry`, `status`, `batch_program`, `batch_curve` |
| `asset` | Auto-promote `data_source` dari `'DUMMY'` → `'LIVE'` | `da-setex-collector` → `da-db-writer` | TCP Object 1025 | `telemetry` |

---

### C. `alarm_event` dan `machine_activity_event`
Tabel histori alarm dan aktivitas/intervensi operator per batch.

| Tabel | Data yang Disimpan | `alarm_source` / `source_channel` | Sumber Service | Sumber Asli | Topic EMQX |
|---|---|---|---|---|---|
| `alarm_event` | Alarm aktif, acknowledged, dan cleared (`alarm_code`, `title`, `detail`, `severity`, `occurred_at`, `cleared_at`, `batch_no`) | `SETEX_EVENTS_LOG` | `da-batch-worker` | FTP `EVENTS.LOG` | `events` |
| `alarm_event` | Alarm controller (`ALARM.ACT` / `ALARMS.LOG`) | `SETEX_ALARMS_LOG` | `da-batch-worker` | FTP `ALARM.ACT` / `ALARMS.LOG` | `alarms` |
| `alarm_event` | Alarm historis dari log batch (`PR.LOG evt=4`) | `PR_LOG` | `da-batch-worker` | FTP `PR<batch>.LOG` | `batch_program` |
| `machine_activity_event` | Event `OPERATOR_INTERVENTION` & `OPERATOR_CALL` (start/end/duration) | `SETEX_EVENTS_LOG` | `da-batch-worker` | FTP `EVENTS.LOG` | `events` |
| `machine_activity_event` | Timeline intervensi operator dari log batch (pause, step jump/skip, call-off wait, setpoint override) | `PR_LOG` | `da-batch-worker` | FTP `PR<batch>.LOG` | `batch_program` |

---

## 3. Catatan Konfigurasi yang Perlu Diingat

1. **Fitur yang sengaja dinonaktifkan di `services/da-setex-collector/config.yaml`:**
   - `enable_set_1009: false` (setpoint via TCP dimatikan → SV diambil dari `batch_curve` / `.PRG`)
   - `enable_act_1010: false` (PID loop actuals dimatikan)
   - `enable_batch_1035: false` (totalizer batch via TCP dimatikan → diambil dari `PR.LOG` `batch_summary`)
   - `enable_function_6: false` (active function via TCP dimatikan)
   - `enable_status_act: false` (FTP `STATUS.ACT` dimatikan di collector agar tidak membebani socket Windows CE → ditangani terpusat oleh `da-batch-worker`)
2. **Pemetaan File Kode Terkait:**
   - Collector TCP: `services/da-setex-collector/cmd/collector/main.go`
   - Worker FTP: `services/da-batch-worker/worker.py` & `services/da-batch-worker/reader.py`
   - Writer DB (`pt_smm_scada` & `pt_smm_jetflow`): `services/da-db-writer/internal/storage/storage.go`
   - Migrasi index `telemetry_sample`: `open_orgatex/backend/data/migrate_scada_telemetry_and_batch.sql`
