import React from 'react';

// Nama dan satuan tiap parameter batch. `field` = kolom tabel yang sudah menampilkan nilai yang sama.
const PARAMS = {
  program_code: { label: 'Kode program', field: 'batch_no' },
  program_name: { label: 'Nama program', field: 'recipe_name' },
  customer_name: { label: 'Customer', field: 'customer' },
  fabric_type: { label: 'Jenis kain', field: 'article' },
  color_name: { label: 'Warna', field: 'color_name' },
  weight_kg: { label: 'Berat', unit: 'kg', field: 'fabric_weight_kg' },
  length_m: { label: 'Panjang', unit: 'm', field: 'fabric_length' },
  liquor_ratio: { label: 'Liquor ratio', field: 'liquor_ratio' },
  water_volume_l: { label: 'Volume air', unit: 'L', field: 'total_water_l' },
  order_no: { label: 'No. order' },
  started_at: { label: 'Mulai' },
  speed_set_mpm: { label: 'Kecepatan kain', unit: 'm/min' },
  main_pump_speed_pct: { label: 'Pompa utama', unit: '%' },
  nozzle: { label: 'Nozzle' },
  cycle_time_min: { label: 'Cycle time', unit: 'min' },
  soda_addition_l: { label: 'Soda', unit: 'L' },
  salt_addition_l: { label: 'Salt', unit: 'L' },
  dyestuff_addition_l: { label: 'Dyestuff', unit: 'L' },
  water_addition_l: { label: 'Tambahan air', unit: 'L' },
  res_moisture_pct: { label: 'Sisa kelembapan', unit: '%' },
  fabric_width_cm: { label: 'Lebar kain', unit: 'cm' },
  11: { label: 'Cycle time', unit: 'min' },
  12: { label: 'Nozzle' },
  13: { label: 'Pompa utama', unit: '%' },
  15: { label: 'Soda', unit: 'L' },
  16: { label: 'Salt', unit: 'L' },
  17: { label: 'Dyestuff', unit: 'L' },
  18: { label: 'Tambahan air', unit: 'L' },
  20: { label: 'Lebar kain', unit: 'cm' },
};

const ORDER = Object.keys(PARAMS).filter((k) => Number.isNaN(Number(k)));
const rank = (key) => {
  const i = ORDER.indexOf(key);
  return i >= 0 ? i : 100 + (Number(key) || 900);
};

const isNumeric = (v) => v !== '' && v != null && !Number.isNaN(Number(v));

// Kolom tabel kadang membulatkan (1227.56 -> 1227), jadi selisih di bawah 1 dianggap sama
const sameValue = (a, b) =>
  isNumeric(a) && isNumeric(b)
    ? Math.abs(Number(a) - Number(b)) < 1
    : String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();

const humanize = (key) =>
  Number.isNaN(Number(key))
    ? key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())
    : `Parameter ${key}`;

const formatValue = (value, unit) => {
  if (value && typeof value === 'object') return JSON.stringify(value);
  const text = String(value);
  const date = /^\d{4}-\d{2}-\d{2}T/.test(text) ? new Date(text) : null;
  if (date && !Number.isNaN(date.getTime())) {
    return date.toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }
  return unit ? `${text} ${unit}` : text;
};

/** Parameter batch sebagai pasangan nama dan nilai; yang kosong, 0, atau sudah ada di kolom lain dilewati. */
const BatchParameters = ({ batch }) => {
  const items = Object.entries(batch.parameters || {})
    .filter(([key, value]) => {
      if (value == null || String(value).trim() === '' || (isNumeric(value) && Number(value) === 0)) return false;
      const field = PARAMS[key]?.field;
      return !(field && sameValue(value, batch[field]));
    })
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));

  if (items.length === 0) return null;

  return (
    // w-0 min-w-full: ikut lebar kolom yang ada, tidak mendorong kolom lain keluar tabel
    <div className="w-0 min-w-full">
    <dl className="mt-2 grid max-w-xl grid-cols-[repeat(auto-fill,minmax(88px,1fr))] gap-x-3 gap-y-1.5">
      {items.map(([key, value]) => (
        <div key={key} className="min-w-0">
          <dt className="truncate text-[10px] leading-tight text-body dark:text-bodydark">
            {PARAMS[key]?.label || humanize(key)}
          </dt>
          <dd className="break-words text-[11px] leading-snug text-black dark:text-white">
            {formatValue(value, PARAMS[key]?.unit)}
          </dd>
        </div>
      ))}
    </dl>
    </div>
  );
};

export default BatchParameters;
