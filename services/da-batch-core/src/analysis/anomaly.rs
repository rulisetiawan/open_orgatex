use crate::domain::{BatchAnalysisContext, ProblematicComparison, RawBatchData};
use crate::ports::AnomalyRule;

pub fn default_anomaly_rules() -> Vec<Box<dyn AnomalyRule>> {
    vec![
        Box::new(MissingScadaRule),
        Box::new(IncompleteProgressRule),
        Box::new(MissingCurveRule),
        Box::new(TemperatureDeviationRule),
        Box::new(SensorMismatchRule),
        Box::new(WaterMismatchRule),
        Box::new(WaterAnomalyRule),
        Box::new(ProcessInterruptionRule),
        Box::new(AlarmsRecordedRule),
    ]
}

pub struct MissingScadaRule;
impl AnomalyRule for MissingScadaRule {
    fn evaluate(&self, raw: &RawBatchData, _: &BatchAnalysisContext) -> Option<ProblematicComparison> {
        raw.process_run.is_none().then(|| ProblematicComparison {
            category: "Missing SCADA Record".to_string(),
            severity: "HIGH".to_string(),
            description: "Batch tidak ditemukan di pt_smm_scada.batch_process_run.".to_string(),
            expected_or_baseline: "1 baris batch_process_run dengan payload_json".to_string(),
            actual_observed: "0 baris ditemukan".to_string(),
        })
    }
}

pub struct IncompleteProgressRule;
impl AnomalyRule for IncompleteProgressRule {
    fn evaluate(&self, _: &RawBatchData, ctx: &BatchAnalysisContext) -> Option<ProblematicComparison> {
        if ctx.metadata.run_status.as_deref() != Some("COMPLETED") {
            return None;
        }
        let prog = ctx.metadata.progress_percent?;
        (prog < 95.0).then(|| ProblematicComparison {
            category: "Incomplete Step Progress on Completed Batch".to_string(),
            severity: "MEDIUM".to_string(),
            description: "Status batch COMPLETED tetapi progress step tidak mencapai 100% (kemungkinan ada skip step atau penghentian dini).".to_string(),
            expected_or_baseline: format!(
                "100% ({} dari {} step)",
                ctx.payload_json_summary.total_steps.unwrap_or(0),
                ctx.payload_json_summary.total_steps.unwrap_or(0)
            ),
            actual_observed: format!(
                "{:.2}% (berhenti di step {:?} dari {:?})",
                prog, ctx.payload_json_summary.current_step, ctx.payload_json_summary.total_steps
            ),
        })
    }
}

pub struct MissingCurveRule;
impl AnomalyRule for MissingCurveRule {
    fn evaluate(&self, _: &RawBatchData, ctx: &BatchAnalysisContext) -> Option<ProblematicComparison> {
        (ctx.setpoint_vs_actual.total_cyclic_points == 0).then(|| ProblematicComparison {
            category: "Missing Curve Data".to_string(),
            severity: "HIGH".to_string(),
            description: "Tidak ada data kurva suhu di pt_smm_scada.telemetry_sample, datalog_cyclic_records, maupun datalog_iw_records.".to_string(),
            expected_or_baseline: "Data kurva suhu & step".to_string(),
            actual_observed: "0 titik ditemukan".to_string(),
        })
    }
}

pub struct TemperatureDeviationRule;
impl AnomalyRule for TemperatureDeviationRule {
    fn evaluate(&self, _: &RawBatchData, ctx: &BatchAnalysisContext) -> Option<ProblematicComparison> {
        let max_dev = ctx.setpoint_vs_actual.max_abs_deviation_c?;
        (max_dev > 3.0).then(|| ProblematicComparison {
            category: "Temperature Deviation".to_string(),
            severity: if max_dev > 8.0 { "HIGH" } else { "MEDIUM" }.to_string(),
            description: "Deviasi suhu aktual (temp_pv) terhadap setpoint (temp_sp) melebihi ambang 3°C.".to_string(),
            expected_or_baseline: "Selisih |PV - SP| <= 2.0°C".to_string(),
            actual_observed: format!(
                "Maks deviasi {:.2}°C (overshoot {:.2}°C, undershoot {:.2}°C)",
                max_dev,
                ctx.setpoint_vs_actual.max_overshoot_c.unwrap_or(0.0),
                ctx.setpoint_vs_actual.max_undershoot_c.unwrap_or(0.0)
            ),
        })
    }
}

