/** Nomor mesin berformat nomor + lane ("10B" = lane B nomor 10). Yang lain (DA01, M_95) masuk "Lainnya". */
export const OTHER_LANE = 'Lainnya';

export function machineLane(machineNo) {
  const match = /^(\d+)([A-Z])$/i.exec(String(machineNo || '').trim());
  return match ? { lane: match[2].toUpperCase(), no: Number(match[1]) } : { lane: OTHER_LANE, no: null };
}

const byLane = (a, b) => {
  if (a === b) return 0;
  if (a === OTHER_LANE) return 1;
  if (b === OTHER_LANE) return -1;
  return a.localeCompare(b);
};

/** Lane A-Z, lalu nomor mesin; mesin di luar pola lane paling akhir. */
export function compareByLane(a, b) {
  const x = machineLane(a.machine_no);
  const y = machineLane(b.machine_no);
  return (
    byLane(x.lane, y.lane) ||
    (x.no ?? 0) - (y.no ?? 0) ||
    String(a.machine_no || '').localeCompare(String(b.machine_no || ''), undefined, { numeric: true })
  );
}

export function groupByLane(machines) {
  const groups = new Map();
  [...machines].sort(compareByLane).forEach((m) => {
    const { lane } = machineLane(m.machine_no);
    if (!groups.has(lane)) groups.set(lane, []);
    groups.get(lane).push(m);
  });
  return Array.from(groups, ([lane, items]) => ({ lane, items }));
}
