use super::helpers::round2;
use crate::domain::{
    AlarmSummary, CyclicRecord, InterventionSummary, PayloadJsonSummary, RawBatchData,
    SetpointVsActualSummary, StepDurationDelta, TimeAnalysisSummary,
};

pub fn analyze_time_and_causes(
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
