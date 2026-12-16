/**
 * Salin, tempel, pindah, dan kosongkan blok pada grid program. Semua fungsi murni.
 * Program Start dan Program End tidak pernah ikut disalin, ditimpa, atau dilewati.
 */
const clone = (value) => JSON.parse(JSON.stringify(value));
const reindex = (steps) => steps.map((s, i) => ({ ...s, step_no: i + 1 }));
const column = (fn) => Number(fn.column || 1);
const isEdge = (fn) => column(fn) === 1 && [1, 2].includes(Number(fn.function_id));
const hasMain = (step, id) => Boolean(step?.functions?.some((f) => column(f) === 1 && Number(f.function_id) === id));

export const isEdgeStep = (step) => Boolean(step?.functions?.some(isEdge));

/** Langkah boleh disisipkan setelah Program Start dan sebelum Program End. */
const clampInsert = (steps, at) => {
  const first = hasMain(steps[0], 1) ? 1 : 0;
  const last = hasMain(steps[steps.length - 1], 2) ? steps.length - 1 : steps.length;
  return Math.max(Math.min(first, last), Math.min(at, last));
};

const noOperation = (name = 'No Operation') => ({
  function_id: 3, name, column: 1, flags: 0, params: [], param_formulas: {}
});

const setFunctions = (step, functions) => ({
  ...step,
  functions: [...functions].sort((a, b) => column(a) - column(b))
});

/** rect: { from, to, slots } dengan from/to indeks langkah (inklusif). */
export function copyCells(steps, rect) {
  const cells = [];
  for (let i = rect.from; i <= rect.to; i += 1) {
    (steps[i]?.functions || []).forEach((fn) => {
      if (rect.slots.includes(column(fn)) && !isEdge(fn)) {
        cells.push({ offset: i - rect.from, label: column(fn) === 1 ? steps[i].label || '' : '', fn: clone(fn) });
      }
    });
  }
  return { kind: 'cells', width: rect.to - rect.from + 1, cells };
}

/** Slot 1 tidak boleh kosong, jadi diisi No Operation. */
export function clearCells(steps, rect, nopName) {
  let cleared = 0;
  const next = steps.map((step, i) => {
    if (i < rect.from || i > rect.to) return step;
    const hit = (fn) => rect.slots.includes(column(fn)) && !isEdge(fn);
    const removed = (step.functions || []).filter(hit);
    if (removed.length === 0) return step;
    cleared += removed.filter((f) => Number(f.function_id) !== 3).length;
    const kept = step.functions.filter((fn) => !hit(fn));
    if (removed.some((f) => column(f) === 1)) kept.push(noOperation(nopName));
    return setFunctions(step, kept);
  });
  return { steps: next, cleared };
}

/**
 * Tempel mulai langkah `at`, pada slot yang sama. Kotak kosong di blok tidak menghapus isi tujuan.
 * Bila melewati akhir program, langkah baru ditambahkan sebelum Program End.
 */
export function pasteCells(steps, clip, at, { isAllowed, nopName } = {}) {
  const next = [...steps];
  const end = hasMain(next[next.length - 1], 2) ? next.length - 1 : next.length;
  const start = Math.max(0, Math.min(at, end));
  const added = Math.max(0, start + clip.width - end);
  next.splice(end, 0, ...Array.from({ length: added }, () => ({ step_no: 0, label: '', functions: [noOperation(nopName)] })));

  let placed = 0;
  let replaced = 0;
  let skipped = 0;
  clip.cells.forEach(({ offset, label, fn }) => {
    const step = next[start + offset];
    const slot = column(fn);
    const old = (step.functions || []).find((f) => column(f) === slot);
    if ((old && isEdge(old)) || (isAllowed && !isAllowed(fn.function_id, slot))) {
      skipped += 1;
      return;
    }
    if (old && Number(old.function_id) !== 3) replaced += 1;
    placed += 1;
    next[start + offset] = {
      ...setFunctions(step, [...(step.functions || []).filter((f) => f !== old), clone(fn)]),
      label: step.label || label
    };
  });
  return { steps: reindex(next), from: start, to: start + clip.width - 1, placed, replaced, skipped, added };
}

/** Pindah atau salin blok kotak sejauh `delta` langkah. */
export function shiftCells(steps, rect, delta, { copy = false, ...options } = {}) {
  const clip = copyCells(steps, rect);
  const base = copy ? steps : clearCells(steps, rect, options.nopName).steps;
  return pasteCells(base, clip, rect.from + delta, options);
}

export function insertSteps(steps, list, at) {
  const added = clone(list.filter((s) => !isEdgeStep(s)));
  const index = clampInsert(steps, at);
  const next = [...steps];
  next.splice(index, 0, ...added);
  return { steps: reindex(next), indices: added.map((_, i) => index + i) };
}

/** Pindahkan langkah ke celah `at` (indeks pada susunan sebelum dipindah). */
export function moveSteps(steps, indices, at) {
  const moving = indices.filter((i) => !isEdgeStep(steps[i]));
  const gap = clampInsert(steps, at);
  const rest = steps.filter((_, i) => !moving.includes(i));
  const index = gap - moving.filter((i) => i < gap).length;
  rest.splice(index, 0, ...moving.map((i) => steps[i]));
  return { steps: reindex(rest), indices: moving.map((_, i) => index + i) };
}
