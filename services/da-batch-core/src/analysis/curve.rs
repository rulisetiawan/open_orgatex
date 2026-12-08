use crate::domain::{CyclicRecord, PayloadJsonSummary, RawBatchData};
use std::collections::BTreeMap;

pub fn build_effective_curve(
    raw: &RawBatchData,
    payload_sum: &PayloadJsonSummary,
) -> (String, Vec<CyclicRecord>) {
    if !raw.telemetry_samples.is_empty() {
        let points = from_telemetry(raw, payload_sum);
        if !points.is_empty() {
            return ("pt_smm_scada.telemetry_sample".to_string(), points);
        }
    }

    if !raw.cyclic_records.is_empty() {
        return (
            "datalog_cyclic_records".to_string(),
            raw.cyclic_records.clone(),
        );
    }

    if raw.iw_records.is_empty() {
        return ("none".to_string(), Vec::new());
    }

    ("datalog_iw_records".to_string(), from_iw_records(raw))
}

fn from_telemetry(raw: &RawBatchData, payload_sum: &PayloadJsonSummary) -> Vec<CyclicRecord> {
    let mut step_sv_map: BTreeMap<i32, f64> = BTreeMap::new();
    for s in &payload_sum.program_steps_preview {
        if let Some(sv) = s.target_temp_c {
            step_sv_map.insert(s.step_no as i32, sv);
        }
    }

    struct TelemetryBucket {
        ts: chrono::DateTime<chrono::Utc>,
        step_no: Option<i32>,
        pv: Option<f64>,
        sv: Option<f64>,
        pump_speed: Option<f64>,
    }

    let mut map: BTreeMap<i64, TelemetryBucket> = BTreeMap::new();
    for sample in &raw.telemetry_samples {
        let sec = sample.source_ts.timestamp();
        let entry = map.entry(sec).or_insert_with(|| TelemetryBucket {
            ts: sample.source_ts,
            step_no: None,
            pv: None,
            sv: None,
            pump_speed: None,
        });
        let upper = sample.tag_code.to_uppercase();
        if upper.ends_with("MAIN_TANK.TEMPERATURE_PV") {
            entry.pv = sample.value_number;
        } else if upper.ends_with("MAIN_TANK.TEMPERATURE_SV") {
            entry.sv = sample.value_number;
        } else if upper.ends_with("PROCESS.STEP_CODE")
            || upper.ends_with("MACHINE.PROCESS_STEP_CODE")
        {
            if let Some(v) = sample.value_number {
                entry.step_no = Some(v.round() as i32);
            }
        } else if upper.ends_with("MAIN_MOTOR.SPEED_PV") {
            entry.pump_speed = sample.value_number;
        }
    }

    let mut last_step: Option<i32> = None;
    let mut points = Vec::new();
    for b in map.into_values() {
        if b.step_no.is_some() {
            last_step = b.step_no;
        }
        if b.pv.is_none() {
            continue;
        }
        let effective_step = b.step_no.or(last_step);
        let effective_sp = b
            .sv
            .or_else(|| effective_step.and_then(|st| step_sv_map.get(&st).copied()));

        points.push(CyclicRecord {
            log_timestamp: b.ts,
            machine_no: raw.process_run.as_ref().map(|r| r.asset_id.clone()),
            batch_ref_no: raw.process_run.as_ref().and_then(|r| r.batch_ref.clone()),
            step_no: effective_step,
            temp_pv: b.pv,
            temp_sp: effective_sp,
            temp_pt100_t2: None,
            pump_speed_percent: b.pump_speed,
            reel_speed_mpm: None,
            vessel_pressure_bar: None,
        });
    }

    points
}

fn from_iw_records(raw: &RawBatchData) -> Vec<CyclicRecord> {
    struct Bucket {
        ts: chrono::DateTime<chrono::Utc>,
        step_no: Option<i32>,
        pv: Option<f64>,
        sv: Option<f64>,
    }

    let mut map: BTreeMap<i64, Bucket> = BTreeMap::new();
    for r in &raw.iw_records {
        let sec = r.time.timestamp();
        let entry = map.entry(sec).or_insert_with(|| Bucket {
            ts: r.time,
            step_no: r.step_no,
            pv: None,
            sv: None,
        });
        if entry.step_no.is_none() {
            entry.step_no = r.step_no;
        }
        let upper = r.tag_name.to_uppercase();
        if upper.ends_with("TEMPERATURE_PV") {
            entry.pv = r.value;
        } else if upper.ends_with("TEMPERATURE_SV") {
            entry.sv = r.value;
        }
    }

    let mut last_sv: Option<f64> = None;
    map.into_values()
        .map(|b| {
            if b.sv.is_some() {
                last_sv = b.sv;
            }
            CyclicRecord {
                log_timestamp: b.ts,
                machine_no: None,
                batch_ref_no: None,
                step_no: b.step_no,
                temp_pv: b.pv,
                temp_sp: b.sv.or(last_sv),
                temp_pt100_t2: None,
                pump_speed_percent: None,
                reel_speed_mpm: None,
                vessel_pressure_bar: None,
            }
        })
        .collect()
}
