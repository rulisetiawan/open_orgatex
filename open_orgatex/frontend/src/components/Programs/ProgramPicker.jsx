import React, { useMemo, useState } from 'react';
import { Check, Search } from 'lucide-react';
import { CONTROL } from '../UI/Segmented';
import MachineSelect from '../Machines/MachineSelect';
import { cleanMachine, programKey } from '../../utils/programs';

const LIMIT = 100;

/** Pilih satu program: mesin dulu, lalu cari. value/onChange memakai objek program. */
const ProgramPicker = ({ programs, machines, value, onChange, initialMachine, excludeKey }) => {
  const [machine, setMachine] = useState(() =>
    programs.some((p) => cleanMachine(p.machine_code) === initialMachine) ? initialMachine : 'ALL'
  );
  const [search, setSearch] = useState('');

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase();
    return programs.filter((p) => {
      if (machine !== 'ALL' && cleanMachine(p.machine_code) !== machine) return false;
      if (programKey(p.machine_code, p.program_number) === excludeKey) return false;
      return !q || String(p.program_number).includes(q) || (p.program_name || '').toLowerCase().includes(q);
    });
  }, [programs, machine, search, excludeKey]);

  const selectedKey = value && programKey(value.machine_code, value.program_number);

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <MachineSelect machines={machines} programs={programs} value={machine} onChange={setMachine} allowAll className="w-40 shrink-0" />
        <label className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-body dark:text-bodydark" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari nomor atau nama"
            aria-label="Cari program"
            className={`${CONTROL} w-full pl-8 pr-3 outline-none focus:border-primary`}
          />
        </label>
      </div>
      <ul role="listbox" aria-label="Program" className="h-64 overflow-y-auto rounded-xl border border-stroke p-1 dark:border-strokedark">
        {matches.length === 0 && <li className="p-6 text-center text-xs text-body dark:text-bodydark">Tidak ada program yang cocok.</li>}
        {matches.slice(0, LIMIT).map((p) => {
          const key = programKey(p.machine_code, p.program_number);
          const active = key === selectedKey;
          return (
            <li key={key} role="option" aria-selected={active}>
              <button
                type="button"
                onClick={() => onChange(p)}
                className={`flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                  active ? 'bg-primary/10 text-primary' : 'text-black hover:bg-gray-100 dark:text-white dark:hover:bg-meta-4'
                }`}
              >
                <span className="w-9 shrink-0 tabular-nums opacity-70">{String(p.program_number).padStart(4, '0')}</span>
                <span className="min-w-0 flex-1 truncate font-medium">{p.program_name}</span>
                <span className="shrink-0 text-[11px] opacity-70">
                  {machine === 'ALL' && `${cleanMachine(p.machine_code)} · `}
                  {p.total_steps || '–'} langkah
                </span>
                <Check className={`h-3.5 w-3.5 shrink-0 ${active ? '' : 'invisible'}`} />
              </button>
            </li>
          );
        })}
        {matches.length > LIMIT && (
          <li className="p-2 text-center text-[11px] text-body dark:text-bodydark">
            {LIMIT} dari {matches.length} program. Persempit dengan pencarian.
          </li>
        )}
      </ul>
    </div>
  );
};

export default ProgramPicker;
