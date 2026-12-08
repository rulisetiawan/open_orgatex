use super::helpers::{json_f64, parse_leading_f64, round2};
use crate::domain::{BatchMetadata, RawBatchData, WaterConsumptionSummary};
use serde_json::Value;

fn sum_positive_tag_deltas(
    raw: &RawBatchData,
    tag_suffix: &str,
    min_step_delta: f64,
) -> Option<f64> {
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

pub fn analyze_water_consumption(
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
