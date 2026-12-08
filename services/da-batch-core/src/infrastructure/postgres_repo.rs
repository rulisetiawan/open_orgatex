use crate::domain::{
    BatchConsumption, BatchHeader, CyclicRecord, DatalogAlarm, IwHistorianRecord,
    OperatorIntervention, RawBatchData, RecentBatchRow, ScadaBatchProcessRun,
    ScadaTelemetrySample,
};
use crate::ports::{BatchDataReader, RecentBatchReader};
use anyhow::{Context, Result};
use async_trait::async_trait;
use chrono::Utc;
use sqlx::{postgres::PgPoolOptions, PgPool};

pub struct PostgresBatchRepository {
    scada_pool: PgPool,
    jetflow_pool: PgPool,
}

impl PostgresBatchRepository {
    pub async fn connect_read_only(scada_url: &str, jetflow_url: &str) -> Result<Self> {
        let (scada_pool, jetflow_pool) = tokio::try_join!(
            connect_pool(scada_url, "pt_smm_scada"),
            connect_pool(jetflow_url, "pt_smm_jetflow"),
        )?;
        Ok(Self {
            scada_pool,
            jetflow_pool,
        })
    }

    pub async fn health_check(&self) -> (bool, bool) {
        tokio::join!(
            async { sqlx::query("SELECT 1").execute(&self.scada_pool).await.is_ok() },
            async { sqlx::query("SELECT 1").execute(&self.jetflow_pool).await.is_ok() },
        )
    }
}

async fn connect_pool(url: &str, name: &str) -> Result<PgPool> {
    PgPoolOptions::new()
        .max_connections(6)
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

#[async_trait]
impl BatchDataReader for PostgresBatchRepository {
    async fn fetch_batch_data(
        &self,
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
        .fetch_optional(&self.scada_pool)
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

        let telemetry_fut = async {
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
                    return sqlx::query_as::<_, ScadaTelemetrySample>(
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
                    .fetch_all(&self.scada_pool)
                    .await
                    .context("Failed querying pt_smm_scada.telemetry_sample");
                }
            }
            Ok(Vec::new())
        };

        let cyclic_fut = async {
            sqlx::query_as::<_, CyclicRecord>(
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
            .fetch_all(&self.jetflow_pool)
            .await
            .context("Failed querying pt_smm_jetflow.datalog_cyclic_records")
        };

        let iw_fut = async {
            let rows = sqlx::query_as::<_, IwHistorianRecord>(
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
            .fetch_all(&self.jetflow_pool)
            .await
            .unwrap_or_default();
            Ok::<_, anyhow::Error>(rows)
        };

        let consumptions_fut = async {
            sqlx::query_as::<_, BatchConsumption>(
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
            .fetch_all(&self.jetflow_pool)
            .await
            .context("Failed querying pt_smm_jetflow.batch_consumptions")
        };

        let header_fut = async {
            sqlx::query_as::<_, BatchHeader>(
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
            .fetch_optional(&self.jetflow_pool)
            .await
            .context("Failed querying pt_smm_jetflow.batch_headers")
        };

        let interventions_fut = async {
            sqlx::query_as::<_, OperatorIntervention>(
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
            .fetch_all(&self.jetflow_pool)
            .await
            .context("Failed querying pt_smm_jetflow.operator_interventions")
        };

        let alarms_fut = async {
            sqlx::query_as::<_, DatalogAlarm>(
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
            .fetch_all(&self.jetflow_pool)
            .await
            .context("Failed querying pt_smm_jetflow.datalog_alarms")
        };

        let (
            telemetry_samples,
            cyclic_records,
            iw_records,
            consumptions,
            header,
            interventions,
            alarms,
        ) = tokio::try_join!(
            telemetry_fut,
            cyclic_fut,
            iw_fut,
            consumptions_fut,
            header_fut,
            interventions_fut,
            alarms_fut,
        )?;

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
}

#[async_trait]
impl RecentBatchReader for PostgresBatchRepository {
    async fn fetch_recent_batches(
        &self,
        asset_filter: Option<&str>,
        limit: i64,
    ) -> Result<Vec<RecentBatchRow>> {
        let clamped = limit.clamp(1, 25);
        sqlx::query_as::<_, RecentBatchRow>(
            r#"
            SELECT
                asset_id,
                batch_no,
                batch_ref,
                recipe_code,
                run_status,
                progress_percent::float8 AS progress_percent,
                started_at::timestamptz AS started_at,
                ended_at::timestamptz AS ended_at,
                updated_at::timestamptz AS updated_at
            FROM batch_process_run
            WHERE ($1::text IS NULL OR asset_id = $1)
            ORDER BY updated_at DESC NULLS LAST
            LIMIT $2
            "#,
        )
        .bind(asset_filter)
        .bind(clamped)
        .fetch_all(&self.scada_pool)
        .await
        .context("Failed querying recent batches from pt_smm_scada.batch_process_run")
    }
}
