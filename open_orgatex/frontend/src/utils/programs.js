import axios from 'axios';

export const cleanMachine = (code) =>
  String(code || '').trim().toUpperCase().replace(/^MESIN_/, '');

/** Punya folder konfigurasi sendiri, tetapi bisa saja belum ada di tabel mesin. */
export const WORKSPACE_MACHINES = ['16F', '17F'];

/** Nomor yang sama di mesin berbeda adalah program berbeda. */
export const programKey = (machine, no) => `${cleanMachine(machine)}:${Number(no)}`;

export const prgFile = (no) => `M_${String(no).padStart(4, '0')}.PRG`;

export const isValidProgramNo = (no) => {
  const n = Number(no);
  return Number.isInteger(n) && n >= 1 && n <= 9999;
};

/** Nomor kosong berikutnya setelah nomor terbesar di mesin itu (atau celah pertama bila 9999 terpakai). */
export function nextProgramNo(programs, machine) {
  const code = cleanMachine(machine);
  const used = new Set(
    programs
      .filter((p) => cleanMachine(p.machine_code) === code)
      .map((p) => Number(p.program_number))
      .filter(isValidProgramNo)
  );
  let no = used.size > 0 ? Math.max(...used) + 1 : 1;
  if (no > 9999) {
    no = 1;
    while (used.has(no) && no < 9999) no += 1;
  }
  return no;
}

export const blankSteps = () => [
  {
    step_no: 1,
    label: 'Mulai Siklus Mesin',
    functions: [{ function_id: 1, name: 'Program Start', column: 1, flags: 0, params: [], param_formulas: {} }],
  },
  {
    step_no: 2,
    label: 'Selesai Siklus',
    functions: [{ function_id: 2, name: 'Program End', column: 1, flags: 0, params: [], param_formulas: {} }],
  },
];

export const reindexSteps = (list) => (list || []).map((step, i) => ({ ...step, step_no: i + 1 }));

const isMain = (step, functionId) =>
  step?.functions?.some((f) => Number(f.column || 1) === 1 && Number(f.function_id) === functionId);

/** Sisipkan langkah program lain sebelum Program End, tanpa Start/End milik sumbernya. */
export function appendSteps(current, imported) {
  const added = [...imported];
  if (isMain(added[0], 1)) added.shift();
  if (isMain(added[added.length - 1], 2)) added.pop();
  const end = isMain(current[current.length - 1], 2) ? current.length - 1 : current.length;
  return reindexSteps([...current.slice(0, end), ...added, ...current.slice(end)]);
}

export const errorText = (err) => err.response?.data?.detail || err.message;

/** Ambil satu program dalam bentuk yang dipakai editor. */
export async function loadProgram(no, machine) {
  const machineCode = cleanMachine(machine);
  const { data } = await axios.get(`/api/programs/${no}`, { params: { machine_code: machineCode } });
  const found = cleanMachine(data.machine_code);
  if (found && found !== machineCode) throw new Error(`Program ${no} tidak ada di mesin ${machineCode}.`);
  const steps = [...(data.steps || [])].sort((a, b) => (a.step_no || 0) - (b.step_no || 0));
  return {
    programNo: Number(no),
    programName: data.program_name || `PROGRAM ${no}`,
    machineCode,
    steps: steps.length > 0 ? reindexSteps(steps) : blankSteps(),
  };
}

export const editorPath = (view, no, machine) =>
  `/programs/${no}/${view}?machine=${encodeURIComponent(cleanMachine(machine))}`;
