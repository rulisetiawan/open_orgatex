/** Pilihan teks sebuah parameter (misal jenis air), urut nilainya. Kosong bila parameternya angka biasa. */
export function getChoicesForParam(paramDef, textChoices) {
  if (paramDef?.scale?.mode !== 16) return [];
  const group = paramDef.scale2?.text_group ?? paramDef.scale.text_table_id;
  return [...(textChoices?.[String(group)] || [])].sort((a, b) => a.value - b.value);
}

const formatNumber = (value) => {
  if (value === null || value === undefined || value === '') return '–';
  const num = Number(value);
  return Number.isNaN(num) ? String(value) : String(Number(num.toFixed(2)));
};

/**
 * Parameter sebuah fungsi siap tampil: [{ index, label, text, unit }].
 * Nama, satuan, dan pilihan teks diambil dari TYPECONF mesin, lewat definition_id.
 */
export function describeParams(fn, fnDef, parameters, textChoices) {
  const values = fn.params || [];
  const defs = fnDef?.parameters || [];
  // Berkas program bisa memuat angka sisa di luar parameter fungsinya; sama seperti di editor, itu dilewati
  const indexes = fnDef ? [...defs.keys()] : [...values.keys()].filter((i) => Number(values[i]) !== 0);
  return indexes.map((index) => {
    const def = parameters?.[String(defs[index]?.definition_id)];
    const value = values[index] ?? defs[index]?.default ?? 0;
    const choice = getChoicesForParam(def, textChoices).find((c) => Number(c.value) === Number(value));
    const name = def?.name?.trim() || `Parameter ${index + 1}`;
    return {
      index,
      label: name.charAt(0).toUpperCase() + name.slice(1),
      text: choice?.label || choice?.text || formatNumber(value),
      unit: choice ? '' : def?.unit || '',
    };
  });
}

/** Nama langkah, atau kosong bila isinya hanya mengulang nomornya ("Langkah 6"). */
export const stepTitle = (step, stepNo) => {
  const label = String(step.label || '').trim();
  return label.toLowerCase() === `langkah ${stepNo}` ? '' : label;
};
