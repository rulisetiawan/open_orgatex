use super::helpers::round2;
use crate::domain::{CyclicRecord, SetpointVsActualSummary, StepTempStats};
use std::collections::BTreeMap;

pub fn analyze_setpoint_vs_actual(
    data_source: &str,
    records: &[CyclicRecord],
) -> SetpointVsActualSummary {
    let total_points = records.len();
    if total_points == 0 {
        return SetpointVsActualSummary {
            data_source: data_source.to_string(),
            total_cyclic_points: 0,
            avg_temp_sp_c: None,
            avg_temp_pv_c: None,
            avg_abs_deviation_c: None,
            max_abs_deviation_c: None,
            max_overshoot_c: None,
            max_undershoot_c: None,
            out_of_tolerance_points: 0,
            out_of_tolerance_percent: None,
            avg_sensor_diff_t1_t2_c: None,
            worst_steps: Vec::new(),
            per_step_stats: Vec::new(),
        };
    }

    let mut sp_sum = 0.0;
    let mut sp_cnt = 0usize;
    let mut pv_sum = 0.0;
    let mut pv_cnt = 0usize;
    let mut abs_dev_sum = 0.0;
    let mut dev_cnt = 0usize;
    let mut max_abs_dev = 0.0f64;
    let mut max_overshoot = 0.0f64;
    let mut max_undershoot = 0.0f64;
    let mut oot_points = 0usize;
    let mut t1_t2_diff_sum = 0.0;
    let mut t1_t2_cnt = 0usize;

    struct StepAcc {
        first_ts: chrono::DateTime<chrono::Utc>,
        last_ts: chrono::DateTime<chrono::Utc>,
        points: usize,
        sp_sum: f64,
        sp_cnt: usize,
        pv_sum: f64,
        pv_cnt: usize,
        max_dev: f64,
        has_dev: bool,
    }

    let mut step_map: BTreeMap<i32, StepAcc> = BTreeMap::new();

    for rec in records {
        if let Some(sp) = rec.temp_sp {
            sp_sum += sp;
            sp_cnt += 1;
        }
        if let Some(pv) = rec.temp_pv {
            pv_sum += pv;
            pv_cnt += 1;
        }
        if let (Some(pv), Some(sp)) = (rec.temp_pv, rec.temp_sp) {
            let diff = pv - sp;
            let abs_diff = diff.abs();
            abs_dev_sum += abs_diff;
            dev_cnt += 1;
            if abs_diff > max_abs_dev {
                max_abs_dev = abs_diff;
            }
            if diff > max_overshoot {
                max_overshoot = diff;
            }
            if -diff > max_undershoot {
                max_undershoot = -diff;
            }
            if abs_diff > 2.0 {
                oot_points += 1;
            }
        }
        if let (Some(pv), Some(t2)) = (rec.temp_pv, rec.temp_pt100_t2) {
            t1_t2_diff_sum += (pv - t2).abs();
            t1_t2_cnt += 1;
        }

        let step = rec.step_no.unwrap_or(0);
        let entry = step_map.entry(step).or_insert_with(|| StepAcc {
            first_ts: rec.log_timestamp,
            last_ts: rec.log_timestamp,
            points: 0,
            sp_sum: 0.0,
            sp_cnt: 0,
            pv_sum: 0.0,
            pv_cnt: 0,
            max_dev: 0.0,
            has_dev: false,
        });
        if rec.log_timestamp < entry.first_ts {
            entry.first_ts = rec.log_timestamp;
        }
        if rec.log_timestamp > entry.last_ts {
            entry.last_ts = rec.log_timestamp;
        }
        entry.points += 1;
        if let Some(sp) = rec.temp_sp {
            entry.sp_sum += sp;
            entry.sp_cnt += 1;
        }
        if let Some(pv) = rec.temp_pv {
            entry.pv_sum += pv;
            entry.pv_cnt += 1;
        }
        if let (Some(pv), Some(sp)) = (rec.temp_pv, rec.temp_sp) {
            let abs_d = (pv - sp).abs();
            if !entry.has_dev || abs_d > entry.max_dev {
                entry.max_dev = abs_d;
                entry.has_dev = true;
            }
        }
    }

    let per_step_stats: Vec<StepTempStats> = step_map
        .into_iter()
        .map(|(step_no, acc)| {
            let dur_min = (acc.last_ts - acc.first_ts).num_seconds() as f64 / 60.0;
            StepTempStats {
                step_no,
                points: acc.points,
                duration_minutes: round2(dur_min),
                avg_sp_c: (acc.sp_cnt > 0).then(|| round2(acc.sp_sum / acc.sp_cnt as f64)),
                avg_pv_c: (acc.pv_cnt > 0).then(|| round2(acc.pv_sum / acc.pv_cnt as f64)),
                max_deviation_c: acc.has_dev.then(|| round2(acc.max_dev)),
            }
        })
        .collect();

    let mut worst_steps = per_step_stats.clone();
    worst_steps.sort_by(|a, b| {
        b.max_deviation_c
            .unwrap_or(0.0)
            .partial_cmp(&a.max_deviation_c.unwrap_or(0.0))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    worst_steps.truncate(5);

    SetpointVsActualSummary {
        data_source: data_source.to_string(),
        total_cyclic_points: total_points,
        avg_temp_sp_c: (sp_cnt > 0).then(|| round2(sp_sum / sp_cnt as f64)),
        avg_temp_pv_c: (pv_cnt > 0).then(|| round2(pv_sum / pv_cnt as f64)),
        avg_abs_deviation_c: (dev_cnt > 0).then(|| round2(abs_dev_sum / dev_cnt as f64)),
        max_abs_deviation_c: (dev_cnt > 0).then(|| round2(max_abs_dev)),
        max_overshoot_c: (dev_cnt > 0).then(|| round2(max_overshoot)),
        max_undershoot_c: (dev_cnt > 0).then(|| round2(max_undershoot)),
        out_of_tolerance_points: oot_points,
        out_of_tolerance_percent: (dev_cnt > 0)
            .then(|| round2((oot_points as f64 / dev_cnt as f64) * 100.0)),
        avg_sensor_diff_t1_t2_c: (t1_t2_cnt > 0)
            .then(|| round2(t1_t2_diff_sum / t1_t2_cnt as f64)),
        worst_steps,
        per_step_stats,
    }
}
