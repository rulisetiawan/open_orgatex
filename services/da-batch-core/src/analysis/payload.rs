use super::helpers::{json_f64, json_i64, json_str};
use crate::domain::{BatchMetadata, PayloadJsonSummary, ProgramStepSummary, RawBatchData};
use serde_json::Value;
use std::collections::BTreeMap;

pub fn extract_metadata(raw: &RawBatchData, payload: Option<&Value>) -> BatchMetadata {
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

pub fn extract_payload_summary(payload: Option<&Value>) -> PayloadJsonSummary {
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

            let mut has_intervention = st
                .get("step_interventions")
                .and_then(|v| v.as_array())
                .map(|a| !a.is_empty())
                .unwrap_or(false);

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
