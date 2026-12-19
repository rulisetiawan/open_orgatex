/** Waktu dari server ("2026-11-27 08:49:06", waktu lokal pabrik) ke milidetik. */
export const parseTs = (s) => (s ? new Date(String(s).replace(' ', 'T')).getTime() : NaN);

const pad = (n) => String(n).padStart(2, '0');
export const formatClock = (ms, seconds = false) => {
  if (!Number.isFinite(ms)) return '–';
  const d = new Date(ms);
  return `${pad(d.getHours())}.${pad(d.getMinutes())}${seconds ? `.${pad(d.getSeconds())}` : ''}`;
};
export const formatDateTime = (ms) =>
  Number.isFinite(ms)
    ? new Date(ms).toLocaleString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '–';

export const formatDuration = (sec) => {
  if (!Number.isFinite(sec) || sec < 0) return '–';
  if (sec < 60) return `${Math.round(sec)} dtk`;
  const min = Math.round(sec / 60);
  return min < 60 ? `${min} mnt` : `${Math.floor(min / 60)} j ${min % 60} m`;
};

/**
 * Indeks titik yang dipertahankan bila titiknya terlalu banyak untuk digambar.
 * Per kelompok diambil titik terendah dan tertinggi, jadi puncak dan lembah suhu tidak hilang.
 */
export function decimateIndexes(values, max = 1600) {
  const n = values.length;
  if (n <= max) return null;
  const buckets = Math.floor(max / 2);
  const size = n / buckets;
  const keep = [0];
  for (let b = 0; b < buckets; b += 1) {
    const from = Math.floor(b * size);
    const to = Math.min(n, Math.floor((b + 1) * size));
    let lo = from;
    let hi = from;
    for (let i = from; i < to; i += 1) {
      if (values[i] < values[lo]) lo = i;
      if (values[i] > values[hi]) hi = i;
    }
    keep.push(Math.min(lo, hi), Math.max(lo, hi));
  }
  keep.push(n - 1);
  return [...new Set(keep)].sort((a, b) => a - b);
}
