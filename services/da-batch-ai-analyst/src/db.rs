use anyhow::{Context, Result};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{postgres::PgPoolOptions, FromRow, PgPool};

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

#[derive(Debug, Clone)]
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

pub async fn connect_read_only(url: &str, name: &str) -> Result<PgPool> {
    PgPoolOptions::new()
        .max_connections(3)
        .after_connect(|conn, _meta| {
            Box::pin(async move {
                sqlx::query("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY;")
                    .execute(conn)
                    .await?;
                Ok(())
            })
        })
        .connect(url)
        .await
        .with_context(|| format!("Failed to connect read-only to database {name}"))
}

pub async fn fetch_batch_data(
    scada_pool: &PgPool,
    jetflow_pool: &PgPool,
    batch_query: &str,
    asset_filter: Option<&str>,
) -> Result<RawBatchData> {
    let process_run: Option<ScadaBatchProcessRun> = sqlx::query_as(
        r#"
        SELECT
            asset_id,
            batch_no,
            batch_ref,
            recipe_code,
            run_status,
            started_at::timestamptz AS started_at,
            ended_at::timestamptz AS ended_at,
            updated_at::timestamptz AS updated_at,
            progress_percent::float8 AS progress_percent,
            payload_json
        FROM batch_process_run
        WHERE (batch_no = $1 OR batch_ref = $1)
          AND ($2::text IS NULL OR asset_id = $2)
        ORDER BY updated_at DESC NULLS LAST
        LIMIT 1
        "#,
    )
    .bind(batch_query)
    .bind(asset_filter)
    .fetch_optional(scada_pool)
    .await
    .context("Failed querying pt_smm_scada.batch_process_run")?;

    let mut key1 = batch_query.to_string();
    let mut key2 = batch_query.to_string();
    let mut asset_id_opt = asset_filter.map(|s| s.to_string());
    if let Some(ref run) = process_run {
        key1 = run.batch_no.clone();
        if let Some(ref br) = run.batch_ref {
            if !br.trim().is_empty() {
                key2 = br.clone();
            }
        }
        if asset_id_opt.is_none() {
            asset_id_opt = Some(run.asset_id.clone());
        }
    }

    let mut telemetry_samples: Vec<ScadaTelemetrySample> = Vec::new();
    if let Some(ref run) = process_run {
        if let Some(start_ts) = run.started_at {
            let end_ts = run
                .ended_at
                .or(run.updated_at)
                .unwrap_or_else(Utc::now);
            let tag_codes = vec![
                format!("SMM.{}.MAIN_TANK.TEMPERATURE_PV", run.asset_id),
                format!("SMM.{}.MAIN_TANK.TEMPERATURE_SV", run.asset_id),
                format!("SMM.{}.PROCESS.STEP_CODE", run.asset_id),
                format!("SMM.{}.MACHINE.PROCESS_STEP_CODE", run.asset_id),
                format!("SMM.{}.MAIN_MOTOR.SPEED_PV", run.asset_id),
                format!("SMM.{}.MAIN_TANK.LEVEL_PV", run.asset_id),
                format!("SMM.{}.MAIN_TANK.QUANTITY_L_PV", run.asset_id),
                format!("SMM.{}.SERVICE_TANK.LEVEL_L_PV", run.asset_id),
                format!("SMM.{}.WATER_INLET.COUNTER_PV", run.asset_id),
                format!("SMM.{}.HMI.INTERVENT_ST", run.asset_id),
                format!("SMM.{}.MACHINE.RUN_ST", run.asset_id),
                format!("SMM.{}.MACHINE.PAUSE_ST", run.asset_id),
            ];
            telemetry_samples = sqlx::query_as(
                r#"
                SELECT
                    source_ts::timestamptz AS source_ts,
                    tag_code,
                    value_number::float8 AS value_number
                FROM telemetry_sample
                WHERE asset_id = $1
                  AND source_ts >= $2
                  AND source_ts <= $3
                  AND tag_code = ANY($4)
                ORDER BY source_ts ASC
                "#,
            )
            .bind(&run.asset_id)
            .bind(start_ts)
            .bind(end_ts)
            .bind(&tag_codes)
            .fetch_all(scada_pool)
            .await
            .context("Failed querying pt_smm_scada.telemetry_sample")?;
        }
    }

    let cyclic_records: Vec<CyclicRecord> = sqlx::query_as(
        r#"
        SELECT
            log_timestamp::timestamptz AS log_timestamp,
            machine_no,
            batch_ref_no,
            step_no::int4 AS step_no,
            temp_pv::float8 AS temp_pv,
            temp_sp::float8 AS temp_sp,
            temp_pt100_t2::float8 AS temp_pt100_t2,
            pump_speed_percent::float8 AS pump_speed_percent,
            reel_speed_mpm::float8 AS reel_speed_mpm,
            vessel_pressure_bar::float8 AS vessel_pressure_bar
        FROM datalog_cyclic_records
        WHERE batch_ref_no = $1 OR batch_ref_no = $2
        ORDER BY log_timestamp ASC
        "#,
    )
    .bind(&key1)
    .bind(&key2)
    .fetch_all(jetflow_pool)
    .await
    .context("Failed querying pt_smm_jetflow.datalog_cyclic_records")?;

    // Fallback/complement historian from datalog_iw_records (key temperature PV & SV tags)
    let iw_records: Vec<IwHistorianRecord> = sqlx::query_as(
        r#"
        SELECT
            time::timestamptz AS time,
            step_no::int4 AS step_no,
            tag_name,
            value::float8 AS value
        FROM datalog_iw_records
        WHERE (batch_no = $1 OR batch_no = $2)
          AND ($3::text IS NULL OR asset_id = $3)
          AND (tag_name ILIKE '%MAIN_TANK.TEMPERATURE_PV' OR tag_name ILIKE '%MAIN_TANK.TEMPERATURE_SV')
        ORDER BY time ASC
        "#,
    )
    .bind(&key1)
    .bind(&key2)
    .bind(asset_id_opt.as_deref())
    .fetch_all(jetflow_pool)
    .await
    .unwrap_or_default();

    let consumptions: Vec<BatchConsumption> = sqlx::query_as(
        r#"
        SELECT
            batch_ref_no,
            machine_no,
            recorded_at::timestamptz AS recorded_at,
            water_liters::float8 AS water_liters,
            power_kwh::float8 AS power_kwh,
            steam_kg::float8 AS steam_kg,
            runtime_minutes::float8 AS runtime_minutes
        FROM batch_consumptions
        WHERE batch_ref_no = $1 OR batch_ref_no = $2
        ORDER BY recorded_at DESC NULLS LAST
        "#,
    )
    .bind(&key1)
    .bind(&key2)
    .fetch_all(jetflow_pool)
    .await
    .context("Failed querying pt_smm_jetflow.batch_consumptions")?;

    let header: Option<BatchHeader> = sqlx::query_as(
        r#"
        SELECT
            batch_ref_no,
            batch_no,
            machine_no,
            customer,
            article,
            color_name,
            recipe_name,
            fabric_weight_kg::float8 AS fabric_weight_kg,
            liquor_ratio::float8 AS liquor_ratio,
            total_water_l::float8 AS total_water_l
        FROM batch_headers
        WHERE batch_ref_no = $1 OR batch_ref_no = $2 OR batch_no = $1 OR batch_no = $2
        LIMIT 1
        "#,
    )
    .bind(&key1)
    .bind(&key2)
    .fetch_optional(jetflow_pool)
    .await
    .context("Failed querying pt_smm_jetflow.batch_headers")?;

    let interventions: Vec<OperatorIntervention> = sqlx::query_as(
        r#"
        SELECT
            machine_no,
            batch_no,
            step_no::int4 AS step_no,
            timestamp::timestamptz AS timestamp,
            trigger_source,
            parameter_name,
            unit,
            value_before::float8 AS value_before,
            value_after::float8 AS value_after,
            delta::float8 AS delta,
            notes
        FROM operator_interventions
        WHERE batch_no = $1 OR batch_no = $2
        ORDER BY timestamp ASC NULLS LAST
        "#,
    )
    .bind(&key1)
    .bind(&key2)
    .fetch_all(jetflow_pool)
    .await
    .context("Failed querying pt_smm_jetflow.operator_interventions")?;

    let alarms: Vec<DatalogAlarm> = sqlx::query_as(
        r#"
        SELECT
            batch_ref_no,
            machine_no,
            alarm_timestamp::timestamptz AS alarm_timestamp,
            alarm_code::int4 AS alarm_code,
            alarm_text,
            step_no::int4 AS step_no,
            severity,
            cleared_at::timestamptz AS cleared_at
        FROM datalog_alarms
        WHERE batch_ref_no = $1 OR batch_ref_no = $2
        ORDER BY alarm_timestamp ASC NULLS LAST
        "#,
    )
    .bind(&key1)
    .bind(&key2)
    .fetch_all(jetflow_pool)
    .await
    .context("Failed querying pt_smm_jetflow.datalog_alarms")?;

    Ok(RawBatchData {
        process_run,
        telemetry_samples,
        cyclic_records,
        iw_records,
        consumptions,
        header,
        interventions,
        alarms,
    })
}
