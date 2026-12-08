use da_batch_core::application::formatter::opt_f64;
use da_batch_core::domain::BatchAnalysisContext;

pub fn format_cli_report(ctx: &BatchAnalysisContext) -> String {
    let mut s = String::new();
    s.push_str("============================================================\n");
    s.push_str(&format!("ANALISIS BATCH: {}\n", ctx.batch_query));
    s.push_str("============================================================\n");
    s.push_str(&format!(
        "Asset / Mesin : {} | Status: {} | Progress: {}\n",
        ctx.metadata.asset_id.as_deref().unwrap_or("-"),
        ctx.metadata.run_status.as_deref().unwrap_or("-"),
        opt_f64(ctx.metadata.progress_percent, "%"),
    ));
    s.push_str(&format!(
        "Recipe        : {} | Customer: {} | Fabric: {}\n",
        ctx.metadata.recipe_code.as_deref().unwrap_or("-"),
        ctx.metadata.customer.as_deref().unwrap_or("-"),
        ctx.metadata.fabric_type.as_deref().unwrap_or("-"),
    ));
    s.push_str(&format!(
        "Payload JSON  : total_steps={:?}, current_step={:?}, repeats={}, interventions={}, overrides={}\n",
        ctx.payload_json_summary.total_steps,
        ctx.payload_json_summary.current_step,
        ctx.payload_json_summary.total_step_repeats,
        ctx.payload_json_summary.intervention_count,
        ctx.payload_json_summary.setpoint_overrides_count,
    ));
    s.push_str(&format!(
        "\n--- Setpoint vs Actual (Sumber: {}) ---\n",
        ctx.setpoint_vs_actual.data_source
    ));
    s.push_str(&format!(
        "Titik Kurva   : {} | Avg SP: {} | Avg PV: {}\n",
        ctx.setpoint_vs_actual.total_cyclic_points,
        opt_f64(ctx.setpoint_vs_actual.avg_temp_sp_c, " °C"),
        opt_f64(ctx.setpoint_vs_actual.avg_temp_pv_c, " °C"),
    ));
    s.push_str(&format!(
        "Deviasi Suhu  : Avg |PV-SP|={} | Max={} | Overshoot={} | Undershoot={}\n",
        opt_f64(ctx.setpoint_vs_actual.avg_abs_deviation_c, " °C"),
        opt_f64(ctx.setpoint_vs_actual.max_abs_deviation_c, " °C"),
        opt_f64(ctx.setpoint_vs_actual.max_overshoot_c, " °C"),
        opt_f64(ctx.setpoint_vs_actual.max_undershoot_c, " °C"),
    ));
    s.push_str(&format!(
        "Di Luar Tol   : {} titik ({}) | Selisih Sensor T1-T2: {}\n",
        ctx.setpoint_vs_actual.out_of_tolerance_points,
        opt_f64(ctx.setpoint_vs_actual.out_of_tolerance_percent, "%"),
        opt_f64(ctx.setpoint_vs_actual.avg_sensor_diff_t1_t2_c, " °C"),
    ));
    s.push_str("\n--- Perbedaan Waktu & Penyebab ---\n");
    s.push_str(&format!(
        "Durasi Aktual : Kurva={} | SCADA Run={} | Runtime={}\n",
        opt_f64(ctx.time_analysis.actual_curve_duration_min, " mnt"),
        opt_f64(ctx.time_analysis.scada_run_duration_min, " mnt"),
        opt_f64(ctx.time_analysis.consumption_runtime_min, " mnt"),
    ));
    s.push_str(&format!(
        "Est. Resep    : {} | Selisih (Aktual - Resep): {}\n",
        opt_f64(ctx.time_analysis.estimated_recipe_duration_min, " mnt"),
        opt_f64(ctx.time_analysis.time_diff_actual_vs_recipe_min, " mnt"),
    ));
    s.push_str(&format!(
        "Intervensi    : {} | Alarm: {} (total durasi {:.2} mnt)\n",
        ctx.time_analysis.total_interventions,
        ctx.time_analysis.total_alarms,
        ctx.time_analysis.total_alarm_duration_min,
    ));
    if !ctx.payload_json_summary.embedded_interventions.is_empty() {
        for iv in &ctx.payload_json_summary.embedded_interventions {
            s.push_str(&format!("  * {}\n", iv));
        }
    }
    if !ctx.time_analysis.top_step_overruns.is_empty() {
        s.push_str("Step Molor    :\n");
        for ov in &ctx.time_analysis.top_step_overruns {
            let cmt = ov
                .comment
                .as_deref()
                .map(|c| format!(" [{}]", c))
                .unwrap_or_default();
            s.push_str(&format!(
                "  * Step {} ({}{}): rencana {:.0} mnt -> aktual {:.0} mnt (+{:.0} mnt)\n",
                ov.step_no, ov.step_name, cmt, ov.planned_min, ov.actual_min, ov.diff_min
            ));
        }
    }
    s.push_str("\n--- Konsumsi Air & Utilitas ---\n");
    s.push_str(&format!(
        "Air Aktual    : DB={} | Payload Summary={} | Flowmeter (COUNTER_PV)={} | Tank Fill (QUANTITY_L_PV)={}\n",
        opt_f64(ctx.water_consumption.actual_water_db_liters, " L"),
        opt_f64(ctx.water_consumption.actual_water_payload_liters, " L"),
        opt_f64(ctx.water_consumption.actual_water_flowmeter_liters, " L"),
        opt_f64(ctx.water_consumption.main_tank_fill_total_liters, " L"),
    ));
    s.push_str(&format!(
        "Target Air    : Resep (Sum Step)={} | Header (1x Bath)={} | Teoritis (Berat*LR)={} | Selisih={} ({})\n",
        opt_f64(ctx.water_consumption.target_water_recipe_steps_liters, " L"),
        opt_f64(ctx.water_consumption.target_water_header_liters, " L"),
        opt_f64(ctx.water_consumption.theoretical_water_from_lr_liters, " L"),
        opt_f64(ctx.water_consumption.diff_liters, " L"),
        opt_f64(ctx.water_consumption.diff_percent, "%"),
    ));
    s.push_str(&format!(
        "Air/kg Kain   : {} | Listrik: {} | Steam: {}\n",
        opt_f64(ctx.water_consumption.water_per_kg_fabric, " L/kg"),
        opt_f64(ctx.water_consumption.power_kwh, " kWh"),
        opt_f64(ctx.water_consumption.steam_kg, " kg"),
    ));
    s.push_str("\n--- Data Bermasalah ---\n");
    if ctx.problematic_data.is_empty() {
        s.push_str("Tidak ada anomali signifikan terdeteksi.\n");
    } else {
        for (i, p) in ctx.problematic_data.iter().enumerate() {
            s.push_str(&format!(
                "{}. [{}][{}] {} (Target: {} | Aktual: {})\n",
                i + 1,
                p.severity,
                p.category,
                p.description,
                p.expected_or_baseline,
                p.actual_observed
            ));
        }
    }
    s
}
