import React, { useMemo } from 'react';
import { ChevronDown } from 'lucide-react';
import { CONTROL } from '../UI/Segmented';
import { groupByLane, OTHER_LANE } from '../../utils/machineLane';
import { cleanMachine, WORKSPACE_MACHINES } from '../../utils/programs';

/**
 * Pilihan mesin berkelompok per lane. `programs` (opsional) menambah jumlah program per mesin
 * dan kode yang punya program tetapi tidak terdaftar sebagai mesin.
 */
const MachineSelect = ({ machines, programs = [], value, onChange, allowAll = false, disabled = false, className = '', id }) => {
  const { groups, unregistered, counts } = useMemo(() => {
    const tally = new Map();
    programs.forEach((p) => {
      const code = cleanMachine(p.machine_code);
      tally.set(code, (tally.get(code) || 0) + 1);
    });
    const registered = new Set(machines.map((m) => cleanMachine(m.machine_no)));
    const extra = new Set([...WORKSPACE_MACHINES, ...tally.keys(), ...(value && value !== 'ALL' ? [value] : [])]);
    return {
      groups: groupByLane(machines),
      unregistered: [...extra].filter((code) => code && !registered.has(code)).sort(),
      counts: tally,
    };
  }, [machines, programs, value]);

  const option = (code) => (
    <option key={code} value={code}>
      {counts.get(code) ? `${code} · ${counts.get(code)} program` : code}
    </option>
  );

  return (
    <span className={`relative inline-flex ${className}`}>
      <select
        id={id}
        value={value}
        disabled={disabled}
        aria-label="Mesin"
        onChange={(e) => onChange(e.target.value)}
        className={`${CONTROL} w-full cursor-pointer appearance-none pl-3 pr-8 outline-none disabled:opacity-50`}
      >
        {!value && <option value="">Pilih mesin</option>}
        {allowAll && <option value="ALL">Semua mesin</option>}
        {groups.map(({ lane, items }) => (
          <optgroup key={lane} label={lane === OTHER_LANE ? lane : `Lane ${lane}`}>
            {items.map((m) => option(cleanMachine(m.machine_no)))}
          </optgroup>
        ))}
        {unregistered.length > 0 && <optgroup label="Belum terdaftar">{unregistered.map(option)}</optgroup>}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-body dark:text-bodydark" />
    </span>
  );
};

export default MachineSelect;
