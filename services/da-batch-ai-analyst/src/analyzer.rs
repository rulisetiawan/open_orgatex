use crate::db::{CyclicRecord, RawBatchData};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchAnalysisContext {
    pub batch_query: String,
    pub metadata: BatchMetadata,
    pub payload_json_summary: PayloadJsonSummary,
    pub setpoint_vs_actual: SetpointVsActualSummary,
    pub time_analysis: TimeAnalysisSummary,
    pub water_consumption: WaterConsumptionSummary,
    pub problematic_data: Vec<ProblematicComparison>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchMetadata {
    pub found_in_scada: bool,
    pub asset_id: Option<String>,
    pub batch_no: Option<String>,
    pub batch_ref: Option<String>,
    pub recipe_code: Option<String>,
    pub run_status: Option<String>,
    pub progress_percent: Option<f64>,
    pub started_at: Option<String>,
    pub ended_at: Option<String>,
    pub updated_at: Option<String>,
    pub customer: Option<String>,
    pub fabric_type: Option<String>,
    pub color_name: Option<String>,
    pub fabric_weight_kg: Option<f64>,
    pub liquor_ratio: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PayloadJsonSummary {
    pub has_payload_json: bool,
    pub program_no: Option<String>,
    pub program_name: Option<String>,
    pub program_code: Option<String>,
    pub total_steps: Option<i64>,
    pub current_step: Option<i64>,
    pub intervention_count: i64,
    pub total_step_repeats: i64,
    pub repeated_steps: Vec<Value>,
    pub setpoint_overrides_count: usize,
    pub setpoint_overrides: Vec<Value>,
    pub operator_timeline_count: usize,
    pub batch_alarms_count: usize,
    pub embedded_interventions: Vec<String>,
    #[serde(skip_serializing)]
    pub program_steps_preview: Vec<ProgramStepSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProgramStepSummary {
    pub step_no: i64,
    pub func_name: Option<String>,
    pub target_temp_c: Option<f64>,
    pub target_duration_min: Option<f64>,
    pub actual_duration_min: Option<f64>,
    pub hold_min: Option<f64>,
    pub comment: Option<String>,
    pub has_intervention: bool,
    pub repeat_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SetpointVsActualSummary {
    pub data_source: String,
    pub total_cyclic_points: usize,
    pub avg_temp_sp_c: Option<f64>,
    pub avg_temp_pv_c: Option<f64>,
    pub avg_abs_deviation_c: Option<f64>,
    pub max_abs_deviation_c: Option<f64>,
    pub max_overshoot_c: Option<f64>,
    pub max_undershoot_c: Option<f64>,
    pub out_of_tolerance_points: usize,
    pub out_of_tolerance_percent: Option<f64>,
    pub avg_sensor_diff_t1_t2_c: Option<f64>,
    pub worst_steps: Vec<StepTempStats>,
    #[serde(skip_serializing)]
    pub per_step_stats: Vec<StepTempStats>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StepTempStats {
    pub step_no: i32,
    pub points: usize,
    pub duration_minutes: f64,
    pub avg_sp_c: Option<f64>,
    pub avg_pv_c: Option<f64>,
    pub max_deviation_c: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StepDurationDelta {
    pub step_no: i64,
    pub step_name: String,
    pub comment: Option<String>,
    pub planned_min: f64,
    pub actual_min: f64,
    pub diff_min: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimeAnalysisSummary {
    pub actual_curve_duration_min: Option<f64>,
    pub scada_run_duration_min: Option<f64>,
    pub consumption_runtime_min: Option<f64>,
    pub estimated_recipe_duration_min: Option<f64>,
    pub time_diff_actual_vs_recipe_min: Option<f64>,
    pub total_interventions: usize,
    pub interventions_summary: Vec<InterventionSummary>,
    pub total_alarms: usize,
    pub total_alarm_duration_min: f64,
    pub alarms_summary: Vec<AlarmSummary>,
    pub top_step_overruns: Vec<StepDurationDelta>,
    pub potential_delay_reasons: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InterventionSummary {
    pub step_no: Option<i32>,
    pub timestamp: Option<String>,
    pub parameter_name: Option<String>,
    pub value_before: Option<f64>,
    pub value_after: Option<f64>,
    pub delta: Option<f64>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlarmSummary {
    pub step_no: Option<i32>,
    pub alarm_code: Option<i32>,
    pub alarm_text: Option<String>,
    pub severity: Option<String>,
    pub timestamp: Option<String>,
    pub cleared_at: Option<String>,
    pub duration_min: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WaterConsumptionSummary {
    pub actual_water_db_liters: Option<f64>,
    pub actual_water_payload_liters: Option<f64>,
    pub actual_water_flowmeter_liters: Option<f64>,
    pub main_tank_fill_total_liters: Option<f64>,
    pub service_tank_fill_total_liters: Option<f64>,
    pub target_water_recipe_steps_liters: Option<f64>,
    pub target_water_header_liters: Option<f64>,
    pub target_water_payload_liters: Option<f64>,
    pub theoretical_water_from_lr_liters: Option<f64>,
    pub effective_actual_liters: Option<f64>,
    pub effective_target_liters: Option<f64>,
    pub diff_liters: Option<f64>,
    pub diff_percent: Option<f64>,
    pub water_per_kg_fabric: Option<f64>,
    pub power_kwh: Option<f64>,
    pub steam_kg: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProblematicComparison {
    pub category: String,
    pub severity: String,
    pub description: String,
    pub expected_or_baseline: String,
    pub actual_observed: String,
}

pub fn analyze_batch(batch_query: &str, raw: &RawBatchData) -> BatchAnalysisContext {
    let payload = raw
        .process_run
        .as_ref()
        .and_then(|r| r.payload_json.as_ref());

    let metadata = extract_metadata(raw, payload);
    let payload_json_summary = extract_payload_summary(payload);
    let (curve_source, effective_curve) = build_effective_curve(raw, &payload_json_summary);
    let setpoint_vs_actual = analyze_setpoint_vs_actual(&curve_source, &effective_curve);
    let time_analysis = analyze_time_and_causes(
        raw,
        &effective_curve,
        &payload_json_summary,
        &setpoint_vs_actual,
    );
    let water_consumption = analyze_water_consumption(raw, payload, &metadata);
    let problematic_data = collect_problematic_data(
        raw,
        &metadata,
        &payload_json_summary,
        &setpoint_vs_actual,
        &time_analysis,
        &water_consumption,
    );

    BatchAnalysisContext {
        batch_query: batch_query.to_string(),
        metadata,
        payload_json_summary,
        setpoint_vs_actual,
        time_analysis,
        water_consumption,
        problematic_data,
    }
}

fn round2(val: f64) -> f64 {
    (val * 100.0).round() / 100.0
}

fn json_str(v: &Value, key: &str) -> Option<String> {
    v.get(key)
        .and_then(|x| x.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn json_f64(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(|x| {
        x.as_f64()
            .or_else(|| x.as_i64().map(|i| i as f64))
            .or_else(|| x.as_str().and_then(|s| s.trim().parse::<f64>().ok()))
    })
}

fn json_i64(v: &Value, key: &str) -> Option<i64> {
    v.get(key).and_then(|x| {
        x.as_i64()
            .or_else(|| x.as_f64().map(|f| f as i64))
            .or_else(|| x.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
    })
}

fn build_effective_curve(
    raw: &RawBatchData,
    payload_sum: &PayloadJsonSummary,
) -> (String, Vec<CyclicRecord>) {
    if !raw.telemetry_samples.is_empty() {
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
                batch_ref_no: raw
                    .process_run
                    .as_ref()
                    .and_then(|r| r.batch_ref.clone()),
                step_no: effective_step,
                temp_pv: b.pv,
                temp_sp: effective_sp,
                temp_pt100_t2: None,
                pump_speed_percent: b.pump_speed,
                reel_speed_mpm: None,
                vessel_pressure_bar: None,
            });
        }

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

    // Group datalog_iw_records by second timestamp so PV & SV pair together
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
    let points = map
        .into_values()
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
        .collect();

    ("datalog_iw_records".to_string(), points)
}

fn extract_metadata(raw: &RawBatchData, payload: Option<&Value>) -> BatchMetadata {
    let run = raw.process_run.as_ref();
    let header = raw.header.as_ref();
    let batch_info = payload.and_then(|p| p.get("batch_info"));

    let customer = header
        .and_then(|h| h.customer.clone())
        .or_else(|| batch_info.and_then(|bi| json_str(bi, "customer_name")));
    let fabric_type = header
        .and_then(|h| h.article.clone())
        .or_else(|| batch_info.and_then(|bi| json_str(bi, "fabric_type")));
    let color_name = header
        .and_then(|h| h.color_name.clone())
        .or_else(|| batch_info.and_then(|bi| json_str(bi, "color_name")));
    let fabric_weight_kg = header
        .and_then(|h| h.fabric_weight_kg)
        .filter(|&w| w > 0.0)
        .or_else(|| batch_info.and_then(|bi| json_f64(bi, "weight_kg")));
    let liquor_ratio = header
        .and_then(|h| h.liquor_ratio)
        .filter(|&lr| lr > 0.0)
        .or_else(|| batch_info.and_then(|bi| json_f64(bi, "liquor_ratio")));

    BatchMetadata {
        found_in_scada: run.is_some(),
        asset_id: run.map(|r| r.asset_id.clone()),
        batch_no: run
            .map(|r| r.batch_no.clone())
            .or_else(|| header.and_then(|h| h.batch_no.clone())),
        batch_ref: run
            .and_then(|r| r.batch_ref.clone())
            .or_else(|| header.and_then(|h| h.batch_ref_no.clone())),
        recipe_code: run
            .and_then(|r| r.recipe_code.clone())
            .or_else(|| header.and_then(|h| h.recipe_name.clone())),
        run_status: run.and_then(|r| r.run_status.clone()),
        progress_percent: run.and_then(|r| r.progress_percent),
        started_at: run.and_then(|r| r.started_at.map(|t| t.to_rfc3339())),
        ended_at: run.and_then(|r| r.ended_at.map(|t| t.to_rfc3339())),
        updated_at: run.and_then(|r| r.updated_at.map(|t| t.to_rfc3339())),
        customer,
        fabric_type,
        color_name,
        fabric_weight_kg,
        liquor_ratio,
    }
}

fn extract_payload_summary(payload: Option<&Value>) -> PayloadJsonSummary {
    let Some(p) = payload else {
        return PayloadJsonSummary {
            has_payload_json: false,
            program_no: None,
            program_name: None,
            program_code: None,
            total_steps: None,
            current_step: None,
            intervention_count: 0,
            total_step_repeats: 0,
            repeated_steps: Vec::new(),
            setpoint_overrides_count: 0,
            setpoint_overrides: Vec::new(),
            operator_timeline_count: 0,
            batch_alarms_count: 0,
            embedded_interventions: Vec::new(),
            program_steps_preview: Vec::new(),
        };
    };

    let repeated_steps = p
        .get("repeated_steps")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let setpoint_overrides = p
        .get("setpoint_overrides")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let operator_timeline_count = p
        .get("operator_timeline")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);

    let batch_alarms_count = p
        .get("batch_alarms")
        .and_then(|v| v.as_array())
        .map(|a| a.len())
        .unwrap_or(0);

    let mut program_steps_preview = Vec::new();
    let mut embedded_interventions = Vec::new();

    if let Some(steps) = p.get("program").and_then(|v| v.as_array()) {
        for (idx, st) in steps.iter().enumerate() {
            let step_no = json_i64(st, "no")
                .or_else(|| json_i64(st, "step_no"))
                .or_else(|| json_i64(st, "step"))
                .unwrap_or((idx + 1) as i64);

            let func_name = json_str(st, "step")
                .or_else(|| json_str(st, "func_name"))
                .or_else(|| json_str(st, "name"))
                .or_else(|| json_str(st, "func"));

            let target_temp_c = json_f64(st, "sv")
                .or_else(|| json_f64(st, "temp_sv"))
                .or_else(|| json_f64(st, "temperature"));

            let set_min = json_f64(st, "min").or_else(|| json_f64(st, "duration_min"));
            let actual_min = json_f64(st, "actual_min");
            let hold_min = json_f64(st, "hold_min");
            let comment = json_str(st, "comment");

            let mut has_intervention = false;

            if let Some(step_ivs) = st.get("step_interventions").and_then(|v| v.as_array()) {
                for _iv in step_ivs {
                    has_intervention = true;
                }
            }

            if let Some(slots) = st.get("slots").and_then(|v| v.as_array()) {
                for slot in slots {
                    if let Some(params) = slot.get("params").and_then(|v| v.as_array()) {
                        for param in params {
                            if let Some(ivs) = param.get("interventions").and_then(|v| v.as_array())
                            {
                                for iv in ivs {
                                    has_intervention = true;
                                    let pname = json_str(param, "name")
                                        .unwrap_or_else(|| "param".to_string());
                                    let before = json_str(iv, "before")
                                        .or_else(|| json_f64(iv, "before").map(|f| f.to_string()))
                                        .unwrap_or_else(|| "?".to_string());
                                    let after = json_str(iv, "after")
                                        .or_else(|| json_f64(iv, "after").map(|f| f.to_string()))
                                        .unwrap_or_else(|| "?".to_string());
                                    embedded_interventions.push(format!(
                                        "Step {} ({}): {} -> {}",
                                        step_no, pname, before, after
                                    ));
                                }
                            }
                        }
                    }
                }
            }

            let repeat_count = json_i64(st, "repeat_count").unwrap_or(0);

            program_steps_preview.push(ProgramStepSummary {
                step_no,
                func_name,
                target_temp_c,
                target_duration_min: set_min,
                actual_duration_min: actual_min,
                hold_min,
                comment,
                has_intervention,
                repeat_count,
            });
        }

        // Enrich step_interventions (e.g. STEP_SKIP_FORWARD) with skipped step names & durations
        let step_lookup: BTreeMap<i64, &ProgramStepSummary> = program_steps_preview
            .iter()
            .map(|s| (s.step_no, s))
            .collect();

        for (idx, st) in steps.iter().enumerate() {
            let step_no = json_i64(st, "no")
                .or_else(|| json_i64(st, "step_no"))
                .or_else(|| json_i64(st, "step"))
                .unwrap_or((idx + 1) as i64);
            if let Some(step_ivs) = st.get("step_interventions").and_then(|v| v.as_array()) {
                for iv in step_ivs {
                    let typ = json_str(iv, "type").unwrap_or_else(|| "step_jump".to_string());
                    let from_step = json_i64(iv, "from_step");
                    let to_step = json_i64(iv, "to_step");
                    if let (Some(f), Some(t)) = (from_step, to_step) {
                        let mut skipped_desc = Vec::new();
                        for mid in (f + 1)..t {
                            if let Some(ms) = step_lookup.get(&mid) {
                                let name = ms.func_name.as_deref().unwrap_or("-");
                                let plan = ms.target_duration_min.unwrap_or(0.0);
                                let act = ms.actual_duration_min.unwrap_or(0.0);
                                skipped_desc.push(format!(
                                    "Step {} '{}' (rencana {:.0}m, aktual {:.1}m)",
                                    mid, name, plan, act
                                ));
                            } else {
                                skipped_desc.push(format!("Step {}", mid));
                            }
                        }
                        let ts = json_str(iv, "detected_at").unwrap_or_default();
                        let alarm = json_i64(iv, "alarm_code")
                            .map(|c| format!(", alarm {}", c))
                            .unwrap_or_default();
                        let skip_txt = if skipped_desc.is_empty() {
                            String::new()
                        } else {
                            format!(" — lewati {}", skipped_desc.join(", "))
                        };
                        embedded_interventions.push(format!(
                            "Step {} [{}]: {} -> {}{} ({}{})",
                            step_no, typ, f, t, skip_txt, ts, alarm
                        ));
                    } else {
                        let detail = json_str(iv, "detail")
                            .or_else(|| json_str(iv, "label"))
                            .unwrap_or_else(|| iv.to_string());
                        embedded_interventions
                            .push(format!("Step {} [{}]: {}", step_no, typ, detail));
                    }
                }
            }
        }
    }

    PayloadJsonSummary {
        has_payload_json: true,
        program_no: json_str(p, "program_no"),
        program_name: json_str(p, "program_name"),
        program_code: json_str(p, "program_code"),
        total_steps: json_i64(p, "total_steps"),
        current_step: json_i64(p, "current_step"),
        intervention_count: json_i64(p, "intervention_count")
            .unwrap_or(embedded_interventions.len() as i64),
        total_step_repeats: json_i64(p, "total_step_repeats").unwrap_or(0),
        repeated_steps,
        setpoint_overrides_count: setpoint_overrides.len(),
        setpoint_overrides,
        operator_timeline_count,
        batch_alarms_count,
        embedded_interventions,
        program_steps_preview,
    }
}

fn analyze_setpoint_vs_actual(
    data_source: &str,
    records: &[CyclicRecord],
) -> SetpointVsActualSummary {
    let total_points = records.len();
    if total_points == 0 {
        return SetpointVsActualSummary {
            data_source: data_source.to_string(),
            total_cyclic_points: 0,
            avg_temp_sp_c: None,
            avg_temp_pv_c: None,
            avg_abs_deviation_c: None,
            max_abs_deviation_c: None,
            max_overshoot_c: None,
            max_undershoot_c: None,
            out_of_tolerance_points: 0,
            out_of_tolerance_percent: None,
            avg_sensor_diff_t1_t2_c: None,
            worst_steps: Vec::new(),
            per_step_stats: Vec::new(),
        };
    }

    let mut sp_sum = 0.0;
    let mut sp_cnt = 0usize;
    let mut pv_sum = 0.0;
    let mut pv_cnt = 0usize;
    let mut abs_dev_sum = 0.0;
    let mut dev_cnt = 0usize;
    let mut max_abs_dev = 0.0f64;
    let mut max_overshoot = 0.0f64;
    let mut max_undershoot = 0.0f64;
    let mut oot_points = 0usize;
    let mut t1_t2_diff_sum = 0.0;
    let mut t1_t2_cnt = 0usize;

    struct StepAcc {
        first_ts: chrono::DateTime<chrono::Utc>,
        last_ts: chrono::DateTime<chrono::Utc>,
        points: usize,
        sp_sum: f64,
        sp_cnt: usize,
        pv_sum: f64,
        pv_cnt: usize,
        max_dev: f64,
        has_dev: bool,
    }

    let mut step_map: BTreeMap<i32, StepAcc> = BTreeMap::new();

    for rec in records {
        if let Some(sp) = rec.temp_sp {
            sp_sum += sp;
            sp_cnt += 1;
        }
        if let Some(pv) = rec.temp_pv {
            pv_sum += pv;
            pv_cnt += 1;
        }
        if let (Some(pv), Some(sp)) = (rec.temp_pv, rec.temp_sp) {
            let diff = pv - sp;
            let abs_diff = diff.abs();
            abs_dev_sum += abs_diff;
            dev_cnt += 1;
            if abs_diff > max_abs_dev {
                max_abs_dev = abs_diff;
            }
            if diff > max_overshoot {
                max_overshoot = diff;
            }
            if -diff > max_undershoot {
                max_undershoot = -diff;
            }
            if abs_diff > 2.0 {
                oot_points += 1;
            }
        }
        if let (Some(pv), Some(t2)) = (rec.temp_pv, rec.temp_pt100_t2) {
            t1_t2_diff_sum += (pv - t2).abs();
            t1_t2_cnt += 1;
        }

        let step = rec.step_no.unwrap_or(0);
        let entry = step_map.entry(step).or_insert_with(|| StepAcc {
            first_ts: rec.log_timestamp,
            last_ts: rec.log_timestamp,
            points: 0,
            sp_sum: 0.0,
            sp_cnt: 0,
            pv_sum: 0.0,
            pv_cnt: 0,
            max_dev: 0.0,
            has_dev: false,
        });
        if rec.log_timestamp < entry.first_ts {
            entry.first_ts = rec.log_timestamp;
        }
        if rec.log_timestamp > entry.last_ts {
            entry.last_ts = rec.log_timestamp;
        }
        entry.points += 1;
        if let Some(sp) = rec.temp_sp {
            entry.sp_sum += sp;
            entry.sp_cnt += 1;
        }
        if let Some(pv) = rec.temp_pv {
            entry.pv_sum += pv;
            entry.pv_cnt += 1;
        }
        if let (Some(pv), Some(sp)) = (rec.temp_pv, rec.temp_sp) {
            let abs_d = (pv - sp).abs();
            if !entry.has_dev || abs_d > entry.max_dev {
                entry.max_dev = abs_d;
                entry.has_dev = true;
            }
        }
    }

    let per_step_stats: Vec<StepTempStats> = step_map
        .into_iter()
        .map(|(step_no, acc)| {
            let dur_min = (acc.last_ts - acc.first_ts).num_seconds() as f64 / 60.0;
            StepTempStats {
                step_no,
                points: acc.points,
                duration_minutes: round2(dur_min),
                avg_sp_c: (acc.sp_cnt > 0).then(|| round2(acc.sp_sum / acc.sp_cnt as f64)),
                avg_pv_c: (acc.pv_cnt > 0).then(|| round2(acc.pv_sum / acc.pv_cnt as f64)),
                max_deviation_c: acc.has_dev.then(|| round2(acc.max_dev)),
            }
        })
        .collect();

    let mut worst_steps = per_step_stats.clone();
    worst_steps.sort_by(|a, b| {
        b.max_deviation_c
            .unwrap_or(0.0)
            .partial_cmp(&a.max_deviation_c.unwrap_or(0.0))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    worst_steps.truncate(5);

    SetpointVsActualSummary {
        data_source: data_source.to_string(),
        total_cyclic_points: total_points,
        avg_temp_sp_c: (sp_cnt > 0).then(|| round2(sp_sum / sp_cnt as f64)),
        avg_temp_pv_c: (pv_cnt > 0).then(|| round2(pv_sum / pv_cnt as f64)),
        avg_abs_deviation_c: (dev_cnt > 0).then(|| round2(abs_dev_sum / dev_cnt as f64)),
        max_abs_deviation_c: (dev_cnt > 0).then(|| round2(max_abs_dev)),
        max_overshoot_c: (dev_cnt > 0).then(|| round2(max_overshoot)),
        max_undershoot_c: (dev_cnt > 0).then(|| round2(max_undershoot)),
        out_of_tolerance_points: oot_points,
        out_of_tolerance_percent: (dev_cnt > 0)
            .then(|| round2((oot_points as f64 / dev_cnt as f64) * 100.0)),
        avg_sensor_diff_t1_t2_c: (t1_t2_cnt > 0)
            .then(|| round2(t1_t2_diff_sum / t1_t2_cnt as f64)),
        worst_steps,
        per_step_stats,
    }
}

fn analyze_time_and_causes(
    raw: &RawBatchData,
    effective_curve: &[CyclicRecord],
    payload_sum: &PayloadJsonSummary,
    sp_pv: &SetpointVsActualSummary,
) -> TimeAnalysisSummary {
    let actual_curve_duration_min = if effective_curve.len() >= 2 {
        let first = effective_curve.first().unwrap().log_timestamp;
        let last = effective_curve.last().unwrap().log_timestamp;
        Some(round2((last - first).num_seconds() as f64 / 60.0))
    } else {
        None
    };

    let scada_run_duration_min = raw.process_run.as_ref().and_then(|r| {
        let end = r.ended_at.or(r.updated_at);
        match (r.started_at, end) {
            (Some(s), Some(e)) if e >= s => Some(round2((e - s).num_seconds() as f64 / 60.0)),
            _ => None,
        }
    });

    let consumption_runtime_min = raw
        .consumptions
        .iter()
        .filter_map(|c| c.runtime_minutes)
        .find(|&m| m > 0.0)
        .map(round2);

    let recipe_time_sum: f64 = payload_sum
        .program_steps_preview
        .iter()
        .map(|s| s.target_duration_min.unwrap_or(0.0) + s.hold_min.unwrap_or(0.0))
        .sum();
    let estimated_recipe_duration_min = (recipe_time_sum > 0.0).then(|| round2(recipe_time_sum));

    let effective_actual = actual_curve_duration_min
        .or(consumption_runtime_min)
        .or(scada_run_duration_min);
    let time_diff_actual_vs_recipe_min = match (effective_actual, estimated_recipe_duration_min) {
        (Some(act), Some(rec)) => Some(round2(act - rec)),
        _ => None,
    };

    let interventions_summary: Vec<InterventionSummary> = raw
        .interventions
        .iter()
        .map(|iv| InterventionSummary {
            step_no: iv.step_no,
            timestamp: iv.timestamp.map(|t| t.to_rfc3339()),
            parameter_name: iv.parameter_name.clone(),
            value_before: iv.value_before,
            value_after: iv.value_after,
            delta: iv.delta,
            notes: iv.notes.clone(),
        })
        .collect();

    let mut total_alarm_duration_min = 0.0;
    let alarms_summary: Vec<AlarmSummary> = raw
        .alarms
        .iter()
        .map(|al| {
            let dur = match (al.alarm_timestamp, al.cleared_at) {
                (Some(start), Some(end)) if end >= start => {
                    let m = (end - start).num_seconds() as f64 / 60.0;
                    total_alarm_duration_min += m;
                    Some(round2(m))
                }
                _ => None,
            };
            AlarmSummary {
                step_no: al.step_no,
                alarm_code: al.alarm_code,
                alarm_text: al.alarm_text.clone(),
                severity: al.severity.clone(),
                timestamp: al.alarm_timestamp.map(|t| t.to_rfc3339()),
                cleared_at: al.cleared_at.map(|t| t.to_rfc3339()),
                duration_min: dur,
            }
        })
        .collect();

    let total_interventions = interventions_summary
        .len()
        .max(payload_sum.intervention_count as usize);

    let mut potential_delay_reasons = Vec::new();
    if total_interventions > 0 {
        potential_delay_reasons.push(format!(
            "Terdapat {} intervensi operator (DB: {}, payload_json: {}).",
            total_interventions,
            interventions_summary.len(),
            payload_sum.intervention_count
        ));
    }
    if payload_sum.total_step_repeats > 0 {
        potential_delay_reasons.push(format!(
            "Terdapat pengulangan step sebanyak {} kali (payload_json.total_step_repeats).",
            payload_sum.total_step_repeats
        ));
    }
    if !alarms_summary.is_empty() {
        potential_delay_reasons.push(format!(
            "Terdapat {} alarm selama batch dengan total durasi tercatat {:.2} menit.",
            alarms_summary.len(),
            total_alarm_duration_min
        ));
    }
    if let Some(oot_pct) = sp_pv.out_of_tolerance_percent {
        if oot_pct > 15.0 {
            potential_delay_reasons.push(format!(
                "Suhu aktual (PV) berada di luar toleransi >2°C dari setpoint pada {:.1}% titik kurva (indikasi pemanasan/pendinginan lambat).",
                oot_pct
            ));
        }
    }

    let mut top_step_overruns: Vec<StepDurationDelta> = payload_sum
        .program_steps_preview
        .iter()
        .filter_map(|s| {
            let plan = s.target_duration_min.unwrap_or(0.0) + s.hold_min.unwrap_or(0.0);
            let act = s.actual_duration_min?;
            let diff = round2(act - plan);
            if diff >= 3.0 {
                Some(StepDurationDelta {
                    step_no: s.step_no,
                    step_name: s.func_name.clone().unwrap_or_else(|| "-".to_string()),
                    comment: s.comment.clone(),
                    planned_min: round2(plan),
                    actual_min: round2(act),
                    diff_min: diff,
                })
            } else {
                None
            }
        })
        .collect();
    top_step_overruns.sort_by(|a, b| {
        b.diff_min
            .partial_cmp(&a.diff_min)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    top_step_overruns.truncate(5);

    TimeAnalysisSummary {
        actual_curve_duration_min,
        scada_run_duration_min,
        consumption_runtime_min,
        estimated_recipe_duration_min,
        time_diff_actual_vs_recipe_min,
        total_interventions,
        interventions_summary,
        total_alarms: alarms_summary.len(),
        total_alarm_duration_min: round2(total_alarm_duration_min),
        alarms_summary,
        top_step_overruns,
        potential_delay_reasons,
    }
}

fn parse_leading_f64(raw: &str) -> Option<f64> {
    let trimmed = raw.trim();
    let num_end = trimmed
        .find(|c: char| !(c.is_ascii_digit() || c == '.' || c == '-'))
        .unwrap_or(trimmed.len());
    if num_end == 0 {
        return None;
    }
    trimmed[..num_end].parse::<f64>().ok()
}

fn sum_positive_tag_deltas(raw: &RawBatchData, tag_suffix: &str, min_step_delta: f64) -> Option<f64> {
    let mut prev: Option<f64> = None;
    let mut total = 0.0;
    let mut count = 0usize;
    for s in &raw.telemetry_samples {
        if !s.tag_code.to_uppercase().ends_with(tag_suffix) {
            continue;
        }
        let Some(v) = s.value_number else { continue };
        if let Some(p) = prev {
            let d = v - p;
            if d >= min_step_delta {
                total += d;
            }
        }
        prev = Some(v);
        count += 1;
    }
    (count >= 2 && total > 0.0).then(|| round2(total))
}

fn sum_recipe_fill_quantity_mc(payload: Option<&Value>) -> Option<f64> {
    let steps = payload?.get("program")?.as_array()?;
    let mut total = 0.0;
    for st in steps {
        let Some(slots) = st.get("slots").and_then(|v| v.as_array()) else {
            continue;
        };
        for slot in slots {
            let Some(params) = slot.get("params").and_then(|v| v.as_array()) else {
                continue;
            };
            for param in params {
                let Some(name) = param.get("name").and_then(|v| v.as_str()) else {
                    continue;
                };
                if name.eq_ignore_ascii_case("Fill quantity MC") {
                    if let Some(val) = param
                        .get("value")
                        .and_then(|v| v.as_f64().or_else(|| v.as_str().and_then(parse_leading_f64)))
                    {
                        if val > 0.0 {
                            total += val;
                        }
                    }
                }
            }
        }
    }
    (total > 0.0).then(|| round2(total))
}

fn analyze_water_consumption(
    raw: &RawBatchData,
    payload: Option<&Value>,
    meta: &BatchMetadata,
) -> WaterConsumptionSummary {
    let first_cons = raw.consumptions.first();
    let actual_water_db_liters = first_cons.and_then(|c| c.water_liters).filter(|&w| w > 0.0);
    let power_kwh = first_cons.and_then(|c| c.power_kwh).filter(|&p| p > 0.0);
    let steam_kg = first_cons.and_then(|c| c.steam_kg).filter(|&s| s > 0.0);

    let batch_summary = payload.and_then(|p| p.get("batch_summary"));
    let actual_water_payload_liters = batch_summary
        .and_then(|bs| json_f64(bs, "WaterL").or_else(|| json_f64(bs, "water_l")))
        .filter(|&w| w > 0.0);

    let actual_water_flowmeter_liters =
        sum_positive_tag_deltas(raw, "WATER_INLET.COUNTER_PV", 0.5);
    let main_tank_fill_total_liters =
        sum_positive_tag_deltas(raw, "MAIN_TANK.QUANTITY_L_PV", 5.0);
    let service_tank_fill_total_liters =
        sum_positive_tag_deltas(raw, "SERVICE_TANK.LEVEL_L_PV", 5.0);

    let target_water_recipe_steps_liters = sum_recipe_fill_quantity_mc(payload);

    let target_water_header_liters = raw
        .header
        .as_ref()
        .and_then(|h| h.total_water_l)
        .filter(|&w| w > 0.0);

    let target_water_payload_liters = payload
        .and_then(|p| p.get("batch_info"))
        .and_then(|bi| json_f64(bi, "water_volume_l").or_else(|| json_f64(bi, "WaterVolumeL")))
        .filter(|&w| w > 0.0);

    let theoretical_water_from_lr_liters = match (meta.fabric_weight_kg, meta.liquor_ratio) {
        (Some(w), Some(lr)) if w > 0.0 && lr > 0.0 => Some(round2(w * lr)),
        _ => None,
    };

    let effective_actual = actual_water_db_liters
        .or(actual_water_payload_liters)
        .or(actual_water_flowmeter_liters);
    let effective_target = target_water_recipe_steps_liters
        .or(target_water_header_liters)
        .or(target_water_payload_liters)
        .or(theoretical_water_from_lr_liters);

    let (diff_liters, diff_percent) = match (effective_actual, effective_target) {
        (Some(act), Some(tgt)) if tgt > 0.0 => {
            let diff = act - tgt;
            (Some(round2(diff)), Some(round2((diff / tgt) * 100.0)))
        }
        _ => (None, None),
    };

    let water_per_kg_fabric = match (effective_actual, meta.fabric_weight_kg) {
        (Some(act), Some(kg)) if kg > 0.0 => Some(round2(act / kg)),
        _ => None,
    };

    WaterConsumptionSummary {
        actual_water_db_liters,
        actual_water_payload_liters,
        actual_water_flowmeter_liters,
        main_tank_fill_total_liters,
        service_tank_fill_total_liters,
        target_water_recipe_steps_liters,
        target_water_header_liters,
        target_water_payload_liters,
        theoretical_water_from_lr_liters,
        effective_actual_liters: effective_actual,
        effective_target_liters: effective_target,
        diff_liters,
        diff_percent,
        water_per_kg_fabric,
        power_kwh,
        steam_kg,
    }
}

fn collect_problematic_data(
    raw: &RawBatchData,
    meta: &BatchMetadata,
    payload_sum: &PayloadJsonSummary,
    sp_pv: &SetpointVsActualSummary,
    time_an: &TimeAnalysisSummary,
    water: &WaterConsumptionSummary,
) -> Vec<ProblematicComparison> {
    let mut issues = Vec::new();

    if raw.process_run.is_none() {
        issues.push(ProblematicComparison {
            category: "Missing SCADA Record".to_string(),
            severity: "HIGH".to_string(),
            description: "Batch tidak ditemukan di pt_smm_scada.batch_process_run.".to_string(),
            expected_or_baseline: "1 baris batch_process_run dengan payload_json".to_string(),
            actual_observed: "0 baris ditemukan".to_string(),
        });
    }

    if meta.run_status.as_deref() == Some("COMPLETED") {
        if let Some(prog) = meta.progress_percent {
            if prog < 95.0 {
                issues.push(ProblematicComparison {
                    category: "Incomplete Step Progress on Completed Batch".to_string(),
                    severity: "MEDIUM".to_string(),
                    description: "Status batch COMPLETED tetapi progress step tidak mencapai 100% (kemungkinan ada skip step atau penghentian dini).".to_string(),
                    expected_or_baseline: format!(
                        "100% ({} dari {} step)",
                        payload_sum.total_steps.unwrap_or(0),
                        payload_sum.total_steps.unwrap_or(0)
                    ),
                    actual_observed: format!(
                        "{:.2}% (berhenti di step {:?} dari {:?})",
                        prog, payload_sum.current_step, payload_sum.total_steps
                    ),
                });
            }
        }
    }

    if sp_pv.total_cyclic_points == 0 {
        issues.push(ProblematicComparison {
            category: "Missing Curve Data".to_string(),
            severity: "HIGH".to_string(),
            description: "Tidak ada data kurva suhu di pt_smm_scada.telemetry_sample, datalog_cyclic_records, maupun datalog_iw_records.".to_string(),
            expected_or_baseline: "Data kurva suhu & step".to_string(),
            actual_observed: "0 titik ditemukan".to_string(),
        });
    }

    if let Some(max_dev) = sp_pv.max_abs_deviation_c {
        if max_dev > 3.0 {
            issues.push(ProblematicComparison {
                category: "Temperature Deviation".to_string(),
                severity: if max_dev > 8.0 { "HIGH" } else { "MEDIUM" }.to_string(),
                description: "Deviasi suhu aktual (temp_pv) terhadap setpoint (temp_sp) melebihi ambang 3°C.".to_string(),
                expected_or_baseline: "Selisih |PV - SP| <= 2.0°C".to_string(),
                actual_observed: format!(
                    "Maks deviasi {:.2}°C (overshoot {:.2}°C, undershoot {:.2}°C)",
                    max_dev,
                    sp_pv.max_overshoot_c.unwrap_or(0.0),
                    sp_pv.max_undershoot_c.unwrap_or(0.0)
                ),
            });
        }
    }

    if let Some(sensor_diff) = sp_pv.avg_sensor_diff_t1_t2_c {
        if sensor_diff > 2.0 {
            issues.push(ProblematicComparison {
                category: "Sensor Mismatch".to_string(),
                severity: "MEDIUM".to_string(),
                description: "Perbedaan pembacaan rata-rata antara temp_pv dan temp_pt100_t2 cukup besar.".to_string(),
                expected_or_baseline: "Selisih sensor T1 vs T2 <= 2.0°C".to_string(),
                actual_observed: format!("Rata-rata selisih {:.2}°C", sensor_diff),
            });
        }
    }

    if let (Some(db_w), Some(pl_w)) = (
        water.actual_water_db_liters,
        water.actual_water_payload_liters,
    ) {
        if (db_w - pl_w).abs() > 1.0 {
            issues.push(ProblematicComparison {
                category: "Water Data Mismatch".to_string(),
                severity: "LOW".to_string(),
                description: "Nilai konsumsi air berbeda antara batch_consumptions dan payload_json.batch_summary.".to_string(),
                expected_or_baseline: format!("batch_summary.WaterL = {:.2} L", pl_w),
                actual_observed: format!("batch_consumptions.water_liters = {:.2} L", db_w),
            });
        }
    }

    if let Some(diff_pct) = water.diff_percent {
        if diff_pct.abs() > 15.0 {
            issues.push(ProblematicComparison {
                category: "Water Consumption Anomaly".to_string(),
                severity: if diff_pct > 50.0 { "HIGH" } else { "MEDIUM" }.to_string(),
                description: "Konsumsi air aktual menyimpang >15% dari target/teoritis.".to_string(),
                expected_or_baseline: format!(
                    "{:.2} L",
                    water.effective_target_liters.unwrap_or(0.0)
                ),
                actual_observed: format!(
                    "{:.2} L (selisih {:+.2}%)",
                    water.effective_actual_liters.unwrap_or(0.0),
                    diff_pct
                ),
            });
        }
    }

    if payload_sum.total_step_repeats > 0 || time_an.total_interventions > 0 {
        issues.push(ProblematicComparison {
            category: "Process Interruptions".to_string(),
            severity: "MEDIUM".to_string(),
            description: "Terjadi pengulangan step atau intervensi operator selama proses batch.".to_string(),
            expected_or_baseline: "0 step repeats, 0 intervensi".to_string(),
            actual_observed: format!(
                "{} step repeats, {} intervensi operator, {} setpoint overrides",
                payload_sum.total_step_repeats,
                time_an.total_interventions,
                payload_sum.setpoint_overrides_count
            ),
        });
    }

    let uncleared_alarms = raw.alarms.iter().filter(|a| a.cleared_at.is_none()).count();
    if !raw.alarms.is_empty() {
        issues.push(ProblematicComparison {
            category: "Alarms Recorded".to_string(),
            severity: if uncleared_alarms > 0 { "HIGH" } else { "MEDIUM" }.to_string(),
            description: "Terdapat alarm selama batch berlangsung.".to_string(),
            expected_or_baseline: "0 alarm".to_string(),
            actual_observed: format!(
                "{} total alarm ({} belum berstatus cleared)",
                raw.alarms.len(),
                uncleared_alarms
            ),
        });
    }

    issues
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{
        BatchConsumption, BatchHeader, CyclicRecord, DatalogAlarm, ScadaBatchProcessRun,
        ScadaTelemetrySample,
    };
    use chrono::TimeZone;
    use serde_json::json;

    #[test]
    fn test_analyze_batch_extracts_all_sections() {
        let t0 = chrono::Utc.with_ymd_and_hms(2026, 12, 1, 8, 0, 0).unwrap();
        let t1 = chrono::Utc.with_ymd_and_hms(2026, 12, 1, 8, 30, 0).unwrap();

        let payload = json!({
            "program_no": "101",
            "program_name": "DYEING COTTON",
            "total_steps": 2,
            "current_step": 2,
            "total_step_repeats": 1,
            "intervention_count": 1,
            "repeated_steps": [{"step_no": 2, "count": 1}],
            "batch_info": {
                "customer_name": "PT TEST",
                "fabric_type": "COTTON",
                "weight_kg": 100.0,
                "liquor_ratio": 8.0,
                "water_volume_l": 800.0
            },
            "program": [
                {"no": 1, "step": "FILL", "min": 10.0},
                {"no": 2, "step": "HEAT", "sv": 90.0, "min": 15.0, "step_interventions": [{"type": "step_jump", "detail": "Jump 1->2"}]}
            ],
            "batch_summary": {
                "WaterL": 1000.0
            }
        });

        let raw = RawBatchData {
            process_run: Some(ScadaBatchProcessRun {
                asset_id: "JF-LB-01".to_string(),
                batch_no: "B001".to_string(),
                batch_ref: Some("B001".to_string()),
                recipe_code: Some("DYEING COTTON".to_string()),
                run_status: Some("COMPLETED".to_string()),
                started_at: Some(t0),
                ended_at: Some(t1),
                updated_at: Some(t1),
                progress_percent: Some(100.0),
                payload_json: Some(payload),
            }),
            telemetry_samples: vec![],
            cyclic_records: vec![
                CyclicRecord {
                    log_timestamp: t0,
                    machine_no: Some("1B".to_string()),
                    batch_ref_no: Some("B001".to_string()),
                    step_no: Some(1),
                    temp_pv: Some(30.0),
                    temp_sp: Some(30.0),
                    temp_pt100_t2: Some(30.0),
                    pump_speed_percent: Some(80.0),
                    reel_speed_mpm: Some(120.0),
                    vessel_pressure_bar: Some(1.0),
                },
                CyclicRecord {
                    log_timestamp: t1,
                    machine_no: Some("1B".to_string()),
                    batch_ref_no: Some("B001".to_string()),
                    step_no: Some(2),
                    temp_pv: Some(95.0),
                    temp_sp: Some(90.0),
                    temp_pt100_t2: Some(91.0),
                    pump_speed_percent: Some(80.0),
                    reel_speed_mpm: Some(120.0),
                    vessel_pressure_bar: Some(1.2),
                },
            ],
            iw_records: vec![],
            consumptions: vec![BatchConsumption {
                batch_ref_no: Some("B001".to_string()),
                machine_no: Some("1B".to_string()),
                recorded_at: Some(t1),
                water_liters: Some(1000.0),
                power_kwh: Some(25.0),
                steam_kg: Some(150.0),
                runtime_minutes: Some(30.0),
            }],
            header: Some(BatchHeader {
                batch_ref_no: Some("B001".to_string()),
                batch_no: Some("B001".to_string()),
                machine_no: Some("1B".to_string()),
                customer: Some("PT TEST".to_string()),
                article: Some("COTTON".to_string()),
                color_name: Some("NAVY".to_string()),
                recipe_name: Some("DYEING COTTON".to_string()),
                fabric_weight_kg: Some(100.0),
                liquor_ratio: Some(8.0),
                total_water_l: Some(800.0),
            }),
            interventions: vec![],
            alarms: vec![DatalogAlarm {
                batch_ref_no: Some("B001".to_string()),
                machine_no: Some("1B".to_string()),
                alarm_timestamp: Some(t0),
                alarm_code: Some(12),
                alarm_text: Some("LOW PRESSURE".to_string()),
                step_no: Some(2),
                severity: Some("WARN".to_string()),
                cleared_at: Some(t1),
            }],
        };

        let ctx = analyze_batch("B001", &raw);
        assert!(ctx.metadata.found_in_scada);
        assert_eq!(ctx.setpoint_vs_actual.max_abs_deviation_c, Some(5.0));
        assert_eq!(ctx.time_analysis.actual_curve_duration_min, Some(30.0));
        assert_eq!(ctx.time_analysis.estimated_recipe_duration_min, Some(25.0));
        assert_eq!(ctx.time_analysis.time_diff_actual_vs_recipe_min, Some(5.0));
        assert_eq!(ctx.water_consumption.diff_liters, Some(200.0));
        assert_eq!(ctx.water_consumption.diff_percent, Some(25.0));
        assert_eq!(ctx.payload_json_summary.embedded_interventions.len(), 1);
        assert!(!ctx.problematic_data.is_empty());
    }

    #[test]
    fn test_analyze_batch_builds_curve_from_scada_telemetry_sample() {
        let t0 = chrono::Utc.with_ymd_and_hms(2026, 12, 4, 7, 19, 11).unwrap();
        let t_mid = chrono::Utc.with_ymd_and_hms(2026, 12, 4, 9, 0, 0).unwrap();
        let t_end = chrono::Utc.with_ymd_and_hms(2026, 12, 4, 11, 16, 9).unwrap();
        let t_upd = chrono::Utc.with_ymd_and_hms(2026, 12, 5, 2, 30, 33).unwrap();

        let payload = json!({
            "program_no": "101",
            "total_steps": 2,
            "current_step": 2,
            "program": [
                {"no": 1, "step": "START", "min": 5.0},
                {"no": 2, "step": "DYE", "sv": 90.0, "min": 30.0}
            ]
        });

        let raw = RawBatchData {
            process_run: Some(ScadaBatchProcessRun {
                asset_id: "JF-LA-01".to_string(),
                batch_no: "PKM153".to_string(),
                batch_ref: Some("074158".to_string()),
                recipe_code: Some("VINYL".to_string()),
                run_status: Some("COMPLETED".to_string()),
                started_at: Some(t0),
                ended_at: Some(t_end),
                updated_at: Some(t_upd),
                progress_percent: Some(100.0),
                payload_json: Some(payload),
            }),
            telemetry_samples: vec![
                ScadaTelemetrySample {
                    source_ts: t0,
                    tag_code: "SMM.JF-LA-01.PROCESS.STEP_CODE".to_string(),
                    value_number: Some(2.0),
                },
                ScadaTelemetrySample {
                    source_ts: t0,
                    tag_code: "SMM.JF-LA-01.MAIN_TANK.TEMPERATURE_PV".to_string(),
                    value_number: Some(88.0),
                },
                ScadaTelemetrySample {
                    source_ts: t_mid,
                    tag_code: "SMM.JF-LA-01.MAIN_TANK.TEMPERATURE_PV".to_string(),
                    value_number: Some(94.0),
                },
            ],
            cyclic_records: vec![],
            iw_records: vec![],
            consumptions: vec![],
            header: None,
            interventions: vec![],
            alarms: vec![],
        };

        let ctx = analyze_batch("PKM153", &raw);
        assert_eq!(ctx.setpoint_vs_actual.data_source, "pt_smm_scada.telemetry_sample");
        assert_eq!(ctx.setpoint_vs_actual.total_cyclic_points, 2);
        assert_eq!(ctx.setpoint_vs_actual.avg_temp_sp_c, Some(90.0));
        assert_eq!(ctx.setpoint_vs_actual.avg_temp_pv_c, Some(91.0));
        assert_eq!(ctx.setpoint_vs_actual.max_abs_deviation_c, Some(4.0));
        // scada_run_duration_min must use ended_at - started_at (~236.97 min), not updated_at
        assert_eq!(ctx.time_analysis.scada_run_duration_min, Some(236.97));
    }
}