pub struct SensorMismatchRule;
impl AnomalyRule for SensorMismatchRule {
    fn evaluate(&self, _: &RawBatchData, ctx: &BatchAnalysisContext) -> Option<ProblematicComparison> {
        let sensor_diff = ctx.setpoint_vs_actual.avg_sensor_diff_t1_t2_c?;
        (sensor_diff > 2.0).then(|| ProblematicComparison {
            category: "Sensor Mismatch".to_string(),
            severity: "MEDIUM".to_string(),
            description: "Perbedaan pembacaan rata-rata antara temp_pv dan temp_pt100_t2 cukup besar.".to_string(),
            expected_or_baseline: "Selisih sensor T1 vs T2 <= 2.0°C".to_string(),
            actual_observed: format!("Rata-rata selisih {:.2}°C", sensor_diff),
        })
    }
}

pub struct WaterMismatchRule;
impl AnomalyRule for WaterMismatchRule {
    fn evaluate(&self, _: &RawBatchData, ctx: &BatchAnalysisContext) -> Option<ProblematicComparison> {
        let (Some(db_w), Some(pl_w)) = (
            ctx.water_consumption.actual_water_db_liters,
            ctx.water_consumption.actual_water_payload_liters,
        ) else {
            return None;
        };
        ((db_w - pl_w).abs() > 1.0).then(|| ProblematicComparison {
            category: "Water Data Mismatch".to_string(),
            severity: "LOW".to_string(),
            description: "Nilai konsumsi air berbeda antara batch_consumptions dan payload_json.batch_summary.".to_string(),
            expected_or_baseline: format!("batch_summary.WaterL = {:.2} L", pl_w),
            actual_observed: format!("batch_consumptions.water_liters = {:.2} L", db_w),
        })
    }
}

pub struct WaterAnomalyRule;
impl AnomalyRule for WaterAnomalyRule {
    fn evaluate(&self, _: &RawBatchData, ctx: &BatchAnalysisContext) -> Option<ProblematicComparison> {
        let diff_pct = ctx.water_consumption.diff_percent?;
        (diff_pct.abs() > 15.0).then(|| ProblematicComparison {
            category: "Water Consumption Anomaly".to_string(),
            severity: if diff_pct > 50.0 { "HIGH" } else { "MEDIUM" }.to_string(),
            description: "Konsumsi air aktual menyimpang >15% dari target/teoritis.".to_string(),
            expected_or_baseline: format!(
                "{:.2} L",
                ctx.water_consumption.effective_target_liters.unwrap_or(0.0)
            ),
            actual_observed: format!(
                "{:.2} L (selisih {:+.2}%)",
                ctx.water_consumption.effective_actual_liters.unwrap_or(0.0),
                diff_pct
            ),
        })
    }
}

pub struct ProcessInterruptionRule;
impl AnomalyRule for ProcessInterruptionRule {
    fn evaluate(&self, _: &RawBatchData, ctx: &BatchAnalysisContext) -> Option<ProblematicComparison> {
        (ctx.payload_json_summary.total_step_repeats > 0 || ctx.time_analysis.total_interventions > 0)
            .then(|| ProblematicComparison {
                category: "Process Interruptions".to_string(),
                severity: "MEDIUM".to_string(),
                description: "Terjadi pengulangan step atau intervensi operator selama proses batch.".to_string(),
                expected_or_baseline: "0 step repeats, 0 intervensi".to_string(),
                actual_observed: format!(
                    "{} step repeats, {} intervensi operator, {} setpoint overrides",
                    ctx.payload_json_summary.total_step_repeats,
                    ctx.time_analysis.total_interventions,
                    ctx.payload_json_summary.setpoint_overrides_count
                ),
            })
    }
}

pub struct AlarmsRecordedRule;
impl AnomalyRule for AlarmsRecordedRule {
    fn evaluate(&self, raw: &RawBatchData, _: &BatchAnalysisContext) -> Option<ProblematicComparison> {
        if raw.alarms.is_empty() {
            return None;
        }
        let uncleared_alarms = raw.alarms.iter().filter(|a| a.cleared_at.is_none()).count();
        Some(ProblematicComparison {
            category: "Alarms Recorded".to_string(),
            severity: if uncleared_alarms > 0 { "HIGH" } else { "MEDIUM" }.to_string(),
            description: "Terdapat alarm selama batch berlangsung.".to_string(),
            expected_or_baseline: "0 alarm".to_string(),
            actual_observed: format!(
                "{} total alarm ({} belum berstatus cleared)",
                raw.alarms.len(),
                uncleared_alarms
            ),
        })
    }
}
