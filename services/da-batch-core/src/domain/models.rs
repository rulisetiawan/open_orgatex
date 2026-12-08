use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::FromRow;

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct ScadaBatchProcessRun {
    pub asset_id: String,
    pub batch_no: String,
    pub batch_ref: Option<String>,
    pub recipe_code: Option<String>,
    pub run_status: Option<String>,
    pub started_at: Option<DateTime<Utc>>,
    pub ended_at: Option<DateTime<Utc>>,
    pub updated_at: Option<DateTime<Utc>>,
    pub progress_percent: Option<f64>,
    pub payload_json: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct ScadaTelemetrySample {
    pub source_ts: DateTime<Utc>,
    pub tag_code: String,
    pub value_number: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct CyclicRecord {
    pub log_timestamp: DateTime<Utc>,
    pub machine_no: Option<String>,
    pub batch_ref_no: Option<String>,
    pub step_no: Option<i32>,
    pub temp_pv: Option<f64>,
    pub temp_sp: Option<f64>,
    pub temp_pt100_t2: Option<f64>,
    pub pump_speed_percent: Option<f64>,
    pub reel_speed_mpm: Option<f64>,
    pub vessel_pressure_bar: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct IwHistorianRecord {
    pub time: DateTime<Utc>,
    pub step_no: Option<i32>,
    pub tag_name: String,
    pub value: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct BatchConsumption {
    pub batch_ref_no: Option<String>,
    pub machine_no: Option<String>,
    pub recorded_at: Option<DateTime<Utc>>,
    pub water_liters: Option<f64>,
    pub power_kwh: Option<f64>,
    pub steam_kg: Option<f64>,
    pub runtime_minutes: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct BatchHeader {
    pub batch_ref_no: Option<String>,
    pub batch_no: Option<String>,
    pub machine_no: Option<String>,
    pub customer: Option<String>,
    pub article: Option<String>,
    pub color_name: Option<String>,
    pub recipe_name: Option<String>,
    pub fabric_weight_kg: Option<f64>,
    pub liquor_ratio: Option<f64>,
    pub total_water_l: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct OperatorIntervention {
    pub machine_no: Option<String>,
    pub batch_no: Option<String>,
    pub step_no: Option<i32>,
    pub timestamp: Option<DateTime<Utc>>,
    pub trigger_source: Option<String>,
    pub parameter_name: Option<String>,
    pub unit: Option<String>,
    pub value_before: Option<f64>,
    pub value_after: Option<f64>,
    pub delta: Option<f64>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct DatalogAlarm {
    pub batch_ref_no: Option<String>,
    pub machine_no: Option<String>,
    pub alarm_timestamp: Option<DateTime<Utc>>,
    pub alarm_code: Option<i32>,
    pub alarm_text: Option<String>,
    pub step_no: Option<i32>,
    pub severity: Option<String>,
    pub cleared_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Default)]
pub struct RawBatchData {
    pub process_run: Option<ScadaBatchProcessRun>,
    pub telemetry_samples: Vec<ScadaTelemetrySample>,
    pub cyclic_records: Vec<CyclicRecord>,
    pub iw_records: Vec<IwHistorianRecord>,
    pub consumptions: Vec<BatchConsumption>,
    pub header: Option<BatchHeader>,
    pub interventions: Vec<OperatorIntervention>,
    pub alarms: Vec<DatalogAlarm>,
}

impl RawBatchData {
    pub fn is_empty(&self) -> bool {
        self.process_run.is_none()
            && self.telemetry_samples.is_empty()
            && self.cyclic_records.is_empty()
            && self.iw_records.is_empty()
            && self.consumptions.is_empty()
            && self.header.is_none()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct RecentBatchRow {
    pub asset_id: String,
    pub batch_no: String,
    pub batch_ref: Option<String>,
    pub recipe_code: Option<String>,
    pub run_status: Option<String>,
    pub progress_percent: Option<f64>,
    pub started_at: Option<DateTime<Utc>>,
    pub ended_at: Option<DateTime<Utc>>,
    pub updated_at: Option<DateTime<Utc>>,
}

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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RagHit {
    pub doc_name: String,
    pub section: String,
    pub score: f64,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RagDocSummary {
    pub doc_name: String,
    pub chunk_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TranslatedIntent {
    pub intent: String,
    pub batch_no: Option<String>,
    pub asset_id: Option<String>,
    pub limit: Option<i64>,
    pub search_query: String,
    pub used_llm: bool,
}

#[derive(Debug, Clone)]
pub struct LlmEndpointInfo {
    pub url: String,
    pub model: String,
}

#[derive(Debug, Clone)]
pub struct LlmResponse {
    pub content: String,
    pub url: String,
    pub model: String,
}
