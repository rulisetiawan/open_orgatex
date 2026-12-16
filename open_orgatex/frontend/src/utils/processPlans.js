import { OTHER_LANE, groupByLane, machineLane } from './machineLane';

export const DYEING = 'celup';

/** Rencana proses di luar celup dalam bentuk batch, supaya kalender dan detailnya sama. */
export const planToBatch = (plan) => ({
  ...plan,
  id: `pp-${plan.id}`,
  plan_id: plan.id,
  recipe_name: plan.article || plan.customer || plan.process_label,
  note1: plan.note,
  parameters: { started_at: plan.started_at },
});

export const processOf = (batch) => batch.process || DYEING;

/** Nama pendek untuk kolom mesin: "Kalender Depan 1" menjadi "Depan 1", "Continuous 2" menjadi "No. 2". */
const shortName = (batch, fallback) => {
  if (!batch.machine_name) return fallback;
  const name = batch.machine_name.replace(batch.process_label, '').trim();
  return /^\d+$/.test(name) ? `No. ${name}` : name;
};

/**
 * Baris kalender per kelompok: lane untuk celup, area untuk proses lain.
 * rows: [{ machine_no, batch, ...}] dengan batch = salah satu batch di baris itu.
 */
export function groupRows(rows, processes, withProcess) {
  const dyeing = groupByLane(rows.filter((r) => processOf(r.batch) === DYEING)).map(({ lane, items }) => {
    const label = lane === OTHER_LANE ? lane : `Lane ${lane}`;
    return {
      key: `${DYEING}|${lane}`,
      label: withProcess ? `Celup · ${label}` : label,
      short: lane,
      items: items.map((r) => ({ ...r, label: r.machine_no })),
    };
  });

  const others = processes.flatMap((process) => {
    const order = new Map(process.machines.map((m, i) => [m.machine_no, i]));
    const areas = [...new Set(process.machines.map((m) => m.area))];
    return [...areas, null]
      .map((area) => ({
        key: `${process.key}|${area || ''}`,
        label: [withProcess && process.label, area || 'Belum dialokasikan'].filter(Boolean).join(' · '),
        short: area || 'Belum dialokasikan',
        items: rows
          .filter((r) => processOf(r.batch) === process.key && (r.batch.area || null) === area)
          .sort((a, b) => (order.get(a.machine_no) ?? 999) - (order.get(b.machine_no) ?? 999))
          .map((r) => ({ ...r, label: shortName(r.batch, r.machine_no) })),
      }))
      .filter((g) => g.items.length > 0);
  });
  return [...dyeing, ...others];
}

/** Kunci kelompok satu batch, sama dengan key dari groupRows. */
export const groupKeyOf = (batch, machineNo) =>
  processOf(batch) === DYEING ? `${DYEING}|${machineLane(machineNo).lane}` : `${processOf(batch)}|${batch.area || ''}`;
