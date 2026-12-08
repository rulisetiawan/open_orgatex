use crate::domain::{BatchAnalysisContext, RagHit};

pub fn opt_f64(v: Option<f64>, unit: &str) -> String {
    match v {
        Some(x) => format!("{:.2}{}", x, unit),
        None => "-".to_string(),
    }
}

pub fn format_batch_facts_compact(ctx: &BatchAnalysisContext) -> String {
    let mut s = String::new();
    s.push_str(&format!(
        "Batch: {} | Mesin: {} | Status: {} | Progress: {}\n",
        ctx.batch_query,
        ctx.metadata.asset_id.as_deref().unwrap_or("-"),
        ctx.metadata.run_status.as_deref().unwrap_or("-"),
        opt_f64(ctx.metadata.progress_percent, "%"),
    ));
    s.push_str(&format!(
        "Recipe: {} | Customer: {} | Fabric: {}\n",
        ctx.metadata.recipe_code.as_deref().unwrap_or("-"),
        ctx.metadata.customer.as_deref().unwrap_or("-"),
        ctx.metadata.fabric_type.as_deref().unwrap_or("-"),
    ));
    s.push_str(&format!(
        "Suhu SP vs PV ({}): Titik={} | Avg SP={} | Avg PV={} | Avg |PV-SP|={} | Max={} | Overshoot={} | Undershoot={} | Di luar tol={} ({})\n",
        ctx.setpoint_vs_actual.data_source,
        ctx.setpoint_vs_actual.total_cyclic_points,
        opt_f64(ctx.setpoint_vs_actual.avg_temp_sp_c, " °C"),
        opt_f64(ctx.setpoint_vs_actual.avg_temp_pv_c, " °C"),
        opt_f64(ctx.setpoint_vs_actual.avg_abs_deviation_c, " °C"),
        opt_f64(ctx.setpoint_vs_actual.max_abs_deviation_c, " °C"),
        opt_f64(ctx.setpoint_vs_actual.max_overshoot_c, " °C"),
        opt_f64(ctx.setpoint_vs_actual.max_undershoot_c, " °C"),
        ctx.setpoint_vs_actual.out_of_tolerance_points,
        opt_f64(ctx.setpoint_vs_actual.out_of_tolerance_percent, "%"),
    ));
    s.push_str(&format!(
        "Waktu: Aktual Kurva={} | SCADA Run={} | Est. Resep={} | Selisih={} | Intervensi={} | Alarm={}\n",
        opt_f64(ctx.time_analysis.actual_curve_duration_min, " mnt"),
        opt_f64(ctx.time_analysis.scada_run_duration_min, " mnt"),
        opt_f64(ctx.time_analysis.estimated_recipe_duration_min, " mnt"),
        opt_f64(ctx.time_analysis.time_diff_actual_vs_recipe_min, " mnt"),
        ctx.time_analysis.total_interventions,
        ctx.time_analysis.total_alarms,
    ));
    if !ctx.payload_json_summary.embedded_interventions.is_empty() {
        s.push_str("Intervensi/Skip:\n");
        for iv in &ctx.payload_json_summary.embedded_interventions {
            s.push_str(&format!("  * {}\n", iv));
        }
    }
    if !ctx.time_analysis.top_step_overruns.is_empty() {
        s.push_str("Step Molor:\n");
        for ov in &ctx.time_analysis.top_step_overruns {
            s.push_str(&format!(
                "  * Step {} ({}): rencana {:.0} mnt -> aktual {:.0} mnt (+{:.0} mnt)\n",
                ov.step_no, ov.step_name, ov.planned_min, ov.actual_min, ov.diff_min
            ));
        }
    }
    s.push_str(&format!(
        "Air: Flowmeter={} | Tank Fill={} | Target Resep={} | Header={} | Selisih={} ({}) | Air/kg={}\n",
        opt_f64(ctx.water_consumption.actual_water_flowmeter_liters, " L"),
        opt_f64(ctx.water_consumption.main_tank_fill_total_liters, " L"),
        opt_f64(ctx.water_consumption.target_water_recipe_steps_liters, " L"),
        opt_f64(ctx.water_consumption.target_water_header_liters, " L"),
        opt_f64(ctx.water_consumption.diff_liters, " L"),
        opt_f64(ctx.water_consumption.diff_percent, "%"),
        opt_f64(ctx.water_consumption.water_per_kg_fabric, " L/kg"),
    ));
    if !ctx.problematic_data.is_empty() {
        s.push_str("Anomali:\n");
        for (i, p) in ctx.problematic_data.iter().enumerate() {
            s.push_str(&format!(
                "  {}. [{}][{}] {} (Target: {} | Aktual: {})\n",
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

pub fn format_fallback_answer(facts_text: &str, refs: &[RagHit]) -> String {
    let mut out = String::from(facts_text);
    if !refs.is_empty() {
        out.push_str("\n\n--- Referensi SOP / RAG Terkait ---\n");
        for (i, r) in refs.iter().enumerate() {
            out.push_str(&format!(
                "{}. [{} | {}]\n{}\n\n",
                i + 1,
                r.doc_name,
                r.section,
                r.content
            ));
        }
    }
    out
}
