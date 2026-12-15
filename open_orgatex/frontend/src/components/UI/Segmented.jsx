import React from 'react';

/** Gaya kontrol toolbar (select, input, tombol) yang tingginya sama dengan Segmented. */
export const CONTROL =
  'h-8 rounded-lg border border-stroke bg-white text-xs text-black hover:bg-gray-100 dark:border-strokedark dark:bg-boxdark dark:text-white dark:hover:bg-meta-4 transition-colors';

/** Pilihan berjajar bergaya iOS. options: [{ value, label, count?, dot?, title? }] */
const Segmented = ({ options, value, onChange, label }) => (
  <div
    role="group"
    aria-label={label}
    className="flex h-8 max-w-full items-center gap-0.5 overflow-x-auto rounded-xl bg-black/5 p-1 dark:bg-white/10"
  >
    {options.map((o) => {
      const active = o.value === value;
      return (
        <button
          key={o.value}
          type="button"
          aria-pressed={active}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={`inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs transition-colors ${
            active
              ? 'bg-white text-black shadow-xs dark:bg-slate-700 dark:text-white'
              : 'text-body hover:text-black dark:text-bodydark dark:hover:text-white'
          }`}
        >
          {o.dot && <span className={`h-2 w-2 rounded-full ${o.dot}`} />}
          {o.label}
          {o.count != null && <span className="text-[11px] tabular-nums opacity-60">{o.count}</span>}
        </button>
      );
    })}
  </div>
);

export default Segmented;
