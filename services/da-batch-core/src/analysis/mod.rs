pub mod anomaly;
pub mod curve;
pub mod helpers;
pub mod payload;
pub mod temperature;
pub mod time;
pub mod water;

use crate::domain::{BatchAnalysisContext, RawBatchData};
use crate::ports::AnomalyRule;

pub struct BatchAnalyzer {
    rules: Vec<Box<dyn AnomalyRule>>,
}

impl Default for BatchAnalyzer {
    fn default() -> Self {
        Self::new(anomaly::default_anomaly_rules())
    }
}

impl BatchAnalyzer {
    pub fn new(rules: Vec<Box<dyn AnomalyRule>>) -> Self {
        Self { rules }
    }

    pub fn analyze(&self, batch_query: &str, raw: &RawBatchData) -> BatchAnalysisContext {
        let payload = raw
            .process_run
            .as_ref()
            .and_then(|r| r.payload_json.as_ref());

        let metadata = payload::extract_metadata(raw, payload);
        let payload_json_summary = payload::extract_payload_summary(payload);
        let (curve_source, effective_curve) = curve::build_effective_curve(raw, &payload_json_summary);
        let setpoint_vs_actual =
            temperature::analyze_setpoint_vs_actual(&curve_source, &effective_curve);
        let time_analysis = time::analyze_time_and_causes(
            raw,
            &effective_curve,
            &payload_json_summary,
            &setpoint_vs_actual,
        );
        let water_consumption = water::analyze_water_consumption(raw, payload, &metadata);

        let mut ctx = BatchAnalysisContext {
            batch_query: batch_query.to_string(),
            metadata,
            payload_json_summary,
            setpoint_vs_actual,
            time_analysis,
            water_consumption,
            problematic_data: Vec::new(),
        };

        ctx.problematic_data = self
            .rules
            .iter()
            .filter_map(|rule| rule.evaluate(raw, &ctx))
            .collect();

        ctx
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::{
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
            "batch_summary": { "WaterL": 1000.0 }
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

        let analyzer = BatchAnalyzer::default();
        let ctx = analyzer.analyze("B001", &raw);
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
            ..Default::default()
        };

        let ctx = BatchAnalyzer::default().analyze("PKM153", &raw);
        assert_eq!(ctx.setpoint_vs_actual.data_source, "pt_smm_scada.telemetry_sample");
        assert_eq!(ctx.setpoint_vs_actual.total_cyclic_points, 2);
        assert_eq!(ctx.setpoint_vs_actual.avg_temp_sp_c, Some(90.0));
        assert_eq!(ctx.setpoint_vs_actual.avg_temp_pv_c, Some(91.0));
        assert_eq!(ctx.setpoint_vs_actual.max_abs_deviation_c, Some(4.0));
        assert_eq!(ctx.time_analysis.scada_run_duration_min, Some(236.97));
    }
}
