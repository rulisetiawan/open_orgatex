import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import { ArrowLeft } from 'lucide-react';
import Segmented, { CONTROL } from '../components/UI/Segmented';
import MachineSelect from '../components/Machines/MachineSelect';
import ProgramPicker from '../components/Programs/ProgramPicker';
import { TOOL_BUTTON } from '../components/Programs/ProgramHeader';
import { useToast } from '../context/ToastContext';
import { usePrograms } from '../hooks/usePrograms';
import {
  blankSteps, cleanMachine, editorPath, errorText, isValidProgramNo, loadProgram, nextProgramNo, programKey, reindexSteps,
} from '../utils/programs';

/** Start, isi air, suhu, End: memakai fungsi yang benar-benar ada di mesin. */
async function standardSteps(machine) {
  const { data } = await axios.get(`/api/programs/machine-workspace/${encodeURIComponent(machine)}/config`);
  const funcs = data?.functions || {};
  const main = Object.values(funcs).filter((f) => Array.isArray(f.lines) && f.lines.includes(1));
  const find = (ids, word) =>
    ids.map((id) => funcs[id]).find(Boolean) || main.find((f) => (f.name || '').toLowerCase().includes(word));
  const toStep = (label, f) => {
    const params = (f.parameters || []).slice(0, 6).map((p) => Number(p.default || 0));
    while (params.length < 6) params.push(0);
    return { label: `${label} (${f.name})`, functions: [{ function_id: Number(f.id), name: f.name, column: 1, flags: 0, params }] };
  };
  const fill = find(['713', '722', '22'], 'fill');
  const temp = find(['141', '811'], 'temp');
  const [start, end] = blankSteps();
  return reindexSteps([start, ...(fill ? [toStep('Pengisian Air', fill)] : []), ...(temp ? [toStep('Kontrol Suhu', temp)] : []), end]);
}

const Field = ({ label, htmlFor, children }) => (
  <div className="grid gap-1.5 sm:grid-cols-[120px_1fr] sm:items-center">
    <label htmlFor={htmlFor} className="text-xs text-body dark:text-bodydark">{label}</label>
    <div>{children}</div>
  </div>
);

export default function ProgramNew() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { toast } = useToast();
  const { programs, machines, loading, machine: lastMachine, setMachine: remember } = usePrograms();

  const fromMachine = cleanMachine(params.get('machine'));
  const fromNo = params.get('from');
  const [pickedMachine, setPickedMachine] = useState(fromMachine);
  const [typedNo, setTypedNo] = useState(null);
  const [name, setName] = useState('');
  const [start, setStart] = useState(fromNo ? 'COPY' : 'BLANK');
  const [source, setSource] = useState(null);
  const [view, setView] = useState('grid');
  const [opening, setOpening] = useState(false);

  const machine = pickedMachine || lastMachine;
  // Selama belum diketik, nomor mengikuti nomor kosong berikutnya di mesin terpilih
  const no = typedNo ?? (loading ? '' : nextProgramNo(programs, machine));
  const taken = programs.find((p) => programKey(p.machine_code, p.program_number) === programKey(machine, no));

  const pickSource = (p) => {
    setSource(p);
    setName((prev) => (!prev || prev.endsWith(' COPY') ? `${(p.program_name || '').slice(0, 15).trim()} COPY` : prev));
  };

  useEffect(() => {
    if (!fromNo || source) return;
    const found = programs.find((p) => programKey(p.machine_code, p.program_number) === programKey(fromMachine, fromNo));
    if (found) pickSource(found);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [programs]);

  const ready = machine && isValidProgramNo(no) && !taken && (start !== 'COPY' || source);

  const handleOpen = async (e) => {
    e.preventDefault();
    if (!ready) return;
    setOpening(true);
    try {
      const steps =
        start === 'COPY'
          ? (await loadProgram(source.program_number, source.machine_code)).steps
          : start === 'STANDARD'
            ? await standardSteps(machine)
            : blankSteps();
      remember(machine);
      navigate(editorPath(view, no, machine), {
        state: { draft: { programNo: Number(no), programName: name.trim() || `PROGRAM ${no}`, machineCode: machine, steps } },
      });
    } catch (err) {
      toast.error(`Gagal menyiapkan program: ${errorText(err)}`);
      setOpening(false);
    }
  };

  return (
    <form onSubmit={handleOpen} className="mx-auto max-w-xl space-y-4">
      <div className="flex items-center gap-3">
        <button type="button" onClick={() => navigate('/programs')} aria-label="Kembali ke daftar program" className={`${TOOL_BUTTON} w-8 !px-0`}>
          <ArrowLeft className="h-4 w-4" />
        </button>
        <h2 className="text-xl font-semibold tracking-tight text-black dark:text-white">Program baru</h2>
      </div>

      <div className="space-y-4 rounded-2xl border border-stroke bg-white p-5 dark:border-strokedark dark:bg-boxdark">
        <Field label="Mesin" htmlFor="new-machine">
          <MachineSelect id="new-machine" machines={machines} value={machine} onChange={setPickedMachine} className="w-44" />
        </Field>
        <Field label="Nomor" htmlFor="new-no">
          <input
            id="new-no"
            type="number"
            min={1}
            max={9999}
            value={no}
            onChange={(e) => setTypedNo(e.target.value)}
            className={`${CONTROL} w-44 px-3 tabular-nums outline-none focus:border-primary ${taken ? '!border-danger' : ''}`}
          />
          {taken && <p className="mt-1 text-[11px] text-danger">Sudah dipakai "{taken.program_name}" di mesin {machine}.</p>}
        </Field>
        <Field label="Nama" htmlFor="new-name">
          <input
            id="new-name"
            type="text"
            maxLength={20}
            value={name}
            onChange={(e) => setName(e.target.value.toUpperCase())}
            placeholder={no ? `PROGRAM ${no}` : ''}
            className={`${CONTROL} w-full px-3 outline-none focus:border-primary`}
          />
        </Field>
        <Field label="Mulai dari">
          <Segmented
            label="Mulai dari"
            value={start}
            onChange={setStart}
            options={[
              { value: 'BLANK', label: 'Kosong', title: 'Hanya Program Start dan Program End' },
              { value: 'STANDARD', label: 'Standar', title: 'Start, isi air, suhu, End' },
              { value: 'COPY', label: 'Salin program' },
            ]}
          />
        </Field>
        {start === 'COPY' && (
          loading
            ? <p className="py-6 text-center text-xs text-body dark:text-bodydark">Memuat program…</p>
            : <ProgramPicker programs={programs} machines={machines} value={source} onChange={pickSource} initialMachine={machine} />
        )}
        <Field label="Buka sebagai">
          <Segmented
            label="Buka sebagai"
            value={view}
            onChange={setView}
            options={[{ value: 'grid', label: 'Grid' }, { value: 'edit', label: 'Daftar langkah' }]}
          />
        </Field>
      </div>

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={!ready || opening}
          className="h-9 rounded-lg bg-primary px-5 text-sm font-medium text-white transition-colors hover:bg-primary/90 disabled:opacity-40"
        >
          {opening ? 'Menyiapkan…' : 'Susun program'}
        </button>
      </div>
    </form>
  );
}
