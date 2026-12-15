import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  X,
  Save,
  Calculator,
  GitBranch,
  Plus,
  Trash2,
  Play,
  CheckCircle2,
  AlertTriangle,
  Sliders,
  Globe,
  Sparkles,
  ChevronDown,
  Search,
  ArrowLeft,
} from 'lucide-react';
import api, { getApiErrorMessage } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import typeconfData from '../../data/typeconf_functions.json';
import {
  DEFAULT_BATCH_VARIABLES,
  NUMERIC_VAR_KEYS,
  NUMERIC_OPERATORS,
  TEXT_OPERATORS,
  FABRIC_TYPE_OPTIONS,
  COLOR_SHADE_OPTIONS,
  DYE_TYPE_OPTIONS,
  MATH_FUNC_DOCS,
  evaluateFormulaClient,
  summarizeFormulaIndonesian,
  validateFormulaSyntax,
} from '../../utils/formulaEval';

const ALL_TC_FUNCTIONS = typeconfData.functions || {};
const ALL_TC_PARAMETERS = typeconfData.parameters || {};
const ALL_TC_CHOICES = typeconfData.text_choices || {};

const FORMULA_TYPE_TABS = [
  { id: 'MATH', label: 'Rumus Matematika', desc: 'Hitung langsung (+ − × ÷)', icon: Calculator },
  { id: 'IF_ELSE', label: 'Kondisi', desc: 'Aturan JIKA / MAKA fleksibel', icon: GitBranch },
];

const QUICK_MATH_TOKENS = [
  { label: '+', insert: ' + ', description: 'Penjumlahan (a + b)' },
  { label: '−', insert: ' - ', description: 'Pengurangan (a - b)' },
  { label: '×', insert: ' * ', description: 'Perkalian (a * b)' },
  { label: '÷', insert: ' / ', description: 'Pembagian (a / b)' },
  { label: '(', insert: '(', description: 'Kurung buka untuk mengelompokkan hitungan' },
  { label: ')', insert: ')', description: 'Kurung tutup' },
  { label: 'round()', insert: 'round(, 0)', description: 'round(x, desimal) — Membulatkan angka x ke jumlah desimal tertentu' },
  { label: 'min()', insert: 'min(, )', description: 'min(a, b) — Mengambil nilai paling kecil' },
  { label: 'max()', insert: 'max(, )', description: 'max(a, b) — Mengambil nilai paling besar' },
];

function getDefaultDefinition(type, outputMode, outputs) {
  const outKeys = (outputs || []).map((o) => o.key);
  const emptyMulti = (val = '0') => Object.fromEntries(outKeys.map((k) => [k, val]));

  if (type === 'MATH') {
    return outputMode === 'MULTI'
      ? { expressions: emptyMulti('0') }
      : { expression: 'fabric_weight_kg * liquor_ratio' };
  }
  if (type === 'IF_ELSE') {
    return {
      rules: [
        {
          label: 'Kondisi 1',
          logic: 'AND',
          conditions: [{ var: 'fabric_type', op: 'equals', value: 'POLYESTER' }],
          result_expr: '130',
          outputs: emptyMulti('130'),
        },
      ],
      else_expr: '60',
      else_outputs: emptyMulti('60'),
    };
  }
  if (type === 'RANGE_TABLE') {
    return {
      input_var: 'fabric_weight_kg',
      rows: [
        { min: 0, max: 150, result_expr: '30', outputs: emptyMulti('30'), label: 'Lot Kecil' },
        { min: 150.01, max: 350, result_expr: '45', outputs: emptyMulti('45'), label: 'Lot Sedang' },
        { min: 350.01, max: null, result_expr: '60', outputs: emptyMulti('60'), label: 'Lot Besar' },
      ],
      default_expr: '35',
      default_outputs: emptyMulti('35'),
    };
  }
  // LOOKUP_TABLE
  return {
    input_var: 'fabric_type',
    match_mode: 'contains',
    rows: [
      { match_values: 'POLYESTER, PES', match_mode: 'contains', result_expr: '130', outputs: emptyMulti('130'), label: 'Polyester' },
      { match_values: 'COTTON, CM', match_mode: 'contains', result_expr: '60', outputs: emptyMulti('60'), label: 'Cotton' },
      { match_values: 'RAYON', match_mode: 'contains', result_expr: '50', outputs: emptyMulti('50'), label: 'Rayon' },
    ],
    default_expr: '60',
    default_outputs: emptyMulti('60'),
  };
}

function getParamChoices(paramDef) {
  if (!paramDef || !paramDef.scale || paramDef.scale.mode !== 16) return [];
  const grp = paramDef.scale2?.text_group ?? paramDef.scale?.text_table_id;
  return ALL_TC_CHOICES[String(grp)] || [];
}

const MACHINE_NUMERIC_VARS = DEFAULT_BATCH_VARIABLES.filter(
  (v) => v.type === 'number' && v.group === 'Config Mesin (MACHCONF)'
);
const BATCH_NUMERIC_VARS = DEFAULT_BATCH_VARIABLES.filter(
  (v) => v.type === 'number' && v.group !== 'Config Mesin (MACHCONF)'
);

const isMachconfVarKey = (val) => {
  const s = String(val ?? '').trim();
  return s.startsWith('machine_') || /^mc_(?:[pts]\d+|c[\w]+|lvl\d+_max)$/.test(s);
};

function buildMachconfGroups(catalog = [], vars = {}, searchQuery = '') {
  const q = searchQuery.trim().toLowerCase();
  const groups = [
    {
      title: 'Ringkasan Utama Mesin',
      items: MACHINE_NUMERIC_VARS.map((v) => {
        const val = vars?.[v.key];
        const meta =
          val !== undefined && val !== null && val !== ''
            ? `= ${val}${v.unit ? ` ${v.unit}` : ''}`
            : v.unit || '';
        return {
          key: v.key,
          label: v.label,
          meta,
        };
      }),
    },
  ];
  const byGroup = new Map();
  (catalog || []).forEach((item) => {
    const g = item.group || 'MACHCONF.CNF';
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push({
      key: item.key,
      label: item.label,
      meta: item.value !== undefined && item.value !== null ? `= ${item.value}` : item.key,
    });
  });
  byGroup.forEach((items, title) => groups.push({ title, items }));

  if (!q) return groups;
  return groups
    .map((g) => ({
      ...g,
      items: g.items.filter(
        (it) =>
          it.label.toLowerCase().includes(q) ||
          it.key.toLowerCase().includes(q) ||
          String(it.meta || '').toLowerCase().includes(q)
      ),
    }))
    .filter((g) => g.items.length > 0);
}

/**
 * Mode-switched Value Input:
 * - "Bebas": normal free text / number / formula input with inline autocomplete
 * - "MACHCONF": opens the right-side MACHCONF machine/parameter browser grid
 */
function ValueOrConfigInput({
  value,
  onChange,
  onFocus,
  onOpenMachconfPanel,
  onCloseMachconfPanel,
  machconfCatalog = [],
  simCtx = {},
  machconfMachineNo = '',
  machconfGroupName = '',
  placeholder = 'Angka / teks / rumus',
  inputClassName = '',
  wrapperClassName = 'flex-1 min-w-[160px]',
  isFormulaInput = false,
}) {
  const [mode, setMode] = useState(() => (isMachconfVarKey(value) ? 'machconf' : 'free'));
  const [acOpen, setAcOpen] = useState(false);
  const [acIndex, setAcIndex] = useState(0);
  const [acQuery, setAcQuery] = useState('');
  const [acRange, setAcRange] = useState({ start: 0, end: 0 });
  const boxRef = useRef(null);
  const inputRef = useRef(null);

  const activeCatalog = machconfCatalog;
  const activeVars = simCtx;

  const selectedLabel = useMemo(() => {
    const cur = String(value ?? '').trim();
    if (!cur) return '';
    const sumHit = MACHINE_NUMERIC_VARS.find((v) => v.key === cur);
    if (sumHit) {
      const val = activeVars?.[sumHit.key];
      const valPart =
        val !== undefined && val !== null && val !== ''
          ? ` [= ${val}${sumHit.unit ? ` ${sumHit.unit}` : ''}]`
          : sumHit.unit
            ? ` (${sumHit.unit})`
            : '';
      return `${sumHit.label}${valPart}`;
    }
    const mcHit = (activeCatalog || []).find((it) => it.key === cur);
    if (mcHit) return `${mcHit.label} [= ${mcHit.value}]`;
    return cur;
  }, [value, activeCatalog, activeVars]);

  const extraKnownVars = useMemo(
    () => (activeCatalog || []).map((it) => it.key).filter(Boolean),
    [activeCatalog]
  );

  const validation = useMemo(() => {
    if (!isFormulaInput) return null;
    return validateFormulaSyntax(value, activeVars, extraKnownVars);
  }, [isFormulaInput, value, activeVars, extraKnownVars]);

  const acSuggestions = useMemo(() => {
    if (!isFormulaInput || !acOpen || !acQuery) return [];
    const q = acQuery.toLowerCase();
    const varItems = DEFAULT_BATCH_VARIABLES
      .filter((v) => v.type === 'number')
      .map((v) => ({
        kind: 'var',
        key: v.key,
        insert: v.key,
        label: v.label,
        meta: v.unit || '',
        description: v.description || '',
      }));
    const fnItems = MATH_FUNC_DOCS.map((fn) => ({
      kind: 'fn',
      key: fn.key,
      insert: fn.insert,
      label: fn.signature,
      meta: 'Fungsi',
      description: fn.description,
    }));
    const mcItems = (activeCatalog || []).map((it) => ({
      kind: 'mc',
      key: it.key,
      insert: it.key,
      label: it.label,
      meta: `MACHCONF = ${it.value}`,
      description: it.meta || 'Parameter konfigurasi mesin MACHCONF.CNF',
    }));
    return [...varItems, ...fnItems, ...mcItems]
      .filter(
        (it) =>
          it.key.toLowerCase().includes(q) ||
          it.label.toLowerCase().includes(q)
      )
      .slice(0, 10);
  }, [isFormulaInput, mode, acOpen, acQuery, activeCatalog]);

  const updateAutocompleteFromInput = (text, cursorPos) => {
    if (!isFormulaInput) return;
    const before = String(text ?? '').slice(0, cursorPos);
    const match = before.match(/([a-zA-Z_][a-zA-Z0-9_]*)$/);
    if (match && match[1].length >= 1) {
      setAcQuery(match[1]);
      setAcRange({ start: cursorPos - match[1].length, end: cursorPos });
      setAcOpen(true);
      setAcIndex(0);
    } else {
      setAcOpen(false);
      setAcQuery('');
    }
  };

  const applyAutocompleteItem = (item) => {
    const str = String(value ?? '');
    const nextVal = `${str.slice(0, acRange.start)}${item.insert}${str.slice(acRange.end)}`;
    onChange(nextVal);
    setAcOpen(false);
    setAcQuery('');
    requestAnimationFrame(() => {
      if (inputRef.current) {
        const nextPos = acRange.start + item.insert.length;
        inputRef.current.focus();
        inputRef.current.setSelectionRange(nextPos, nextPos);
      }
    });
  };

  const handleFreeInputKeyDown = (e) => {
    if (!acOpen || acSuggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setAcIndex((prev) => (prev + 1) % acSuggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setAcIndex((prev) => (prev - 1 + acSuggestions.length) % acSuggestions.length);
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      const picked = acSuggestions[acIndex] || acSuggestions[0];
      if (picked) applyAutocompleteItem(picked);
    } else if (e.key === 'Escape') {
      setAcOpen(false);
    }
  };

  return (
    <div ref={boxRef} className={`relative flex flex-col gap-1 ${wrapperClassName}`}>
      <div className="flex items-center gap-1">
        {/* Simple 2-mode pill toggle */}
        <div className="inline-flex shrink-0 rounded border border-stroke dark:border-gray-700 bg-gray-100 dark:bg-slate-800 p-0.5 text-[10px] font-bold">
          <button
            type="button"
            onClick={() => {
              setMode('free');
              onCloseMachconfPanel?.();
            }}
            className={`px-1.5 py-0.5 rounded transition ${mode === 'free'
              ? 'bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 shadow-sm'
              : 'text-gray-500 hover:text-gray-800 dark:hover:text-gray-200'
              }`}
            title="Ketik angka, teks, atau rumus secara bebas"
          >
            Bebas
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('machconf');
              setAcOpen(false);
              onFocus?.(inputRef.current);
              onOpenMachconfPanel?.();
            }}
            className={`px-1.5 py-0.5 rounded transition ${mode === 'machconf'
              ? 'bg-emerald-600 text-white shadow-sm'
              : 'text-gray-500 hover:text-emerald-700 dark:hover:text-emerald-300'
              }`}
            title="Pilih parameter langsung dari MACHCONF.CNF mesin di panel kanan"
          >
            MACHCONF
          </button>
        </div>

        {mode === 'free' || isFormulaInput ? (
          <div className="relative flex-1 min-w-[90px]">
            <input
              ref={inputRef}
              type="text"
              value={value ?? ''}
              onFocus={() => {
                onFocus?.(inputRef.current);
              }}
              onChange={(e) => {
                onChange(e.target.value);
                updateAutocompleteFromInput(e.target.value, e.target.selectionStart ?? e.target.value.length);
              }}
              onKeyDown={handleFreeInputKeyDown}
              onBlur={() => {
                setTimeout(() => setAcOpen(false), 150);
              }}
              placeholder={placeholder}
              className={`w-full ${inputClassName} ${validation && !validation.valid
                ? '!border-rose-500 focus:!border-rose-500'
                : validation?.valid
                  ? '!border-emerald-500/70 focus:!border-primary'
                  : ''
                }`}
            />
            {acOpen && acSuggestions.length > 0 && (
              <div className="absolute left-0 right-0 z-50 mt-1 max-h-56 overflow-y-auto rounded-lg border border-stroke dark:border-strokedark bg-white dark:bg-boxdark shadow-xl text-xs divide-y divide-stroke/50 dark:divide-strokedark/50">
                {acSuggestions.map((item, idx) => (
                  <button
                    key={`${item.kind}-${item.key}`}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applyAutocompleteItem(item);
                    }}
                    className={`w-full text-left px-2.5 py-1.5 flex items-start justify-between gap-2 transition ${idx === acIndex
                      ? 'bg-primary/10 text-primary dark:bg-primary/20'
                      : 'hover:bg-gray-50 dark:hover:bg-slate-800/70'
                      }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`px-1 py-0.2 rounded text-[9px] font-bold uppercase ${item.kind === 'fn'
                            ? 'bg-purple-100 text-purple-700 dark:bg-purple-900/50 dark:text-purple-300'
                            : item.kind === 'mc'
                              ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300'
                              : 'bg-blue-100 text-blue-700 dark:bg-blue-900/50 dark:text-blue-300'
                            }`}
                        >
                          {item.kind === 'fn' ? 'FN' : item.kind === 'mc' ? 'MC' : 'VAR'}
                        </span>
                        <span className="font-mono font-bold text-black dark:text-white truncate">{item.key}</span>
                        <span className="text-[11px] text-gray-500 truncate">— {item.label}</span>
                      </div>
                      {item.description && (
                        <div className="text-[10px] text-gray-500 dark:text-gray-400 truncate mt-0.5">
                          {item.description}
                        </div>
                      )}
                    </div>
                    {item.meta && (
                      <span className="shrink-0 text-[10px] font-mono text-gray-400">{item.meta}</span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="relative flex-1 min-w-[120px]">
            <button
              type="button"
              onClick={() => {
                onFocus?.(inputRef.current);
                onOpenMachconfPanel?.();
              }}
              className="w-full flex items-center justify-between gap-1.5 text-left text-xs font-semibold rounded border border-emerald-400 dark:border-emerald-700 bg-emerald-50/70 dark:bg-emerald-950/40 px-2 py-1 text-emerald-900 dark:text-emerald-200 hover:bg-emerald-100/70 transition"
            >
              <span className="flex items-center gap-1.5 min-w-0">
                {machconfMachineNo && (
                  <span className="shrink-0 px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-mono font-bold">
                    {machconfGroupName ? `${machconfGroupName} · ${machconfMachineNo}` : machconfMachineNo}
                  </span>
                )}
                <span className="truncate">{selectedLabel || '-- Pilih parameter di panel kanan → --'}</span>
              </span>
            </button>
          </div>
        )}
      </div>
      {validation && (
        <div className="flex flex-wrap items-center justify-start gap-2 pt-0.5">
          {validation.valid ? (
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-3 w-3 shrink-0" />
              <span>Sintaks valid</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-rose-600 dark:text-rose-400">
              <AlertTriangle className="h-3 w-3 shrink-0" />
              <span>{validation.error}</span>
            </span>
          )}
          {validation.tokens?.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 border-l border-stroke dark:border-strokedark pl-2">
              {validation.tokens.slice(0, 14).map((tok, idx) => (
                <span
                  key={idx}
                  className={`px-1.5 py-0.2 rounded text-[9px] font-mono font-semibold ${tok.kind === 'var'
                    ? 'bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300'
                    : tok.kind === 'fn'
                      ? 'bg-purple-100 text-purple-800 dark:bg-purple-950/60 dark:text-purple-300'
                      : tok.kind === 'unknown'
                        ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300 underline decoration-wavy'
                        : tok.kind === 'num'
                          ? 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                          : 'text-gray-500 dark:text-gray-400'
                    }`}
                >
                  {tok.value}
                </span>
              ))}
              {validation.tokens.length > 14 && (
                <span className="text-[9px] text-gray-400">+{validation.tokens.length - 14} token</span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Panel kanan khusus untuk memilih Mesin/Grup dan parameter MACHCONF.CNF
 * tanpa dropdown melayang yang menutupi editor formula.
 */
function MachconfBrowserPanel({
  simMachineNo = '',
  machconfGroupName = '',
  loadingSimMachine = false,
  simMachineOptions = [],
  machineGroups = [],
  machconfCatalog = [],
  simCtx = {},
  onSelectMachine,
  onSelectGroup,
  onPickParam,
  onClose,
  activeTargetLabel = '',
}) {
  const [search, setSearch] = useState('');

  const groupedCatalog = useMemo(
    () => buildMachconfGroups(machconfCatalog, simCtx, search),
    [machconfCatalog, simCtx, search]
  );

  const totalCount = (machconfCatalog?.length || 0) + MACHINE_NUMERIC_VARS.length;

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Panel Header */}
      <div className="shrink-0 px-3.5 py-2.5 border-b border-stroke dark:border-strokedark bg-emerald-50/70 dark:bg-emerald-950/25 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-xs font-bold text-emerald-900 dark:text-emerald-200 truncate">
            Mesin & Parameter MACHCONF
          </h3>
          <p className="text-[10px] text-emerald-700/80 dark:text-emerald-400/80 truncate">
            Pilih mesin lalu klik parameter untuk menyisipkan
          </p>
        </div>
        <div className="shrink-0 flex items-center gap-1.5">
          {loadingSimMachine ? (
            <span className="px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200 text-[10px] font-bold">
              Memuat...
            </span>
          ) : simMachineNo ? (
            <span className="px-2 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-mono font-bold">
              {machconfGroupName ? `${machconfGroupName} · ${simMachineNo}` : simMachineNo}
            </span>
          ) : null}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              title="Tutup panel MACHCONF"
              className="p-1 rounded text-gray-400 hover:text-black dark:hover:text-white hover:bg-emerald-100/70 dark:hover:bg-emerald-900/40"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Machine & Group Selectors */}
      <div className="shrink-0 p-3 border-b border-stroke dark:border-strokedark bg-white/80 dark:bg-boxdark/60 space-y-2">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-2">
          <div>
            <label className="block text-[10px] font-bold text-gray-600 dark:text-gray-300 mb-0.5">
              Pilih Mesin Spesifik
            </label>
            <select
              value={simMachineNo}
              onChange={(e) => onSelectMachine?.(e.target.value)}
              className="w-full text-xs font-bold rounded border border-emerald-400 dark:border-emerald-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-black dark:text-white outline-none focus:border-emerald-600"
            >
              <option value="">-- Pilih Mesin --</option>
              {simMachineOptions.map((m) => (
                <option key={m.no} value={m.no}>
                  {m.label}{m.has_machconf ? ' ✓' : ''}
                </option>
              ))}
            </select>
          </div>
          {machineGroups.length > 0 && (
            <div>
              <label className="block text-[10px] font-bold text-gray-600 dark:text-gray-300 mb-0.5">
                Atau Grup Mesin
              </label>
              <select
                value={machconfGroupName}
                onChange={(e) => onSelectGroup?.(e.target.value)}
                className="w-full text-xs font-bold rounded border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-black dark:text-white outline-none focus:border-indigo-500"
              >
                <option value="">-- Pilih Grup --</option>
                {machineGroups.map((g) => (
                  <option key={g.group_name} value={g.group_name}>
                    {g.group_name} ({g.machine_count} mesin)
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Search box */}
        <div className="relative">
          <Search className="h-3.5 w-3.5 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={`Cari parameter MACHCONF (${totalCount})...`}
            className="w-full text-xs rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 pl-8 pr-7 py-1.5 text-black dark:text-white outline-none focus:border-emerald-500"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Hapus pencarian parameter"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {activeTargetLabel && (
          <div className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-indigo-50/80 dark:bg-indigo-950/30 border border-indigo-200/70 dark:border-indigo-800/50 text-[10px]">
            <span className="text-gray-600 dark:text-gray-300 shrink-0">Target sisip:</span>
            <span className="font-bold text-indigo-700 dark:text-indigo-300 truncate">{activeTargetLabel}</span>
          </div>
        )}
      </div>

      {/* Parameter list */}
      <div className="flex-1 min-h-0 overflow-y-auto py-1">
        {!simMachineNo && machconfCatalog.length === 0 && (
          <div className="mx-3 my-2 p-2.5 rounded-lg border border-amber-200 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/25 text-[11px] text-amber-800 dark:text-amber-300">
            Pilih mesin atau grup mesin di atas untuk memuat seluruh parameter <span className="font-mono font-bold">MACHCONF.CNF</span> mesin tersebut.
          </div>
        )}

        {groupedCatalog.length === 0 ? (
          <div className="px-4 py-6 text-center text-gray-500 text-xs">
            Tidak ada parameter yang cocok.
          </div>
        ) : (
          groupedCatalog.map((grp) => (
            <div key={grp.title} className="mb-1">
              <div className="px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 bg-emerald-50/90 dark:bg-emerald-950/60 border-y border-emerald-100 dark:border-emerald-900/50 sticky top-0 z-10">
                {grp.title} ({grp.items.length})
              </div>
              <div className="divide-y divide-stroke/40 dark:divide-strokedark/40">
                {grp.items.map((it) => (
                  <button
                    key={it.key}
                    type="button"
                    onClick={() => onPickParam?.(it.key)}
                    title={`Klik untuk menyisipkan ${it.key}`}
                    className="group w-full text-left px-3 py-1.5 flex items-center justify-between gap-2 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-black dark:text-white truncate group-hover:text-emerald-700 dark:group-hover:text-emerald-300">
                        {it.label}
                      </div>
                      <div className="text-[10px] font-mono text-gray-400 dark:text-gray-500 truncate">
                        {it.key}
                      </div>
                    </div>
                    <div className="shrink-0 flex items-center gap-1.5">
                      {it.meta && (
                        <span className="text-[11px] font-mono font-semibold text-gray-600 dark:text-gray-300">
                          {it.meta}
                        </span>
                      )}
                      <span className="hidden group-hover:inline-block px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[9px] font-bold">
                        + Pakai
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

/**
 * Combobox Autocomplete untuk memilih Target Fungsi Mesin (F141, F227, F703, dll.)
 * agar user dapat mengetik kode/nama fungsi tanpa scroll dropdown panjang.
 */
function FunctionAutocomplete({
  value,
  onChange,
  options = [],
  className = '',
  title = 'Target Fungsi Mesin',
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightIdx, setHighlightIdx] = useState(0);
  const boxRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e) => {
      if (boxRef.current && !boxRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [open]);

  const selectedLabel = useMemo(() => {
    const cur = String(value ?? '').trim();
    if (!cur) return 'Umum / Bebas';
    const hit = options.find((fn) => String(fn.id) === cur);
    return hit ? `F${hit.id} · ${hit.name}` : `F${cur}`;
  }, [value, options]);

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? options.filter((fn) => {
        const code = `f${fn.id}`.toLowerCase();
        const name = String(fn.name || '').toLowerCase();
        return code.includes(q) || String(fn.id).includes(q) || name.includes(q);
      })
      : options;
    return list;
  }, [options, query]);

  // All selectable entries: index 0 = Umum / Bebas, index 1..N = orderedOptions
  const mainOptions = useMemo(() => filteredOptions.filter((fn) => fn.isMain), [filteredOptions]);
  const parallelOptions = useMemo(
    () => filteredOptions.filter((fn) => !fn.isMain && fn.isParallel),
    [filteredOptions]
  );
  const otherOptions = useMemo(
    () => filteredOptions.filter((fn) => !fn.isMain && !fn.isParallel),
    [filteredOptions]
  );
  const orderedOptions = useMemo(
    () => [...mainOptions, ...parallelOptions, ...otherOptions],
    [mainOptions, parallelOptions, otherOptions]
  );

  const pickItem = (fnId) => {
    onChange(fnId);
    setOpen(false);
    setQuery('');
  };

  const handleKeyDown = (e) => {
    const total = 1 + orderedOptions.length;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightIdx((prev) => (prev + 1) % total);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightIdx((prev) => (prev - 1 + total) % total);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (highlightIdx === 0) {
        pickItem('');
      } else {
        const picked = orderedOptions[highlightIdx - 1];
        if (picked) pickItem(String(picked.id));
      }
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  };

  const renderFnButton = (fn, flatIdx) => {
    const isActive = String(value ?? '') === String(fn.id);
    const isHl = highlightIdx === flatIdx + 1;
    return (
      <button
        key={fn.id}
        type="button"
        onClick={() => pickItem(String(fn.id))}
        className={`w-full text-left px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px] hover:bg-indigo-50 dark:hover:bg-indigo-950/40 ${isActive || isHl
          ? 'bg-indigo-100/80 dark:bg-indigo-950/70 font-bold text-indigo-900 dark:text-indigo-200'
          : 'text-black dark:text-white'
          }`}
      >
        <span className="truncate">
          <span className="font-mono font-bold text-indigo-600 dark:text-indigo-400">F{fn.id}</span> · {fn.name}
        </span>
        <span className="text-[10px] font-mono text-gray-400 shrink-0">
          {fn.parameters?.length || 0}P
        </span>
      </button>
    );
  };

  return (
    <div ref={boxRef} className={`relative ${className}`}>
      <button
        type="button"
        title={title}
        onClick={() => {
          setOpen((prev) => !prev);
          setHighlightIdx(0);
        }}
        className="w-full flex items-center justify-between gap-1 text-left text-[11px] font-semibold rounded border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/40 px-2 py-1 text-indigo-800 dark:text-indigo-200 hover:bg-indigo-100/70 transition"
      >
        <span className="truncate">{selectedLabel}</span>
        <ChevronDown className={`h-3 w-3 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="absolute left-0 z-50 mt-1 w-72 sm:w-80 rounded-lg border border-stroke dark:border-strokedark bg-white dark:bg-boxdark shadow-xl text-xs overflow-hidden">
          <div className="p-1.5 border-b border-stroke dark:border-strokedark bg-gray-50 dark:bg-slate-900">
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setHighlightIdx(0);
              }}
              onKeyDown={handleKeyDown}
              placeholder={`Ketik kode/nama fungsi (${options.length})...`}
              className="w-full text-xs rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-800 px-2 py-1 text-black dark:text-white outline-none focus:border-indigo-500"
            />
          </div>
          <div className="max-h-60 overflow-y-auto py-1">
            <button
              type="button"
              onClick={() => pickItem('')}
              className={`w-full text-left px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px] hover:bg-indigo-50 dark:hover:bg-indigo-950/40 ${highlightIdx === 0 || !value
                ? 'bg-indigo-50/80 dark:bg-indigo-950/50 font-bold text-indigo-700 dark:text-indigo-300'
                : 'text-gray-700 dark:text-gray-200'
                }`}
            >
              <span>Umum / Bebas</span>
              <span className="text-[10px] text-gray-400">Default</span>
            </button>
            {orderedOptions.length === 0 ? (
              <div className="px-2.5 py-2 text-[11px] text-gray-400">Fungsi tidak ditemukan.</div>
            ) : (
              <>
                {mainOptions.length > 0 && (
                  <>
                    <div className="px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 bg-indigo-50/50 dark:bg-indigo-950/30 border-y border-indigo-100 dark:border-indigo-900/50">
                      Fungsi Utama (Slot 1)
                    </div>
                    {mainOptions.map((fn, i) => renderFnButton(fn, i))}
                  </>
                )}
                {parallelOptions.length > 0 && (
                  <>
                    <div className="px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider text-teal-600 dark:text-teal-400 bg-teal-50/50 dark:bg-teal-950/30 border-y border-teal-100 dark:border-teal-900/50">
                      Fungsi Paralel (Slot 2+)
                    </div>
                    {parallelOptions.map((fn, i) => renderFnButton(fn, mainOptions.length + i))}
                  </>
                )}
                {otherOptions.length > 0 && (
                  <>
                    <div className="px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-slate-900 border-y border-stroke dark:border-strokedark">
                      Fungsi Lainnya
                    </div>
                    {otherOptions.map((fn, i) =>
                      renderFnButton(fn, mainOptions.length + parallelOptions.length + i)
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Editor Visual 2-Kolom untuk membuat/mengedit Formula Parameter:
 * - Kiri: Visual Builder No-Code (4 tipe + Single/Multi-Parameter + Dropdown TYPECONF & Variabel Batch)
 * - Kanan: Simulator Uji Coba Instan (Real-Time 0ms)
 */
export default function FormulaEditorModal({
  isOpen = true,
  asPage = false,
  onClose,
  initialFormula = null,
  isEdit = false,
  isTemplateSeed = false,
  functionOnly = false,
  machineGroups = [],
  onSaved,
}) {
  const { toast } = useToast();
  const isEditing = Boolean((isEdit || !isTemplateSeed) && initialFormula && initialFormula.id);

  // Basic metadata
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [formulaType, setFormulaType] = useState('MATH');
  const [outputMode, setOutputMode] = useState('SINGLE');
  const [targetFunctionId, setTargetFunctionId] = useState('');
  const [singleParamSlot, setSingleParamSlot] = useState(1);
  const [unit, setUnit] = useState('');
  const [decimalPlaces, setDecimalPlaces] = useState(1);
  const [minValue, setMinValue] = useState('');
  const [maxValue, setMaxValue] = useState('');
  const [defaultFallback, setDefaultFallback] = useState(0);

  // Outputs definition (for MULTI mode, or synced 1 item for SINGLE)
  const [outputs, setOutputs] = useState([
    { key: 'p1', label: 'Parameter 1', unit: '', decimal_places: 1, min_value: null, max_value: null, default_fallback: 0, default_param_slot: 1, target_function_id: null, target_function_name: null },
    { key: 'p2', label: 'Parameter 2', unit: '', decimal_places: 1, min_value: null, max_value: null, default_fallback: 0, default_param_slot: 2, target_function_id: null, target_function_name: null },
  ]);

  // Formula definition object
  const [definition, setDefinition] = useState(() => getDefaultDefinition('MATH', 'SINGLE', []));

  // Quick machine group & per-machine assignment
  const [applyAllGroups, setApplyAllGroups] = useState(true);
  const [selectedGroups, setSelectedGroups] = useState([]);
  const [selectedMachines, setSelectedMachines] = useState([]);
  const [machineFilter, setMachineFilter] = useState('');

  // Active input target for chip & right-panel MACHCONF insertion
  const [activeFieldTarget, setActiveFieldTarget] = useState(null); // { kind, rIdx, cIdx, outKey, label }

  // Live simulator & MACHCONF source context
  const [simMachineNo, setSimMachineNo] = useState('');
  const [machconfGroupName, setMachconfGroupName] = useState('');
  const [loadingSimMachine, setLoadingSimMachine] = useState(false);
  const [machconfCatalog, setMachconfCatalog] = useState([]);
  const [machineTcFunctions, setMachineTcFunctions] = useState({});
  const [machineTcParameters, setMachineTcParameters] = useState({});
  const [simCtx, setSimCtx] = useState({
    fabric_weight_kg: 350,
    liquor_ratio: 8,
    fabric_length: 200,
    fabric_gsm: 180,
    chamber_count: 2,
    machine_capacity_kg: 350,
    machine_min_load_kg: 150,
    machine_min_fill_l: 500,
    machine_max_fill_l: 6000,
    machine_max_liquor_ratio: 9,
    machine_max_temp_c: 135,
    machine_winch_max_speed: 350,
    machine_max_pressure_bar: 3,
    machine_seam_count: 2,
    machine_dt1_max_l: 450,
    machine_dt2_max_l: 450,
    machine_st1_max_l: 3000,
    machine_tanks_count: 3,
    fabric_type: 'COTTON',
    color_shade: 'TUA',
    dye_type: 'REACTIVE',
    redye: '0',
    article: 'CM 30S RIB 100% Cotton',
    color_name: 'UNGU TUA',
    color_code: '1650159',
    color_hex: '#800080',
    customer: 'PT. SMM JETFLOW',
    batch_no: 'DL-2026-001',
    program_no: 1,
    procedure_no: 'SCOURING BLEACHING',
    note1: '',
    import_state: 0,
    type_of_procedure_no: 1,
    process_type_1: 1,
    process_type_2: 1,
    parameter_11: 2,
    parameter_15: 0,
    parameter_16: 0,
    parameter_17: 0,
    parameter_18: 0,
    parameter_20: 6,
  });

  const dedupedMachineGroups = useMemo(() => {
    const map = new Map();
    (machineGroups || []).forEach((g) => {
      const cleanName = String(g.group_name || '').trim().replace(/\s+/g, ' ');
      if (!cleanName) return;
      const key = cleanName.toLowerCase();
      if (!map.has(key)) {
        map.set(key, {
          ...g,
          group_name: cleanName,
          machines: [...(g.machines || [])],
          machine_count: g.machine_count ?? (g.machines || []).length,
        });
      } else {
        const existing = map.get(key);
        const seenMach = new Set(existing.machines.map((m) => String(m.machine_no || '').toUpperCase()));
        (g.machines || []).forEach((m) => {
          const no = String(m.machine_no || '').toUpperCase();
          if (no && !seenMach.has(no)) {
            seenMach.add(no);
            existing.machines.push(m);
          }
        });
        existing.machine_count = existing.machines.length;
      }
    });
    return Array.from(map.values());
  }, [machineGroups]);

  const simMachineOptions = useMemo(() => {
    const list = [];
    const seen = new Set();
    dedupedMachineGroups.forEach((g) => {
      (g.machines || []).forEach((m) => {
        const no = String(m.machine_no || '').toUpperCase();
        if (no && !seen.has(no)) {
          seen.add(no);
          list.push({
            no,
            group_name: g.group_name,
            has_machconf: Boolean(m.has_machconf),
            label: `${no} (${g.group_name})`,
          });
        }
      });
    });
    return list;
  }, [dedupedMachineGroups]);

  const toggleGroupSelection = (groupObj) => {
    const gName = groupObj.group_name;
    const memberNos = (groupObj.machines || [])
      .map((m) => String(m.machine_no || '').toUpperCase())
      .filter(Boolean);
    const isCurrentlySelected = selectedGroups.includes(gName);
    if (isCurrentlySelected) {
      setSelectedGroups((prev) => prev.filter((x) => x !== gName));
      setSelectedMachines((prev) => prev.filter((no) => !memberNos.includes(no)));
    } else {
      setSelectedGroups((prev) => [...prev, gName]);
      setSelectedMachines((prev) => Array.from(new Set([...prev, ...memberNos])));
    }
  };

  const toggleMachineSelection = (machineNo, groupName) => {
    const grp = dedupedMachineGroups.find((g) => g.group_name === groupName);
    const memberNos = (grp?.machines || [])
      .map((m) => String(m.machine_no || '').toUpperCase())
      .filter(Boolean);

    // Effective current selected machines (including machines implicitly covered by selectedGroups)
    const effectiveSet = new Set(selectedMachines);
    if (groupName && selectedGroups.includes(groupName)) {
      memberNos.forEach((no) => effectiveSet.add(no));
    }

    if (effectiveSet.has(machineNo)) {
      effectiveSet.delete(machineNo);
    } else {
      effectiveSet.add(machineNo);
    }

    const nextMachines = Array.from(effectiveSet);
    setSelectedMachines(nextMachines);

    if (groupName && memberNos.length > 0) {
      const allMembersSelected = memberNos.every((no) => effectiveSet.has(no));
      setSelectedGroups((prev) => {
        if (allMembersSelected) {
          return prev.includes(groupName) ? prev : [...prev, groupName];
        }
        return prev.filter((x) => x !== groupName);
      });
    }
  };

  const machineConfigCacheRef = useRef({});

  const fetchMachineConfigCached = async (machNo) => {
    if (!machNo) return null;
    if (machineConfigCacheRef.current[machNo]) {
      return machineConfigCacheRef.current[machNo];
    }
    try {
      const res = await api.get(`/formulas/machine-config/${encodeURIComponent(machNo)}`);
      const data = res?.data || null;
      if (data) {
        machineConfigCacheRef.current[machNo] = data;
      }
      return data;
    } catch {
      return null;
    }
  };

  const handleLoadSimMachineConfig = async (machNo, groupLabel = '') => {
    setSimMachineNo(machNo);
    setMachconfGroupName(groupLabel);
    if (!machNo) {
      setMachconfCatalog([]);
      return;
    }
    setLoadingSimMachine(true);
    try {
      const data = await fetchMachineConfigCached(machNo);
      const cv = data?.config_vars || {};
      const cat = data?.machconf_catalog || [];
      const tcFns = data?.typeconf?.functions || {};
      const tcParams = data?.typeconf?.parameters || {};
      setMachconfCatalog(cat);
      if (Object.keys(tcFns).length > 0) setMachineTcFunctions(tcFns);
      if (Object.keys(tcParams).length > 0) setMachineTcParameters(tcParams);
      if (Object.keys(cv).length > 0) {
        setSimCtx((prev) => ({ ...prev, ...cv }));
      }
    } catch {
      // Keep current simCtx if config unavailable
    } finally {
      setLoadingSimMachine(false);
    }
  };

  const handleSelectMachconfMachine = (machNo) => {
    const opt = simMachineOptions.find((m) => m.no === machNo);
    handleLoadSimMachineConfig(machNo, opt?.group_name || '');
    if (machNo && !applyAllGroups && !selectedMachines.includes(machNo)) {
      setSelectedMachines((prev) => [...prev, machNo]);
    }
  };

  const handleSelectMachconfGroup = (groupName) => {
    if (!groupName) {
      setMachconfGroupName('');
      setSimMachineNo('');
      setMachconfCatalog([]);
      return;
    }
    const grp =
      dedupedMachineGroups.find((g) => g.group_name === groupName) ||
      (machineGroups || []).find((g) => g.group_name === groupName);
    if (!grp) return;
    const rep =
      (grp.machines || []).find((m) => m.has_machconf) ||
      (grp.machines || [])[0];
    if (rep?.machine_no) {
      handleLoadSimMachineConfig(rep.machine_no, groupName);
    } else {
      setMachconfGroupName(groupName);
      setSimMachineNo('');
      setMachconfCatalog([]);
    }
    if (!applyAllGroups && !selectedGroups.includes(groupName)) {
      setSelectedGroups((prev) => [...prev, groupName]);
    }
  };

  // Auto-load MACHCONF & TYPECONF catalog (uses targeted machine/group, or defaults to last/first machine with MACHCONF)
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const explicitMach = selectedMachines?.[0] || '';
    const explicitGroup = selectedGroups?.[0] || '';
    let targetMach = explicitMach;
    let targetGroup = '';
    if (!targetMach && explicitGroup) {
      const grp = (machineGroups || []).find((g) => g.group_name === explicitGroup);
      const rep = (grp?.machines || []).find((m) => m.has_machconf) || (grp?.machines || [])[0];
      targetMach = rep?.machine_no || '';
      targetGroup = explicitGroup;
    }
    if (!targetMach && simMachineOptions.length > 0) {
      const savedMach = (localStorage.getItem('selected_dyeing_machine') || '').trim().toUpperCase();
      const savedOpt = savedMach ? simMachineOptions.find((m) => m.no === savedMach && m.has_machconf) : null;
      const fallbackOpt = savedOpt || simMachineOptions.find((m) => m.has_machconf) || simMachineOptions[0];
      if (fallbackOpt) {
        targetMach = fallbackOpt.no;
        targetGroup = fallbackOpt.group_name || '';
      }
    }
    if (!targetMach) {
      setSimMachineNo('');
      setMachconfGroupName('');
      setMachconfCatalog([]);
      return;
    }
    setSimMachineNo(targetMach);
    setMachconfGroupName(targetGroup);
    fetchMachineConfigCached(targetMach).then((data) => {
      if (cancelled || !data) return;
      const cat = data.machconf_catalog || [];
      const cv = data.config_vars || {};
      const tcFns = data.typeconf?.functions || {};
      const tcParams = data.typeconf?.parameters || {};
      setMachconfCatalog(cat);
      setMachineTcFunctions(tcFns);
      setMachineTcParameters(tcParams);
      if (Object.keys(cv).length > 0) {
        setSimCtx((prev) => ({ ...prev, ...cv }));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, selectedMachines, selectedGroups, machineGroups, simMachineOptions]);

  const [saving, setSaving] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showChipBar, setShowChipBar] = useState(false);
  const [showExtraSim, setShowExtraSim] = useState(false);
  const [showSimulatorModal, setShowSimulatorModal] = useState(false);
  const [showMachconfPanel, setShowMachconfPanel] = useState(false);

  const mergedTcFunctions = useMemo(
    () => (machineTcFunctions && Object.keys(machineTcFunctions).length > 0 ? machineTcFunctions : ALL_TC_FUNCTIONS),
    [machineTcFunctions]
  );
  const mergedTcParameters = useMemo(
    () => (machineTcParameters && Object.keys(machineTcParameters).length > 0 ? machineTcParameters : ALL_TC_PARAMETERS),
    [machineTcParameters]
  );

  // Sorted list of TYPECONF functions for target autocomplete (grouped into Utama Slot 1 & Paralel Slot 2+)
  const tcFunctionOptions = useMemo(() => {
    return Object.values(mergedTcFunctions)
      .filter((f) => f && f.id && (f.parameters?.length || 0) > 0)
      .map((f) => {
        const lines = Array.isArray(f.lines)
          ? f.lines
          : (ALL_TC_FUNCTIONS[String(f.id)]?.lines || []);
        const isMain = lines.includes(1);
        const isParallel = lines.some((l) => Number(l) >= 2);
        return { ...f, lines, isMain, isParallel };
      })
      .sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  }, [mergedTcFunctions]);

  const getTcFunctionParams = (fnId) => {
    const fnObj = fnId ? mergedTcFunctions[String(fnId)] : null;
    if (!fnObj?.parameters) return [];
    return fnObj.parameters.slice(0, 6).map((pMeta, idx) => {
      const pDef = mergedTcParameters[String(pMeta.definition_id)] || {};
      return {
        slot: idx + 1,
        name: pDef.name || `Parameter ${idx + 1}`,
        unit: pDef.unit || '',
        min: pMeta.minimum,
        max: pMeta.maximum,
        defaultVal: pMeta.default ?? 0,
        choices: getParamChoices(pDef),
      };
    });
  };

  const selectedTcFunction = targetFunctionId ? mergedTcFunctions[String(targetFunctionId)] : null;

  const tcFunctionParams = useMemo(() => getTcFunctionParams(targetFunctionId), [targetFunctionId, mergedTcFunctions, mergedTcParameters]);

  // Initialize state when modal opens
  useEffect(() => {
    if (!isOpen) return;
    if (initialFormula) {
      const fType = initialFormula.formula_type || 'MATH';
      const oMode = initialFormula.output_mode || 'SINGLE';
      const fallbackFnId = initialFormula.target_function_id ? Number(initialFormula.target_function_id) : null;
      const fallbackFnName = initialFormula.target_function_name || (fallbackFnId ? ALL_TC_FUNCTIONS[String(fallbackFnId)]?.name : null) || null;
      const initOuts =
        Array.isArray(initialFormula.outputs) && initialFormula.outputs.length > 0
          ? initialFormula.outputs.map((o) => ({
            ...o,
            target_function_id: o.target_function_id ?? fallbackFnId,
            target_function_name: o.target_function_name ?? fallbackFnName,
          }))
          : [
            { key: 'p1', label: 'Parameter 1', unit: '', decimal_places: 1, min_value: null, max_value: null, default_fallback: 0, default_param_slot: 1, target_function_id: fallbackFnId, target_function_name: fallbackFnName },
            { key: 'p2', label: 'Parameter 2', unit: '', decimal_places: 1, min_value: null, max_value: null, default_fallback: 0, default_param_slot: 2, target_function_id: fallbackFnId, target_function_name: fallbackFnName },
          ];
      setName(initialFormula.name || '');
      setCode(isTemplateSeed ? '' : initialFormula.code || '');
      setDescription(initialFormula.description || '');
      setFormulaType(fType);
      setOutputMode(oMode);
      setTargetFunctionId(initialFormula.target_function_id ? String(initialFormula.target_function_id) : '');
      setSingleParamSlot(initialFormula.outputs?.[0]?.default_param_slot || 1);
      setUnit(initialFormula.unit || '');
      setDecimalPlaces(initialFormula.decimal_places ?? 1);
      setMinValue(initialFormula.min_value ?? '');
      setMaxValue(initialFormula.max_value ?? '');
      setDefaultFallback(initialFormula.default_fallback ?? 0);
      setOutputs(initOuts);
      setDefinition(initialFormula.definition ? JSON.parse(JSON.stringify(initialFormula.definition)) : getDefaultDefinition(fType, oMode, initOuts));
      setApplyAllGroups(isTemplateSeed ? false : Boolean(initialFormula.apply_all_groups));
      setSelectedGroups(Array.isArray(initialFormula.machine_groups) ? [...initialFormula.machine_groups] : []);
      setSelectedMachines(
        isTemplateSeed
          ? []
          : Array.isArray(initialFormula.machine_nos)
            ? [...initialFormula.machine_nos]
            : []
      );
    } else {
      const defOuts = [
        { key: 'p1', label: 'Target Suhu', unit: '°C', decimal_places: 1, min_value: 20, max_value: 140, default_fallback: 60, default_param_slot: 1, target_function_id: null, target_function_name: null },
        { key: 'p2', label: 'Hold Time', unit: 'min', decimal_places: 0, min_value: 1, max_value: 180, default_fallback: 45, default_param_slot: 3, target_function_id: null, target_function_name: null },
      ];
      setName('');
      setCode('');
      setDescription('');
      setFormulaType('MATH');
      setOutputMode('SINGLE');
      setTargetFunctionId('');
      setSingleParamSlot(1);
      setUnit('L');
      setDecimalPlaces(1);
      setMinValue('');
      setMaxValue('');
      setDefaultFallback(0);
      setOutputs(defOuts);
      setDefinition(getDefaultDefinition('MATH', 'SINGLE', defOuts));
      setApplyAllGroups(false);
      setSelectedGroups([]);
      setSelectedMachines([]);
    }
  }, [isOpen, initialFormula, isTemplateSeed]);

  // Switch formula type cleanly
  const handleSwitchType = (newType) => {
    if (newType === formulaType) return;
    setFormulaType(newType);
    setDefinition(getDefaultDefinition(newType, outputMode, outputs));
  };

  // Helper: migrate definition between SINGLE and MULTI without losing existing rules/conditions
  const migrateDefinitionToMulti = (def, fType, nextOutputs) => {
    const firstKey = nextOutputs[0]?.key || 'p1';
    const buildMap = (singleVal, existingMap = {}) => {
      const res = {};
      nextOutputs.forEach((o, idx) => {
        if (existingMap && existingMap[o.key] !== undefined && existingMap[o.key] !== '') {
          res[o.key] = existingMap[o.key];
        } else if (idx === 0 && singleVal !== undefined && singleVal !== null && String(singleVal) !== '') {
          res[o.key] = String(singleVal);
        } else {
          res[o.key] = String(o.default_fallback ?? '0');
        }
      });
      return res;
    };

    if (fType === 'MATH') {
      return { ...def, expressions: buildMap(def.expression, def.expressions) };
    }
    if (fType === 'IF_ELSE') {
      return {
        ...def,
        rules: (def.rules || []).map((r) => ({
          ...r,
          outputs: buildMap(r.result_expr, r.outputs),
        })),
        else_outputs: buildMap(def.else_expr, def.else_outputs),
      };
    }
    if (fType === 'RANGE_TABLE' || fType === 'LOOKUP_TABLE') {
      return {
        ...def,
        rows: (def.rows || []).map((r) => ({
          ...r,
          outputs: buildMap(r.result_expr, r.outputs),
        })),
        default_outputs: buildMap(def.default_expr, def.default_outputs),
      };
    }
    return { ...def, expressions: { [firstKey]: String(def.expression ?? '0') } };
  };

  const migrateDefinitionToSingle = (def, fType, curOutputs) => {
    const firstKey = curOutputs[0]?.key || 'p1';
    if (fType === 'MATH') {
      return { ...def, expression: def.expressions?.[firstKey] ?? def.expression ?? '0' };
    }
    if (fType === 'IF_ELSE') {
      return {
        ...def,
        rules: (def.rules || []).map((r) => ({
          ...r,
          result_expr: r.outputs?.[firstKey] ?? r.result_expr ?? '0',
        })),
        else_expr: def.else_outputs?.[firstKey] ?? def.else_expr ?? '0',
      };
    }
    if (fType === 'RANGE_TABLE' || fType === 'LOOKUP_TABLE') {
      return {
        ...def,
        rows: (def.rows || []).map((r) => ({
          ...r,
          result_expr: r.outputs?.[firstKey] ?? r.result_expr ?? '0',
        })),
        default_expr: def.default_outputs?.[firstKey] ?? def.default_expr ?? '0',
      };
    }
    return def;
  };

  // Switch output mode cleanly without losing rules/conditions
  const handleSwitchOutputMode = (newMode) => {
    if (newMode === outputMode) return;
    setOutputMode(newMode);
    if (newMode === 'MULTI') {
      let nextOuts = outputs;
      if (tcFunctionParams.length > 0 && outputs.every((o) => !o.target_function_id)) {
        const fnIdNum = targetFunctionId ? Number(targetFunctionId) : null;
        const fnName = selectedTcFunction?.name || null;
        nextOuts = tcFunctionParams.slice(0, 3).map((tp) => ({
          key: `p${tp.slot}`,
          label: tp.name,
          unit: tp.unit,
          decimal_places: 1,
          min_value: tp.min,
          max_value: tp.max,
          default_fallback: tp.defaultVal,
          default_param_slot: tp.slot,
          target_function_id: fnIdNum,
          target_function_name: fnName,
        }));
        setOutputs(nextOuts);
      }
      setDefinition((prev) => migrateDefinitionToMulti(prev, formulaType, nextOuts));
    } else {
      setDefinition((prev) => migrateDefinitionToSingle(prev, formulaType, outputs));
    }
  };

  // Add a new output parameter directly from either the top list OR inside the formula results
  const handleAddOutputParameter = () => {
    if (outputMode === 'SINGLE') {
      const singleParam = tcFunctionParams.find((tp) => tp.slot === singleParamSlot) || tcFunctionParams[0];
      const firstOut = {
        key: 'p1',
        label: singleParam?.name || name.trim() || 'Parameter 1',
        unit: unit || singleParam?.unit || '',
        decimal_places: Number(decimalPlaces) || 1,
        min_value: minValue === '' ? null : Number(minValue),
        max_value: maxValue === '' ? null : Number(maxValue),
        default_fallback: Number(defaultFallback) || 0,
        default_param_slot: singleParamSlot || 1,
        target_function_id: targetFunctionId ? Number(targetFunctionId) : null,
        target_function_name: selectedTcFunction?.name || null,
      };
      const secondOut = {
        key: 'p2',
        label: 'Parameter 2',
        unit: '',
        decimal_places: 1,
        min_value: null,
        max_value: null,
        default_fallback: 0,
        default_param_slot: 1,
        target_function_id: null,
        target_function_name: null,
      };
      const nextOuts = [firstOut, secondOut];
      setOutputs(nextOuts);
      setOutputMode('MULTI');
      setDefinition((prev) => migrateDefinitionToMulti(prev, formulaType, nextOuts));
      return;
    }

    const existingNums = outputs
      .map((o) => {
        const m = String(o.key || '').match(/^p(\d+)$/);
        return m ? Number(m[1]) : 0;
      })
      .filter((n) => n > 0);
    const nextNum = (existingNums.length > 0 ? Math.max(...existingNums) : outputs.length) + 1;
    const nextKey = `p${nextNum}`;
    setOutputs((prev) => [
      ...prev,
      {
        key: nextKey,
        label: `Parameter ${prev.length + 1}`,
        unit: '',
        decimal_places: 1,
        min_value: null,
        max_value: null,
        default_fallback: 0,
        default_param_slot: Math.min(6, prev.length + 1),
        target_function_id: null,
        target_function_name: null,
      },
    ]);
  };

  // Update target machine function for a specific MULTI output row
  const handleUpdateOutputFunction = (idx, fnIdStr) => {
    const fnIdNum = fnIdStr ? Number(fnIdStr) : null;
    const fnObj = fnIdStr ? mergedTcFunctions[fnIdStr] : null;
    const params = getTcFunctionParams(fnIdStr);
    setOutputs((prev) =>
      prev.map((item, i) => {
        if (i !== idx) return item;
        const slot = item.default_param_slot || 1;
        const tcP = params.find((tp) => tp.slot === slot) || params[0];
        return {
          ...item,
          target_function_id: fnIdNum,
          target_function_name: fnObj?.name || null,
          ...(tcP
            ? {
              default_param_slot: tcP.slot,
              label: tcP.name,
              unit: tcP.unit,
              min_value: tcP.min,
              max_value: tcP.max !== undefined ? Math.round(tcP.max) : null,
              default_fallback: tcP.defaultVal,
            }
            : {}),
        };
      })
    );
  };

  // Update parameter slot (P1..P6) for a specific MULTI output row
  const handleUpdateOutputSlot = (idx, slot) => {
    setOutputs((prev) =>
      prev.map((item, i) => {
        if (i !== idx) return item;
        const rowFnParams = getTcFunctionParams(item.target_function_id);
        const tcP = rowFnParams.find((tp) => tp.slot === slot);
        return {
          ...item,
          default_param_slot: slot,
          ...(tcP
            ? {
              label: tcP.name,
              unit: tcP.unit,
              min_value: tcP.min,
              max_value: tcP.max !== undefined ? Math.round(tcP.max) : null,
              default_fallback: tcP.defaultVal,
            }
            : {}),
        };
      })
    );
  };

  // When user picks a target TYPECONF function in SINGLE mode
  const handleSelectTargetFunction = (fnIdStr, slotOverride = null) => {
    setTargetFunctionId(fnIdStr);
    const params = getTcFunctionParams(fnIdStr);
    if (!params.length) return;
    const slot = slotOverride ?? 1;
    setSingleParamSlot(slot);
    const pMeta = params.find((p) => p.slot === slot) || params[0];
    if (pMeta.unit) setUnit(pMeta.unit);
    if (pMeta.min !== undefined && pMeta.min !== null) setMinValue(pMeta.min);
    if (pMeta.max !== undefined && pMeta.max !== null) setMaxValue(Math.round(pMeta.max));
    if (pMeta.defaultVal !== undefined && pMeta.defaultVal !== null) setDefaultFallback(pMeta.defaultVal);
  };

  // Live preview object & evaluation
  const previewFormulaObj = useMemo(
    () => ({
      name: name || 'Formula Baru',
      formula_type: formulaType,
      output_mode: outputMode,
      outputs: outputMode === 'MULTI' ? outputs : null,
      definition,
      unit,
      decimal_places: Number(decimalPlaces) || 0,
      min_value: minValue === '' ? null : Number(minValue),
      max_value: maxValue === '' ? null : Number(maxValue),
      default_fallback: Number(defaultFallback) || 0,
    }),
    [name, formulaType, outputMode, outputs, definition, unit, decimalPlaces, minValue, maxValue, defaultFallback]
  );

  const simResult = useMemo(() => evaluateFormulaClient(previewFormulaObj, simCtx), [previewFormulaObj, simCtx]);
  const humanSummary = useMemo(() => summarizeFormulaIndonesian(previewFormulaObj), [previewFormulaObj]);

  const activeTargetLabel = useMemo(() => {
    if (activeFieldTarget?.label) return activeFieldTarget.label;
    if (formulaType === 'MATH') return outputMode === 'SINGLE' ? 'Rumus Utama' : (outputs[0]?.label || 'Rumus #1');
    if (formulaType === 'IF_ELSE') return 'Hasil Kondisi #1';
    return 'Hasil Baris #1';
  }, [activeFieldTarget, formulaType, outputMode, outputs]);

  if (!isOpen) return null;

  // Insert variable/operator/MACHCONF token into currently active input
  const insertToken = (tokenStr, { replaceCondition = false } = {}) => {
    const appendTok = (cur, tok, forceReplace = false) => {
      if (forceReplace) return tok;
      const str = String(cur ?? '');
      if ((!str || str.trim() === '0') && !/^\s*[+\-*/()]/.test(tok)) {
        return tok;
      }
      return `${str}${tok}`;
    };

    let target = activeFieldTarget;
    if (!target) {
      if (formulaType === 'MATH') {
        target = { kind: 'math', outKey: outputs[0]?.key };
      } else if (formulaType === 'IF_ELSE') {
        target = { kind: 'if_result', rIdx: 0, outKey: outputs[0]?.key };
      } else {
        target = { kind: 'table_row', rIdx: 0, outKey: outputs[0]?.key };
      }
    }
    const forceReplace = Boolean(target.replaceValue);

    setDefinition((d) => {
      if (target.kind === 'math') {
        if (outputMode === 'SINGLE') {
          return { ...d, expression: appendTok(d.expression, tokenStr, forceReplace) };
        }
        const k = target.outKey || outputs[0]?.key;
        if (!k) return d;
        return {
          ...d,
          expressions: { ...(d.expressions || {}), [k]: appendTok(d.expressions?.[k], tokenStr, forceReplace) },
        };
      }

      if (target.kind === 'if_cond') {
        const rules = [...(d.rules || [])];
        if (!rules[target.rIdx]) return d;
        const conds = [...(rules[target.rIdx].conditions || [])];
        if (!conds[target.cIdx]) return d;
        conds[target.cIdx] = {
          ...conds[target.cIdx],
          value: (replaceCondition || forceReplace) ? tokenStr : appendTok(conds[target.cIdx].value, tokenStr),
        };
        rules[target.rIdx] = { ...rules[target.rIdx], conditions: conds };
        return { ...d, rules };
      }

      if (target.kind === 'if_result') {
        const rules = [...(d.rules || [])];
        if (!rules[target.rIdx]) return d;
        if (outputMode === 'SINGLE') {
          rules[target.rIdx] = { ...rules[target.rIdx], result_expr: appendTok(rules[target.rIdx].result_expr, tokenStr, forceReplace) };
        } else {
          const k = target.outKey || outputs[0]?.key;
          if (!k) return d;
          rules[target.rIdx] = {
            ...rules[target.rIdx],
            outputs: { ...(rules[target.rIdx].outputs || {}), [k]: appendTok(rules[target.rIdx].outputs?.[k], tokenStr, forceReplace) },
          };
        }
        return { ...d, rules };
      }

      if (target.kind === 'if_else') {
        if (outputMode === 'SINGLE') {
          return { ...d, else_expr: appendTok(d.else_expr, tokenStr, forceReplace) };
        }
        const k = target.outKey || outputs[0]?.key;
        if (!k) return d;
        return {
          ...d,
          else_outputs: { ...(d.else_outputs || {}), [k]: appendTok(d.else_outputs?.[k], tokenStr, forceReplace) },
        };
      }

      if (target.kind === 'table_row') {
        const rows = [...(d.rows || [])];
        if (!rows[target.rIdx]) return d;
        if (outputMode === 'SINGLE') {
          rows[target.rIdx] = { ...rows[target.rIdx], result_expr: appendTok(rows[target.rIdx].result_expr, tokenStr, forceReplace) };
        } else {
          const k = target.outKey || outputs[0]?.key;
          if (!k) return d;
          rows[target.rIdx] = {
            ...rows[target.rIdx],
            outputs: { ...(rows[target.rIdx].outputs || {}), [k]: appendTok(rows[target.rIdx].outputs?.[k], tokenStr, forceReplace) },
          };
        }
        return { ...d, rows };
      }

      if (target.kind === 'table_default') {
        if (outputMode === 'SINGLE') {
          return { ...d, default_expr: appendTok(d.default_expr, tokenStr, forceReplace) };
        }
        const k = target.outKey || outputs[0]?.key;
        if (!k) return d;
        return {
          ...d,
          default_outputs: { ...(d.default_outputs || {}), [k]: appendTok(d.default_outputs?.[k], tokenStr, forceReplace) },
        };
      }

      return d;
    });
  };

  // Helper: render value input for condition (dropdown if variable has options, or unified combobox for numbers!)
  const renderConditionValueInput = (cond, onChange, targetMeta = null) => {
    const varMeta = DEFAULT_BATCH_VARIABLES.find((v) => v.key === cond.var);
    if (varMeta?.type === 'number') {
      return (
        <ValueOrConfigInput
          value={cond.value ?? ''}
          onFocus={() => targetMeta && setActiveFieldTarget({ ...targetMeta, replaceValue: false })}
          onOpenMachconfPanel={() => {
            if (targetMeta) setActiveFieldTarget({ ...targetMeta, replaceValue: true });
            setShowMachconfPanel(true);
          }}
          onCloseMachconfPanel={() => setShowMachconfPanel(false)}
          onChange={onChange}
          machconfCatalog={machconfCatalog}
          simCtx={simCtx}
          machconfMachineNo={simMachineNo}
          machconfGroupName={machconfGroupName}
          placeholder="Angka / teks"
          wrapperClassName="flex-1 min-w-[160px]"
          inputClassName="text-xs font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-black dark:text-white outline-none focus:border-primary"
        />
      );
    }
    const hint = Array.isArray(varMeta?.options)
      ? `Isi bebas (mis. ${varMeta.options.slice(0, 3).join(', ')})`
      : 'Teks / kata kunci';
    return (
      <input
        type="text"
        value={cond.value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        placeholder={hint}
        className="flex-1 min-w-[110px] text-xs font-bold rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-black dark:text-white outline-none focus:border-primary"
      />
    );
  };

  // Helper: render result expression input(s) for SINGLE or MULTI output
  const renderResultInputs = (singleVal, onSingleChange, multiObj, onMultiChange, compact = false, targetMeta = null) => {
    if (outputMode === 'SINGLE') {
      const singleParam = tcFunctionParams.find((tp) => tp.slot === singleParamSlot) || tcFunctionParams[0];
      const singleChoices = singleParam?.choices || [];
      return (
        <div className="flex-1 space-y-1.5">
          <div className="flex flex-wrap items-start gap-1.5">
            {functionOnly ? (
              <span
                className="shrink-0 mt-0.5 px-2 py-1 rounded text-[11px] font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-700"
                title="Fungsi hanya menghasilkan nilai (_Value) tanpa me-replace parameter mesin secara langsung"
              >
                nilai
              </span>
            ) : (
              <FunctionAutocomplete
                value={targetFunctionId}
                onChange={(val) => handleSelectTargetFunction(val)}
                options={tcFunctionOptions}
                title="Target Fungsi Mesin"
                className="w-[185px]"
              />
            )}
            {!functionOnly && targetFunctionId && (
              <select
                value={singleParamSlot}
                onChange={(e) => handleSelectTargetFunction(targetFunctionId, Number(e.target.value))}
                title="Parameter Target"
                className="max-w-[140px] text-[11px] font-bold rounded border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-900 px-1.5 py-1 text-black dark:text-white"
              >
                {tcFunctionParams.map((tp) => (
                  <option key={tp.slot} value={tp.slot}>
                    P{tp.slot}: {tp.name}
                  </option>
                ))}
              </select>
            )}
            {singleChoices.length > 0 && (
              <select
                value={singleVal ?? ''}
                onChange={(e) => onSingleChange(e.target.value)}
                className="text-xs font-bold rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
              >
                <option value="">Pilihan Mesin...</option>
                {singleChoices.map((c) => (
                  <option key={c.value} value={String(c.value)}>
                    {c.text} ({c.value})
                  </option>
                ))}
              </select>
            )}
            <ValueOrConfigInput
              value={singleVal ?? ''}
              onFocus={() => targetMeta && setActiveFieldTarget({ ...targetMeta, replaceValue: false })}
              onOpenMachconfPanel={() => {
                if (targetMeta) setActiveFieldTarget({ ...targetMeta, replaceValue: false });
                setShowMachconfPanel(true);
              }}
              onCloseMachconfPanel={() => setShowMachconfPanel(false)}
              onChange={(v) => onSingleChange(v)}
              machconfCatalog={machconfCatalog}
              simCtx={simCtx}
              machconfMachineNo={simMachineNo}
              machconfGroupName={machconfGroupName}
              isFormulaInput={true}
              placeholder="Angka, teks, atau rumus (ketik nama variabel untuk autocomplete)"
              wrapperClassName="flex-1 min-w-[180px]"
              inputClassName="text-xs font-mono font-bold rounded border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-black dark:text-white outline-none focus:border-primary"
            />
            {unit && !compact && (
              <span className="shrink-0 mt-0.5 text-[11px] font-mono font-bold text-gray-500 bg-gray-100 dark:bg-meta-4 px-2 py-1 rounded">
                {unit}
              </span>
            )}
          </div>
          {!functionOnly && (
            <button
              type="button"
              onClick={handleAddOutputParameter}
              className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
            >
              <Plus className="h-3 w-3" /> Tambah Parameter Lain untuk Diisi
            </button>
          )}
        </div>
      );
    }

    // MULTI output inputs (supports mixed target_function_id per output, editable directly in results)
    return (
      <div className="flex-1 space-y-2">
        {outputs.map((o, idx) => {
          const val = multiObj?.[o.key] ?? '';
          const outParams = getTcFunctionParams(o.target_function_id);
          const outParamMeta = outParams.find((tp) => tp.slot === (o.default_param_slot || 1));
          const choices = outParamMeta?.choices || [];
          return (
            <div
              key={o.key}
              className="flex flex-wrap items-start gap-1.5 p-1.5 rounded-lg bg-white/80 dark:bg-slate-900/60 border border-indigo-200/80 dark:border-indigo-800/60"
            >
              <FunctionAutocomplete
                value={o.target_function_id ? String(o.target_function_id) : ''}
                onChange={(val) => handleUpdateOutputFunction(idx, val)}
                options={tcFunctionOptions}
                title="Target Fungsi Mesin"
                className="w-[175px]"
              />
              <select
                value={o.default_param_slot || 1}
                onChange={(e) => handleUpdateOutputSlot(idx, Number(e.target.value))}
                title="Parameter Target"
                className="max-w-[140px] text-[11px] font-bold rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-1.5 py-1 text-black dark:text-white"
              >
                {outParams.length > 0
                  ? outParams.map((tp) => (
                    <option key={tp.slot} value={tp.slot}>
                      P{tp.slot}: {tp.name}
                    </option>
                  ))
                  : [1, 2, 3, 4, 5, 6].map((s) => (
                    <option key={s} value={s}>
                      P{s}: {o.label}
                    </option>
                  ))}
              </select>
              {choices.length > 0 && (
                <select
                  value={val}
                  onChange={(e) => onMultiChange(o.key, e.target.value)}
                  className="max-w-[130px] text-[11px] font-bold rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-1.5 py-1 text-black dark:text-white"
                >
                  <option value="">Pilihan...</option>
                  {choices.map((c) => (
                    <option key={c.value} value={String(c.value)}>
                      {c.text} ({c.value})
                    </option>
                  ))}
                </select>
              )}
              <ValueOrConfigInput
                value={val}
                onFocus={() =>
                  targetMeta &&
                  setActiveFieldTarget({
                    ...targetMeta,
                    outKey: o.key,
                    label: `${targetMeta.label} (${o.label})`,
                    replaceValue: false,
                  })
                }
                onOpenMachconfPanel={() => {
                  if (targetMeta) {
                    setActiveFieldTarget({
                      ...targetMeta,
                      outKey: o.key,
                      label: `${targetMeta.label} (${o.label})`,
                      replaceValue: false,
                    });
                  }
                  setShowMachconfPanel(true);
                }}
                onCloseMachconfPanel={() => setShowMachconfPanel(false)}
                onChange={(v) => onMultiChange(o.key, v)}
                machconfCatalog={machconfCatalog}
                simCtx={simCtx}
                machconfMachineNo={simMachineNo}
                machconfGroupName={machconfGroupName}
                isFormulaInput={true}
                placeholder="Angka / teks / rumus"
                wrapperClassName="flex-1 min-w-[170px]"
                inputClassName="text-xs font-mono font-bold rounded border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white outline-none focus:border-primary"
              />
              {o.unit && (
                <span className="shrink-0 text-[10px] font-mono font-bold text-gray-500 bg-gray-100 dark:bg-meta-4 px-1.5 py-0.5 rounded">
                  {o.unit}
                </span>
              )}
              {outputs.length > 1 && (
                <button
                  type="button"
                  onClick={() => setOutputs((prev) => prev.filter((_, i) => i !== idx))}
                  title="Hapus parameter output ini"
                  className="p-1 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded shrink-0"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          );
        })}
        <button
          type="button"
          onClick={handleAddOutputParameter}
          className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
        >
          <Plus className="h-3 w-3" /> Tambah Parameter Lain untuk Diisi
        </button>
      </div>
    );
  };

  const handleSave = async () => {
    if (!name.trim()) {
      toast.warning('Nama formula wajib diisi.');
      return;
    }
    if (!simResult.ok) {
      toast.error(`Perbaiki error rumus terlebih dahulu: ${simResult.error}`);
      return;
    }
    setSaving(true);
    try {
      let resolvedTargetFnId = targetFunctionId ? Number(targetFunctionId) : null;
      let resolvedTargetFnName = selectedTcFunction?.name || null;
      if (outputMode === 'MULTI') {
        const distinctFnIds = Array.from(
          new Set(outputs.map((o) => o.target_function_id).filter(Boolean).map(Number))
        );
        if (distinctFnIds.length === 1) {
          resolvedTargetFnId = distinctFnIds[0];
          resolvedTargetFnName = mergedTcFunctions[String(distinctFnIds[0])]?.name || null;
        } else {
          resolvedTargetFnId = null;
          resolvedTargetFnName = null;
        }
      }

      const resolvedCode = functionOnly
        ? (code.trim()
          ? (code.trim().toUpperCase().startsWith('FN-') ? code.trim().toUpperCase() : `FN-${code.trim().toUpperCase()}`)
          : `FN-${Date.now().toString(36).toUpperCase().slice(-5)}`)
        : (code.trim() || null);

      const payload = {
        code: resolvedCode,
        name: name.trim(),
        description: description.trim(),
        formula_type: formulaType,
        output_mode: functionOnly ? 'SINGLE' : outputMode,
        target_function_id: functionOnly ? null : resolvedTargetFnId,
        target_function_name: functionOnly ? null : resolvedTargetFnName,
        outputs: functionOnly ? null : (outputMode === 'MULTI' ? outputs : null),
        definition,
        unit: unit.trim(),
        decimal_places: Number(decimalPlaces) || 0,
        min_value: minValue === '' ? null : Number(minValue),
        max_value: maxValue === '' ? null : Number(maxValue),
        default_fallback: Number(defaultFallback) || 0,
        apply_all_groups: applyAllGroups,
        machine_groups: applyAllGroups ? [] : selectedGroups,
        machine_nos: applyAllGroups ? [] : selectedMachines,
      };
      if (isEditing) {
        await api.put(`/formulas/${initialFormula.id}`, payload);
        toast.success(`Formula "${payload.name}" berhasil diperbarui.`);
      } else {
        await api.post('/formulas/', payload);
        toast.success(`Formula "${payload.name}" berhasil dibuat & siap dipakai!`);
      }
      onSaved?.();
      onClose();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Gagal menyimpan formula.'));
    } finally {
      setSaving(false);
    }
  };

  const outerProps = asPage
    ? { className: 'w-full' }
    : {
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': 'Editor Formula Parameter',
      onClick: onClose,
      className: 'fixed inset-0 z-[70] flex items-center justify-center bg-black/65 backdrop-blur-sm p-3 sm:p-4 animate-in fade-in',
    };

  const cardClassName = asPage
    ? 'w-full min-h-[calc(100vh-8rem)] lg:h-[calc(100vh-7.5rem)] rounded-xl border border-stroke dark:border-strokedark bg-white dark:bg-boxdark shadow-sm flex flex-col overflow-hidden'
    : `w-full max-w-[96vw] ${showMachconfPanel ? 'xl:max-w-[1440px]' : 'xl:max-w-6xl'} max-h-[90vh] rounded-xl border border-stroke dark:border-strokedark bg-white dark:bg-boxdark shadow-2xl flex flex-col overflow-hidden transition-all`;

  return (
    <div {...outerProps}>
      <div
        onClick={asPage ? undefined : (e) => e.stopPropagation()}
        className={cardClassName}
      >
        {/* TOP HEADER */}
        <div className="shrink-0 flex items-center justify-between gap-3 px-5 py-3 border-b border-stroke dark:border-strokedark bg-gray-50/80 dark:bg-meta-4/30">
          <div className="flex items-center gap-2.5 min-w-0">
            {asPage && (
              <button
                type="button"
                onClick={onClose}
                title="Kembali"
                className="p-2 rounded-lg bg-gray-100 dark:bg-meta-4 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-700 dark:text-gray-200 transition shrink-0"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
            )}
            <div className="h-8 w-8 rounded-lg bg-primary text-white flex items-center justify-center shadow-xs shrink-0">
              <Calculator className="h-4 w-4" />
            </div>
            <div className="flex items-center gap-2 flex-wrap min-w-0">
              <h2 className="text-sm font-bold text-black dark:text-white truncate">
                {functionOnly
                  ? (isEditing ? `Edit Fungsi: ${initialFormula.code}` : 'Buat Fungsi Baru')
                  : (isEditing ? `Edit Formula: ${initialFormula.code}` : 'Buat Formula Baru')}
              </h2>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowSimulatorModal(true)}
              className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-bold border transition shadow-xs ${simResult.ok
                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700 hover:bg-emerald-100 dark:hover:bg-emerald-950/70'
                : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-300 dark:border-rose-700 hover:bg-rose-100'
                }`}
              title="Buka Simulator Uji Coba Instan"
            >
              <Play className="h-3.5 w-3.5" />
              <span>Simulator Uji Coba</span>
              <span className="px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-900/80 font-mono text-[11px]">
                {simResult.ok
                  ? outputMode === 'SINGLE'
                    ? `${simResult.value}${unit ? ` ${unit}` : ''}`
                    : `${Object.keys(simResult.values || {}).length} Param`
                  : 'Error'}
              </span>
            </button>
            {!asPage && (
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-lg text-gray-400 hover:text-black dark:hover:text-white hover:bg-gray-100 dark:hover:bg-meta-4"
              >
                <X className="h-5 w-5" />
              </button>
            )}
          </div>
        </div>

        {/* TWO-COLUMN VISUAL BUILDER + CONDITIONAL RIGHT MACHCONF PANEL */}
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 overflow-y-auto lg:overflow-hidden">
          <div className={`${showMachconfPanel ? 'lg:col-span-8' : 'lg:col-span-12'} lg:overflow-y-auto p-3 sm:p-4 space-y-2.5`}>
            {/* 1. NAMA FORMULA + TOMBOL PENGATURAN LANJUTAN */}
            <div className="flex flex-col sm:flex-row sm:items-end gap-2">
              <div className="flex-1">
                <label className="block text-[10px] font-bold text-gray-700 dark:text-gray-300 mb-0.5">
                  Nama Formula *
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Contoh: Volume Air Otomatis / Suhu Jenis Kain"
                  className="w-full text-xs font-bold rounded-md border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-black dark:text-white outline-none focus:border-primary"
                />
              </div>
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className={`shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-[11px] font-bold transition ${showAdvanced
                  ? 'border-indigo-400 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300'
                  : 'border-stroke dark:border-gray-700 bg-gray-50 dark:bg-slate-900 text-gray-600 dark:text-gray-300 hover:border-primary'
                  }`}
              >
                <Sliders className="h-3 w-3" />
                <span>Pengaturan Lanjutan</span>
                <ChevronDown className={`h-3 w-3 transition-transform ${showAdvanced ? 'rotate-180' : ''}`} />
              </button>
            </div>

            {/* PENGATURAN LANJUTAN (COLLAPSIBLE — KODE, MODE OUTPUT, BATAS MIN/MAKS, FALLBACK) */}
            {showAdvanced && (
              <div className="p-3 rounded-lg border border-indigo-200 dark:border-indigo-800/60 bg-indigo-50/30 dark:bg-indigo-950/15 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                  <div className="sm:col-span-4">
                    <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Kode (Opsional)</label>
                    <input
                      type="text"
                      value={code}
                      onChange={(e) => setCode(e.target.value.toUpperCase())}
                      placeholder="Auto (FX-...)"
                      className="w-full text-xs font-mono font-bold rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white outline-none focus:border-primary"
                    />
                  </div>
                  <div className="sm:col-span-8 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-gray-600 dark:text-gray-300">Mode Output:</span>
                    <div className="flex rounded-lg overflow-hidden border border-indigo-300 dark:border-indigo-700 text-[11px] font-bold">
                      <button
                        type="button"
                        onClick={() => handleSwitchOutputMode('SINGLE')}
                        className={`px-2.5 py-1 transition ${outputMode === 'SINGLE'
                          ? 'bg-indigo-600 text-white'
                          : 'bg-white dark:bg-slate-900 text-gray-600 dark:text-gray-300'
                          }`}
                      >
                        1 Parameter
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSwitchOutputMode('MULTI')}
                        className={`px-2.5 py-1 transition ${outputMode === 'MULTI'
                          ? 'bg-indigo-600 text-white'
                          : 'bg-white dark:bg-slate-900 text-gray-600 dark:text-gray-300'
                          }`}
                      >
                        Banyak Parameter
                      </button>
                    </div>
                  </div>
                </div>

                {outputMode === 'MULTI' ? (
                  <div className="space-y-2 pt-1 border-t border-indigo-200/70 dark:border-indigo-800/50">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-gray-600 dark:text-gray-300">
                        Daftar Parameter Output ({outputs.length})
                      </span>
                      <button
                        type="button"
                        onClick={handleAddOutputParameter}
                        className="flex items-center gap-1 px-2 py-0.5 text-[11px] font-bold rounded bg-indigo-600 text-white hover:bg-indigo-700 shrink-0"
                      >
                        <Plus className="h-3 w-3" /> Tambah Output
                      </button>
                    </div>
                    <div className="space-y-1.5">
                      {outputs.map((o, idx) => {
                        const rowFnParams = getTcFunctionParams(o.target_function_id);
                        return (
                          <div key={o.key} className="grid grid-cols-12 gap-1.5 items-center">
                            <FunctionAutocomplete
                              value={o.target_function_id ? String(o.target_function_id) : ''}
                              onChange={(fnIdStr) => {
                                const fnIdNum = fnIdStr ? Number(fnIdStr) : null;
                                const fnObj = fnIdStr ? mergedTcFunctions[fnIdStr] : null;
                                const params = getTcFunctionParams(fnIdStr);
                                const slot = o.default_param_slot || 1;
                                const tcP = params.find((tp) => tp.slot === slot) || params[0];
                                setOutputs((prev) =>
                                  prev.map((item, i) =>
                                    i === idx
                                      ? {
                                        ...item,
                                        target_function_id: fnIdNum,
                                        target_function_name: fnObj?.name || null,
                                        ...(tcP
                                          ? {
                                            default_param_slot: tcP.slot,
                                            label: tcP.name,
                                            unit: tcP.unit,
                                            min_value: tcP.min,
                                            max_value: tcP.max !== undefined ? Math.round(tcP.max) : null,
                                            default_fallback: tcP.defaultVal,
                                          }
                                          : {}),
                                      }
                                      : item
                                  )
                                );
                              }}
                              options={tcFunctionOptions}
                              title="Target Fungsi Mesin untuk output ini"
                              className="col-span-3"
                            />
                            <select
                              value={o.default_param_slot || 1}
                              onChange={(e) => {
                                const slot = Number(e.target.value);
                                const tcP = rowFnParams.find((tp) => tp.slot === slot);
                                setOutputs((prev) =>
                                  prev.map((item, i) =>
                                    i === idx
                                      ? {
                                        ...item,
                                        default_param_slot: slot,
                                        ...(tcP
                                          ? {
                                            label: tcP.name,
                                            unit: tcP.unit,
                                            min_value: tcP.min,
                                            max_value: tcP.max !== undefined ? Math.round(tcP.max) : null,
                                            default_fallback: tcP.defaultVal,
                                          }
                                          : {}),
                                      }
                                      : item
                                  )
                                );
                              }}
                              className="col-span-2 text-[11px] font-bold rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-1.5 py-1 text-black dark:text-white"
                            >
                              {rowFnParams.length > 0
                                ? rowFnParams.map((tp) => (
                                  <option key={tp.slot} value={tp.slot}>
                                    P{tp.slot}: {tp.name}
                                  </option>
                                ))
                                : [1, 2, 3, 4, 5, 6].map((s) => (
                                  <option key={s} value={s}>Slot P{s}</option>
                                ))}
                            </select>
                            <input
                              type="text"
                              value={o.label}
                              onChange={(e) =>
                                setOutputs((prev) => prev.map((it, i) => (i === idx ? { ...it, label: e.target.value } : it)))
                              }
                              placeholder="Label parameter"
                              className="col-span-3 text-xs rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                            />
                            <input
                              type="text"
                              value={o.unit || ''}
                              onChange={(e) =>
                                setOutputs((prev) => prev.map((it, i) => (i === idx ? { ...it, unit: e.target.value } : it)))
                              }
                              placeholder="Satuan"
                              className="col-span-1 text-xs font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-1.5 py-1 text-black dark:text-white"
                            />
                            <input
                              type="number"
                              step="any"
                              value={o.default_fallback ?? 0}
                              onChange={(e) =>
                                setOutputs((prev) => prev.map((it, i) => (i === idx ? { ...it, default_fallback: parseFloat(e.target.value) || 0 } : it)))
                              }
                              placeholder="Default"
                              title="Nilai default / fallback"
                              className="col-span-2 text-xs font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                            />
                            <button
                              type="button"
                              disabled={outputs.length <= 1}
                              onClick={() => setOutputs((prev) => prev.filter((_, i) => i !== idx))}
                              className="col-span-1 p-1 text-rose-500 hover:bg-rose-50 rounded disabled:opacity-30 flex justify-center"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1 border-t border-indigo-200/70 dark:border-indigo-800/50">
                    <div>
                      <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Satuan</label>
                      <input
                        type="text"
                        value={unit}
                        onChange={(e) => setUnit(e.target.value)}
                        placeholder="L / °C / min"
                        className="w-full text-xs font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Desimal</label>
                      <select
                        value={decimalPlaces}
                        onChange={(e) => setDecimalPlaces(Number(e.target.value))}
                        className="w-full text-xs rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                      >
                        <option value={0}>0 (Bulat)</option>
                        <option value={1}>1 angka</option>
                        <option value={2}>2 angka</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Batas Min</label>
                      <input
                        type="number"
                        step="any"
                        value={minValue}
                        onChange={(e) => setMinValue(e.target.value)}
                        placeholder="Bebas"
                        className="w-full text-xs font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Batas Maks</label>
                      <input
                        type="number"
                        step="any"
                        value={maxValue}
                        onChange={(e) => setMaxValue(e.target.value)}
                        placeholder="Bebas"
                        className="w-full text-xs font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Fallback</label>
                      <input
                        type="number"
                        step="any"
                        value={defaultFallback}
                        onChange={(e) => setDefaultFallback(e.target.value)}
                        className="w-full text-xs font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* 2. PILIH JENIS RUMUS (1 BARIS RINGKAS) */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex flex-wrap rounded-md border border-stroke dark:border-strokedark bg-gray-100/80 dark:bg-slate-900 p-0.5 gap-0.5">
                {FORMULA_TYPE_TABS.map((tab) => {
                  const Icon = tab.icon;
                  const active = formulaType === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => handleSwitchType(tab.id)}
                      title={tab.desc}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-bold transition ${active
                        ? 'bg-primary text-white shadow-xs'
                        : 'text-gray-600 dark:text-gray-300 hover:bg-white dark:hover:bg-slate-800'
                        }`}
                    >
                      <Icon className="h-3 w-3 shrink-0" />
                      <span>{tab.label}</span>
                    </button>
                  );
                })}
              </div>
              {formulaType !== 'MATH' && (
                <button
                  type="button"
                  onClick={() => setShowChipBar((v) => !v)}
                  className="text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-1"
                >
                  <span>{showChipBar ? 'Sembunyikan Chip Rumus' : '+ Chip Variabel / Operator'}</span>
                </button>
              )}
            </div>

            {/* VARIABLE & OPERATOR QUICK CHIP BAR (OTOMATIS TAMPIL HANYA DI MATH ATAU SAAT DIKLIK) */}
            {(formulaType === 'MATH' || showChipBar) && (
              <div className="p-2 rounded-md bg-slate-50 dark:bg-slate-900/60 border border-stroke dark:border-strokedark space-y-1">
                <div className="flex flex-wrap gap-1 items-center">
                  <span className="text-[9px] font-bold text-gray-500 uppercase mr-1">Batch:</span>
                  {DEFAULT_BATCH_VARIABLES.filter((v) => v.type === 'number' && v.group !== 'Config Mesin (MACHCONF)').map((v) => (
                    <div key={v.key} className="relative group/chip">
                      <button
                        type="button"
                        onClick={() => insertToken(v.key)}
                        className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-blue-100 dark:bg-blue-950/60 text-blue-800 dark:text-blue-200 hover:bg-blue-600 hover:text-white transition"
                        title={`${v.label} (${v.key}) — ${v.description || ''}`}
                      >
                        + {v.label}
                      </button>
                      <div className="pointer-events-none hidden group-hover/chip:block group-focus-within/chip:block absolute left-0 top-full mt-1 z-50 w-64 p-2 rounded-lg border border-stroke dark:border-strokedark bg-white dark:bg-slate-900 shadow-xl text-left">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-bold text-black dark:text-white truncate">{v.label}</span>
                          {v.unit && (
                            <span className="shrink-0 px-1 py-0.2 rounded bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 font-mono text-[9px] font-bold">
                              {v.unit}
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] font-mono text-primary mt-0.5">{v.key}</div>
                        {v.description && (
                          <p className="text-[10px] text-gray-600 dark:text-gray-300 mt-1 leading-snug">
                            {v.description}
                          </p>
                        )}
                        {v.sample !== undefined && (
                          <div className="text-[9px] text-gray-400 mt-1">
                            Contoh nilai: <span className="font-mono font-semibold text-gray-600 dark:text-gray-200">{v.sample}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="flex flex-wrap gap-1 pt-0.5 items-center">
                  <span className="text-[9px] font-bold text-gray-500 uppercase mr-1">Operator:</span>
                  {QUICK_MATH_TOKENS.map((t) => (
                    <div key={t.label} className="relative group/op">
                      <button
                        type="button"
                        onClick={() => insertToken(t.insert)}
                        className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-gray-200/80 dark:bg-meta-4 text-gray-800 dark:text-gray-200 hover:bg-primary hover:text-white transition"
                        title={t.description || t.label}
                      >
                        {t.label}
                      </button>
                      {t.description && (
                        <div className="pointer-events-none hidden group-hover/op:block group-focus-within/op:block absolute left-0 top-full mt-1 z-50 w-56 p-2 rounded-lg border border-stroke dark:border-strokedark bg-white dark:bg-slate-900 shadow-xl text-left">
                          <div className="text-[10px] font-mono font-bold text-primary">{t.label}</div>
                          <p className="text-[10px] text-gray-600 dark:text-gray-300 mt-0.5 leading-snug">
                            {t.description}
                          </p>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 4. BUILDER AREA BY TYPE */}
            {formulaType === 'MATH' && (
              <div className="p-3 rounded-lg border border-blue-200 dark:border-blue-800/60 bg-blue-50/30 dark:bg-blue-950/15 space-y-2">
                <div className="text-[11px] font-bold text-blue-800 dark:text-blue-300">
                  Rumus Matematika Langsung
                </div>
                {renderResultInputs(
                  definition.expression ?? '',
                  (v) => setDefinition({ ...definition, expression: v }),
                  definition.expressions || {},
                  (k, v) =>
                    setDefinition({
                      ...definition,
                      expressions: { ...(definition.expressions || {}), [k]: v },
                    }),
                  false,
                  { kind: 'math', label: 'Rumus Utama' }
                )}
              </div>
            )}

            {formulaType === 'IF_ELSE' && (
              <div className="space-y-3">
                {(definition.rules || []).map((rule, rIdx) => {
                  const isMatched = simResult.ok && simResult.matched_rule_index === rIdx;
                  return (
                    <div
                      key={rIdx}
                      className={`p-3.5 rounded-xl border-2 space-y-2.5 transition ${isMatched
                        ? 'border-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/20'
                        : 'border-purple-200 dark:border-purple-800/60 bg-purple-50/20 dark:bg-purple-950/10'
                        }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="px-2 py-0.5 rounded text-[10px] font-black uppercase bg-purple-600 text-white">
                            {rIdx === 0 ? 'Kondisi 1' : `Kondisi #${rIdx + 1}`}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            const rules = (definition.rules || []).filter((_, i) => i !== rIdx);
                            setDefinition({ ...definition, rules });
                          }}
                          className="text-rose-500 hover:bg-rose-50 p-1 rounded"
                          title="Hapus kondisi"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      {/* Conditions list */}
                      <div className="space-y-2 pl-2 border-l-2 border-purple-300 dark:border-purple-700">
                        {(rule.conditions || []).map((cond, cIdx) => {
                          const isNum = NUMERIC_VAR_KEYS.has(cond.var);
                          const sliceMode = !isNum ? (cond.slice_mode || (Number(cond.slice_start) >= 1 ? 'mid' : '')) : '';
                          const hasSlice = Boolean(sliceMode);
                          const ops = (isNum || sliceMode === 'len')
                            ? NUMERIC_OPERATORS
                            : hasSlice
                              ? [...TEXT_OPERATORS, ...NUMERIC_OPERATORS.filter((o) => !['==', '!='].includes(o.value))]
                              : TEXT_OPERATORS;
                          return (
                            <div key={cIdx} className="flex flex-wrap items-center gap-1.5">
                              {cIdx > 0 && (
                                <select
                                  value={rule.logic || 'AND'}
                                  onChange={(e) => {
                                    const rules = [...(definition.rules || [])];
                                    rules[rIdx] = { ...rules[rIdx], logic: e.target.value };
                                    setDefinition({ ...definition, rules });
                                  }}
                                  className="text-[10px] font-black rounded bg-purple-100 dark:bg-purple-900/50 text-purple-800 dark:text-purple-200 px-1.5 py-1"
                                >
                                  <option value="AND">DAN</option>
                                  <option value="OR">ATAU</option>
                                </select>
                              )}
                              <select
                                value={cond.var}
                                onChange={(e) => {
                                  const newVar = e.target.value;
                                  const newIsNum = NUMERIC_VAR_KEYS.has(newVar);
                                  const rules = [...(definition.rules || [])];
                                  const conds = [...(rules[rIdx].conditions || [])];
                                  conds[cIdx] = {
                                    ...conds[cIdx],
                                    var: newVar,
                                    op: newIsNum ? '>' : 'equals',
                                    value: newIsNum ? 0 : '',
                                    ...(newIsNum ? { slice_mode: undefined, slice_start: undefined, slice_len: undefined, slice_trim: undefined } : {}),
                                  };
                                  rules[rIdx] = { ...rules[rIdx], conditions: conds };
                                  setDefinition({ ...definition, rules });
                                }}
                                className="text-xs font-bold rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-black dark:text-white"
                              >
                                <optgroup label="Fisik & Kapasitas (Angka)">
                                  {DEFAULT_BATCH_VARIABLES.filter((v) => v.type === 'number').map((v) => (
                                    <option key={v.key} value={v.key}>
                                      {v.label} ({v.unit})
                                    </option>
                                  ))}
                                </optgroup>
                                <optgroup label="Kain, Warna & Proses">
                                  {DEFAULT_BATCH_VARIABLES.filter((v) => v.type !== 'number').map((v) => (
                                    <option key={v.key} value={v.key}>
                                      {v.label}
                                    </option>
                                  ))}
                                </optgroup>
                              </select>

                              {!isNum && (
                                hasSlice ? (
                                  <div className="inline-flex items-center gap-1 rounded border border-amber-300 dark:border-amber-700 bg-amber-50/70 dark:bg-amber-950/30 px-1.5 py-0.5 text-[10px]">
                                    <select
                                      value={sliceMode}
                                      onChange={(e) => {
                                        const m = e.target.value;
                                        const rules = [...(definition.rules || [])];
                                        const conds = [...(rules[rIdx].conditions || [])];
                                        const next = { ...conds[cIdx], slice_mode: m };
                                        if (m === 'len' && !NUMERIC_OPERATORS.some((o) => o.value === next.op)) {
                                          next.op = '>=';
                                        }
                                        if (m === 'mid' && !next.slice_start) next.slice_start = 1;
                                        if (m !== 'len' && !next.slice_len) next.slice_len = 1;
                                        conds[cIdx] = next;
                                        rules[rIdx] = { ...rules[rIdx], conditions: conds };
                                        setDefinition({ ...definition, rules });
                                      }}
                                      title="Fungsi ekstraksi teks (Mid, Left, Right, Len)"
                                      className="font-bold rounded border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 px-1 py-0.5 text-[10px] text-amber-800 dark:text-amber-300"
                                    >
                                      <option value="mid">Mid</option>
                                      <option value="left">Left</option>
                                      <option value="right">Right</option>
                                      <option value="len">Len</option>
                                    </select>
                                    <select
                                      value={cond.slice_trim || 'rtrim'}
                                      onChange={(e) => {
                                        const rules = [...(definition.rules || [])];
                                        const conds = [...(rules[rIdx].conditions || [])];
                                        conds[cIdx] = { ...conds[cIdx], slice_trim: e.target.value };
                                        rules[rIdx] = { ...rules[rIdx], conditions: conds };
                                        setDefinition({ ...definition, rules });
                                      }}
                                      title="Mode hapus spasi sebelum diproses"
                                      className="rounded border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 px-1 py-0.5 text-[10px] text-black dark:text-white"
                                    >
                                      <option value="rtrim">RTrim</option>
                                      <option value="trim">Trim</option>
                                      <option value="ltrim">LTrim</option>
                                      <option value="none">Asli</option>
                                    </select>
                                    {sliceMode === 'mid' && (
                                      <>
                                        <span className="text-gray-500">Pos</span>
                                        <input
                                          type="number"
                                          min={1}
                                          value={cond.slice_start ?? 1}
                                          onChange={(e) => {
                                            const rules = [...(definition.rules || [])];
                                            const conds = [...(rules[rIdx].conditions || [])];
                                            conds[cIdx] = { ...conds[cIdx], slice_start: Math.max(1, parseInt(e.target.value || '1', 10)) };
                                            rules[rIdx] = { ...rules[rIdx], conditions: conds };
                                            setDefinition({ ...definition, rules });
                                          }}
                                          title="Posisi karakter mulai (1-based)"
                                          className="w-10 font-mono rounded border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 px-1 py-0.5 text-[10px] text-center text-black dark:text-white"
                                        />
                                      </>
                                    )}
                                    {sliceMode !== 'len' && (
                                      <>
                                        <span className="text-gray-500">Pjg</span>
                                        <input
                                          type="number"
                                          min={1}
                                          value={cond.slice_len ?? 1}
                                          onChange={(e) => {
                                            const rules = [...(definition.rules || [])];
                                            const conds = [...(rules[rIdx].conditions || [])];
                                            conds[cIdx] = { ...conds[cIdx], slice_len: Math.max(1, parseInt(e.target.value || '1', 10)) };
                                            rules[rIdx] = { ...rules[rIdx], conditions: conds };
                                            setDefinition({ ...definition, rules });
                                          }}
                                          title="Jumlah karakter yang diambil"
                                          className="w-10 font-mono rounded border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 px-1 py-0.5 text-[10px] text-center text-black dark:text-white"
                                        />
                                      </>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const rules = [...(definition.rules || [])];
                                        const conds = [...(rules[rIdx].conditions || [])];
                                        const { slice_mode, slice_start, slice_len, slice_trim, ...rest } = conds[cIdx];
                                        conds[cIdx] = rest;
                                        rules[rIdx] = { ...rules[rIdx], conditions: conds };
                                        setDefinition({ ...definition, rules });
                                      }}
                                      title="Hapus fungsi teks"
                                      className="text-rose-500 hover:text-rose-700 font-bold px-0.5"
                                    >
                                      ×
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const rules = [...(definition.rules || [])];
                                      const conds = [...(rules[rIdx].conditions || [])];
                                      conds[cIdx] = { ...conds[cIdx], slice_mode: 'mid', slice_start: 1, slice_len: 1, slice_trim: 'rtrim' };
                                      rules[rIdx] = { ...rules[rIdx], conditions: conds };
                                      setDefinition({ ...definition, rules });
                                    }}
                                    title="Tambah fungsi teks: Mid, Left, Right, atau Len (+ Trim)"
                                    className="text-[10px] font-bold px-1.5 py-1 rounded border border-dashed border-amber-400 text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30"
                                  >
                                    + Mid / Fungsi
                                  </button>
                                )
                              )}

                              <select
                                value={cond.op}
                                onChange={(e) => {
                                  const rules = [...(definition.rules || [])];
                                  const conds = [...(rules[rIdx].conditions || [])];
                                  conds[cIdx] = { ...conds[cIdx], op: e.target.value };
                                  rules[rIdx] = { ...rules[rIdx], conditions: conds };
                                  setDefinition({ ...definition, rules });
                                }}
                                className="text-xs rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-black dark:text-white"
                              >
                                {ops.map((o) => (
                                  <option key={o.value} value={o.value}>{o.label}</option>
                                ))}
                              </select>

                              {renderConditionValueInput(
                                cond,
                                (newVal) => {
                                  const rules = [...(definition.rules || [])];
                                  const conds = [...(rules[rIdx].conditions || [])];
                                  conds[cIdx] = { ...conds[cIdx], value: newVal };
                                  rules[rIdx] = { ...rules[rIdx], conditions: conds };
                                  setDefinition({ ...definition, rules });
                                },
                                {
                                  kind: 'if_cond',
                                  rIdx,
                                  cIdx,
                                  label: `Kondisi #${rIdx + 1} · Syarat #${cIdx + 1}`,
                                }
                              )}

                              {cond.op === 'between' && (
                                <input
                                  type="number"
                                  step="any"
                                  value={cond.value2 ?? ''}
                                  onChange={(e) => {
                                    const rules = [...(definition.rules || [])];
                                    const conds = [...(rules[rIdx].conditions || [])];
                                    conds[cIdx] = { ...conds[cIdx], value2: e.target.value };
                                    rules[rIdx] = { ...rules[rIdx], conditions: conds };
                                    setDefinition({ ...definition, rules });
                                  }}
                                  placeholder="Maks"
                                  className="w-20 text-xs font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-black dark:text-white"
                                />
                              )}

                              {(rule.conditions || []).length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const rules = [...(definition.rules || [])];
                                    rules[rIdx] = {
                                      ...rules[rIdx],
                                      conditions: rules[rIdx].conditions.filter((_, i) => i !== cIdx),
                                    };
                                    setDefinition({ ...definition, rules });
                                  }}
                                  className="text-gray-400 hover:text-rose-500 p-1"
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          );
                        })}

                        <button
                          type="button"
                          onClick={() => {
                            const rules = [...(definition.rules || [])];
                            rules[rIdx] = {
                              ...rules[rIdx],
                              conditions: [
                                ...(rules[rIdx].conditions || []),
                                { var: 'fabric_weight_kg', op: '>', value: 200 },
                              ],
                            };
                            setDefinition({ ...definition, rules });
                          }}
                          className="text-[11px] font-bold text-purple-600 dark:text-purple-400 hover:underline flex items-center gap-1"
                        >
                          <Plus className="h-3 w-3" /> Tambah Syarat (DAN / ATAU)
                        </button>
                      </div>

                      {/* THEN Result */}
                      <div className="flex flex-col sm:flex-row sm:items-start gap-2 pt-2 border-t border-purple-200/70 dark:border-purple-800/50">
                        <span className="shrink-0 pt-1 text-[11px] font-black text-indigo-700 dark:text-indigo-300">
                          → MAKA HASIL:
                        </span>
                        {renderResultInputs(
                          rule.result_expr ?? '',
                          (v) => {
                            const rules = [...(definition.rules || [])];
                            rules[rIdx] = { ...rules[rIdx], result_expr: v };
                            setDefinition({ ...definition, rules });
                          },
                          rule.outputs || {},
                          (k, v) => {
                            const rules = [...(definition.rules || [])];
                            rules[rIdx] = { ...rules[rIdx], outputs: { ...(rules[rIdx].outputs || {}), [k]: v } };
                            setDefinition({ ...definition, rules });
                          },
                          false,
                          { kind: 'if_result', rIdx, label: `Hasil Kondisi #${rIdx + 1}` }
                        )}
                      </div>
                    </div>
                  );
                })}

                <button
                  type="button"
                  onClick={() => {
                    const rules = [
                      ...(definition.rules || []),
                      {
                        label: `Kondisi ${(definition.rules || []).length + 1}`,
                        logic: 'AND',
                        conditions: [{ var: 'fabric_weight_kg', op: '>', value: 300 }],
                        result_expr: '0',
                        outputs: Object.fromEntries(outputs.map((o) => [o.key, '0'])),
                      },
                    ];
                    setDefinition({ ...definition, rules });
                  }}
                  className="w-full py-2 rounded-lg border-2 border-dashed border-purple-300 dark:border-purple-700 text-xs font-bold text-purple-700 dark:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-950/30 transition flex items-center justify-center gap-1.5"
                >
                  <Plus className="h-4 w-4" /> Tambah Kondisi Lain
                </button>

                {/* ELSE / DEFAULT */}
                <div className="p-3.5 rounded-xl border-2 space-y-2 border-gray-300 dark:border-gray-700 bg-gray-50/70 dark:bg-meta-4/30">
                  <div className="flex items-center justify-between">
                    <span className="px-2 py-0.5 rounded text-[10px] font-black uppercase bg-slate-700 text-white">
                      SELAIN ITU
                    </span>
                  </div>
                  <div className="flex flex-col sm:flex-row sm:items-start gap-2">
                    <span className="shrink-0 pt-1 text-[11px] font-bold text-gray-600 dark:text-gray-300">→ HASIL DEFAULT:</span>
                    {renderResultInputs(
                      definition.else_expr ?? '',
                      (v) => setDefinition({ ...definition, else_expr: v }),
                      definition.else_outputs || {},
                      (k, v) =>
                        setDefinition({
                          ...definition,
                          else_outputs: { ...(definition.else_outputs || {}), [k]: v },
                        }),
                      false,
                      { kind: 'if_else', label: 'Hasil Default (SELAIN ITU)' }
                    )}
                  </div>
                </div>
              </div>
            )}

            {formulaType === 'RANGE_TABLE' && (
              <div className="p-4 rounded-xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/25 dark:bg-amber-950/10 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-black dark:text-white">Variabel Rentang:</span>
                    <select
                      value={definition.input_var || 'fabric_weight_kg'}
                      onChange={(e) => setDefinition({ ...definition, input_var: e.target.value })}
                      className="text-xs font-bold rounded border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-black dark:text-white"
                    >
                      {DEFAULT_BATCH_VARIABLES.filter((v) => v.type === 'number').map((v) => (
                        <option key={v.key} value={v.key}>
                          {v.label} ({v.unit})
                        </option>
                      ))}
                    </select>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const rows = [
                        ...(definition.rows || []),
                        { min: 0, max: null, result_expr: '0', outputs: Object.fromEntries(outputs.map((o) => [o.key, '0'])), label: '' },
                      ];
                      setDefinition({ ...definition, rows });
                    }}
                    className="flex items-center gap-1 px-2.5 py-1 text-xs font-bold rounded bg-amber-600 text-white hover:bg-amber-700"
                  >
                    <Plus className="h-3.5 w-3.5" /> Tambah Baris
                  </button>
                </div>

                <div className="space-y-2">
                  {(definition.rows || []).map((row, idx) => {
                    const isMatched = simResult.ok && simResult.matched_rule_index === idx;
                    return (
                      <div
                        key={idx}
                        className={`p-2.5 rounded-lg border flex flex-col gap-2 ${isMatched
                          ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/25'
                          : 'border-stroke dark:border-strokedark bg-white dark:bg-boxdark'
                          }`}
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[10px] font-bold text-gray-500">Dari (≥):</span>
                          <input
                            type="number"
                            step="any"
                            value={row.min ?? ''}
                            onChange={(e) => {
                              const rows = [...(definition.rows || [])];
                              rows[idx] = { ...rows[idx], min: e.target.value === '' ? null : Number(e.target.value) };
                              setDefinition({ ...definition, rows });
                            }}
                            placeholder="-∞"
                            className="w-24 text-xs font-mono rounded border border-stroke dark:border-gray-700 bg-transparent px-2 py-1 text-black dark:text-white"
                          />
                          <span className="text-[10px] font-bold text-gray-500">Sampai (≤):</span>
                          <input
                            type="number"
                            step="any"
                            value={row.max ?? ''}
                            onChange={(e) => {
                              const rows = [...(definition.rows || [])];
                              rows[idx] = { ...rows[idx], max: e.target.value === '' ? null : Number(e.target.value) };
                              setDefinition({ ...definition, rows });
                            }}
                            placeholder="∞ (Tak terbatas)"
                            className="w-28 text-xs font-mono rounded border border-stroke dark:border-gray-700 bg-transparent px-2 py-1 text-black dark:text-white"
                          />
                          <input
                            type="text"
                            value={row.label || ''}
                            onChange={(e) => {
                              const rows = [...(definition.rows || [])];
                              rows[idx] = { ...rows[idx], label: e.target.value };
                              setDefinition({ ...definition, rows });
                            }}
                            placeholder="Label (mis. Lot Besar)"
                            className="flex-1 min-w-[110px] text-xs rounded border border-stroke dark:border-gray-700 bg-transparent px-2 py-1 text-black dark:text-white"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              const rows = (definition.rows || []).filter((_, i) => i !== idx);
                              setDefinition({ ...definition, rows });
                            }}
                            className="text-rose-500 hover:bg-rose-50 p-1 rounded"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-[10px] font-black text-indigo-700 dark:text-indigo-300 shrink-0">→ HASIL:</span>
                          {renderResultInputs(
                            row.result_expr ?? '',
                            (v) => {
                              const rows = [...(definition.rows || [])];
                              rows[idx] = { ...rows[idx], result_expr: v };
                              setDefinition({ ...definition, rows });
                            },
                            row.outputs || {},
                            (k, v) => {
                              const rows = [...(definition.rows || [])];
                              rows[idx] = { ...rows[idx], outputs: { ...(rows[idx].outputs || {}), [k]: v } };
                              setDefinition({ ...definition, rows });
                            },
                            true,
                            { kind: 'table_row', rIdx: idx, label: `Hasil Rentang #${idx + 1}` }
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Default outside range */}
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-2 border-t border-amber-200 dark:border-amber-800/60">
                  <span className="text-[11px] font-bold text-gray-600 dark:text-gray-300 shrink-0">Default (Di luar rentang):</span>
                  {renderResultInputs(
                    definition.default_expr ?? '',
                    (v) => setDefinition({ ...definition, default_expr: v }),
                    definition.default_outputs || {},
                    (k, v) =>
                      setDefinition({
                        ...definition,
                        default_outputs: { ...(definition.default_outputs || {}), [k]: v },
                      }),
                    true,
                    { kind: 'table_default', label: 'Hasil Default' }
                  )}
                </div>
              </div>
            )}

            {formulaType === 'LOOKUP_TABLE' && (
              <div className="p-4 rounded-xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/25 dark:bg-emerald-950/10 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold text-black dark:text-white">Petakan Berdasarkan:</span>
                    <select
                      value={definition.input_var || 'fabric_type'}
                      onChange={(e) => setDefinition({ ...definition, input_var: e.target.value })}
                      className="text-xs font-bold rounded border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-black dark:text-white"
                    >
                      {DEFAULT_BATCH_VARIABLES.filter((v) => v.type !== 'number').map((v) => (
                        <option key={v.key} value={v.key}>
                          {v.label}
                        </option>
                      ))}
                    </select>
                    <select
                      value={definition.match_mode || 'contains'}
                      onChange={(e) => setDefinition({ ...definition, match_mode: e.target.value })}
                      className="text-xs rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-black dark:text-white"
                    >
                      <option value="contains">Mengandung kata</option>
                      <option value="equals">Sama persis</option>
                    </select>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const rows = [
                        ...(definition.rows || []),
                        { match_values: '', match_mode: definition.match_mode || 'contains', result_expr: '0', outputs: Object.fromEntries(outputs.map((o) => [o.key, '0'])), label: '' },
                      ];
                      setDefinition({ ...definition, rows });
                    }}
                    className="flex items-center gap-1 px-2.5 py-1 text-xs font-bold rounded bg-emerald-600 text-white hover:bg-emerald-700"
                  >
                    <Plus className="h-3.5 w-3.5" /> Tambah Baris
                  </button>
                </div>

                {/* Quick suggestion dropdown for category variable */}
                {(() => {
                  const varMeta = DEFAULT_BATCH_VARIABLES.find((v) => v.key === (definition.input_var || 'fabric_type'));
                  return (
                    <div className="space-y-2">
                      {(definition.rows || []).map((row, idx) => {
                        const isMatched = simResult.ok && simResult.matched_rule_index === idx;
                        return (
                          <div
                            key={idx}
                            className={`p-2.5 rounded-lg border flex flex-col gap-2 ${isMatched
                              ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30'
                              : 'border-stroke dark:border-strokedark bg-white dark:bg-boxdark'
                              }`}
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              {varMeta?.options && (
                                <select
                                  value=""
                                  onChange={(e) => {
                                    if (!e.target.value) return;
                                    const rows = [...(definition.rows || [])];
                                    const cur = (rows[idx].match_values || '').trim();
                                    rows[idx] = {
                                      ...rows[idx],
                                      match_values: cur ? `${cur}, ${e.target.value}` : e.target.value,
                                    };
                                    setDefinition({ ...definition, rows });
                                  }}
                                  className="text-[11px] font-semibold rounded border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 px-2 py-1 text-emerald-800 dark:text-emerald-200"
                                >
                                  <option value="">+ Pilih {varMeta.label}...</option>
                                  {varMeta.options.map((opt) => (
                                    <option key={opt} value={opt}>
                                      {varMeta.option_labels?.[opt] || opt}
                                    </option>
                                  ))}
                                </select>
                              )}
                              <input
                                type="text"
                                value={row.match_values || ''}
                                onChange={(e) => {
                                  const rows = [...(definition.rows || [])];
                                  rows[idx] = { ...rows[idx], match_values: e.target.value };
                                  setDefinition({ ...definition, rows });
                                }}
                                placeholder="Kata kunci (pisahkan koma, mis. POLYESTER, PES)"
                                className="flex-1 min-w-[160px] text-xs font-bold rounded border border-stroke dark:border-gray-700 bg-transparent px-2 py-1 text-black dark:text-white"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  const rows = (definition.rows || []).filter((_, i) => i !== idx);
                                  setDefinition({ ...definition, rows });
                                }}
                                className="text-rose-500 hover:bg-rose-50 p-1 rounded"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="text-[10px] font-black text-indigo-700 dark:text-indigo-300 shrink-0">→ HASIL:</span>
                              {renderResultInputs(
                                row.result_expr ?? '',
                                (v) => {
                                  const rows = [...(definition.rows || [])];
                                  rows[idx] = { ...rows[idx], result_expr: v };
                                  setDefinition({ ...definition, rows });
                                },
                                row.outputs || {},
                                (k, v) => {
                                  const rows = [...(definition.rows || [])];
                                  rows[idx] = { ...rows[idx], outputs: { ...(rows[idx].outputs || {}), [k]: v } };
                                  setDefinition({ ...definition, rows });
                                },
                                true,
                                { kind: 'table_row', rIdx: idx, label: `Hasil Lookup #${idx + 1}` }
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}

                <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-2 border-t border-emerald-200 dark:border-emerald-800/60">
                  <span className="text-[11px] font-bold text-gray-600 dark:text-gray-300 shrink-0">Lainnya:</span>
                  {renderResultInputs(
                    definition.default_expr ?? '',
                    (v) => setDefinition({ ...definition, default_expr: v }),
                    definition.default_outputs || {},
                    (k, v) =>
                      setDefinition({
                        ...definition,
                        default_outputs: { ...(definition.default_outputs || {}), [k]: v },
                      }),
                    true,
                    { kind: 'table_default', label: 'Hasil Lainnya' }
                  )}
                </div>
              </div>
            )}

            {/* RINGKASAN KALIMAT NATURAL */}
            <div className="p-2.5 rounded-lg bg-gray-100/80 dark:bg-meta-4/50 border border-stroke dark:border-strokedark text-[11px] text-gray-700 dark:text-gray-200 flex items-start gap-2">
              <Sparkles className="h-3.5 w-3.5 text-primary shrink-0 mt-0.5" />
              <div>
                <span className="font-bold">Ringkasan Aturan: </span>
                <span>{humanSummary}</span>
              </div>
            </div>

            {/* PENGIRIMAN CEPAT PER GRUP MESIN & MESIN */}
            <div className="p-2.5 rounded-lg border border-stroke dark:border-strokedark space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-black dark:text-white flex items-center gap-1.5">
                  <Globe className="h-4 w-4 text-emerald-600" />
                  Kirim Formula ke Grup / Mesin:
                </span>
                <label className="flex items-center gap-1.5 text-xs font-bold text-emerald-700 dark:text-emerald-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={applyAllGroups}
                    onChange={(e) => setApplyAllGroups(e.target.checked)}
                    className="accent-emerald-600"
                  />
                  <span>Semua Mesin</span>
                </label>
              </div>
              {!applyAllGroups && (
                <div className="space-y-2.5">
                  {dedupedMachineGroups.length > 0 && (
                    <div className="space-y-1">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                        Pilih Grup Mesin ({selectedGroups.length} dipilih):
                      </span>
                      <div className="flex flex-wrap gap-1">
                        {dedupedMachineGroups.map((g) => {
                          const checked = selectedGroups.includes(g.group_name);
                          const memberNos = (g.machines || []).map((m) => String(m.machine_no || '').toUpperCase());
                          const selectedMembers = checked
                            ? memberNos.length
                            : memberNos.filter((no) => selectedMachines.includes(no)).length;
                          const isPartial = !checked && selectedMembers > 0;
                          return (
                            <button
                              key={g.group_name}
                              type="button"
                              onClick={() => toggleGroupSelection(g)}
                              className={`px-2 py-0.5 rounded text-[10px] font-bold border transition ${checked
                                ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                                : isPartial
                                  ? 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border-indigo-400 dark:border-indigo-600'
                                  : 'bg-white dark:bg-slate-900 text-gray-600 dark:text-gray-300 border-stroke dark:border-gray-700 hover:border-indigo-500'
                                }`}
                              title={
                                checked
                                  ? `Grup ${g.group_name} terpilih (${g.machine_count} mesin)`
                                  : isPartial
                                    ? `${selectedMembers} dari ${g.machine_count} mesin terpilih`
                                    : `Pilih semua mesin di ${g.group_name}`
                              }
                            >
                              {checked ? '✓ ' : isPartial ? '◐ ' : '+ '}
                              {g.group_name} ({isPartial ? `${selectedMembers}/${g.machine_count}` : g.machine_count})
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-gray-500">
                        Pilih Mesin Spesifik ({selectedMachines.length} dipilih):
                      </span>
                      <input
                        type="text"
                        value={machineFilter}
                        onChange={(e) => setMachineFilter(e.target.value)}
                        placeholder="Cari mesin..."
                        className="w-44 text-[11px] rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-0.5 text-black dark:text-white outline-none focus:border-primary"
                      />
                    </div>
                    <div className="flex flex-wrap gap-1 max-h-28 overflow-y-auto">
                      {simMachineOptions
                        .filter((m) =>
                          !machineFilter.trim() ||
                          String(m.no).toLowerCase().includes(machineFilter.trim().toLowerCase()) ||
                          String(m.group_name || '').toLowerCase().includes(machineFilter.trim().toLowerCase())
                        )
                        .map((m) => {
                          const isFromGroup = selectedGroups.includes(m.group_name);
                          const checked = selectedMachines.includes(m.no) || isFromGroup;
                          return (
                            <button
                              key={m.no}
                              type="button"
                              onClick={() => toggleMachineSelection(m.no, m.group_name)}
                              className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold border transition ${checked
                                ? isFromGroup
                                  ? 'bg-cyan-600 text-white border-indigo-400 ring-1 ring-indigo-300 dark:ring-indigo-700'
                                  : 'bg-cyan-600 text-white border-cyan-600'
                                : 'bg-white dark:bg-slate-900 text-gray-600 dark:text-gray-300 border-stroke dark:border-gray-700 hover:border-cyan-500'
                                }`}
                              title={m.label}
                            >
                              {checked ? '✓ ' : '+ '}
                              {m.no}
                            </button>
                          );
                        })}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* RIGHT GRID: PILIH MESIN & PARAMETER MACHCONF (MUNCUL SAAT MODE MACHCONF AKTIF) */}
          {showMachconfPanel && (
            <div className="lg:col-span-4 border-t lg:border-t-0 lg:border-l border-stroke dark:border-strokedark bg-gray-50/70 dark:bg-slate-900/40 flex flex-col min-h-[320px] lg:min-h-0 lg:overflow-hidden">
              <MachconfBrowserPanel
                simMachineNo={simMachineNo}
                machconfGroupName={machconfGroupName}
                loadingSimMachine={loadingSimMachine}
                simMachineOptions={simMachineOptions}
                machineGroups={dedupedMachineGroups}
                machconfCatalog={machconfCatalog}
                simCtx={simCtx}
                onSelectMachine={handleSelectMachconfMachine}
                onSelectGroup={handleSelectMachconfGroup}
                onPickParam={(paramKey) => insertToken(paramKey, { replaceCondition: true })}
                onClose={() => setShowMachconfPanel(false)}
                activeTargetLabel={activeTargetLabel}
              />
            </div>
          )}
        </div>

        {/* FOOTER */}
        <div className="shrink-0 flex items-center justify-between px-5 py-3 border-t border-stroke dark:border-strokedark bg-gray-50/80 dark:bg-meta-4/30">
          <span className="text-[11px] text-gray-500">
            Formula akan otomatis divalidasi & tersedia di Program Studio sesuai Grup Mesin terpilih.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold rounded-lg border border-stroke dark:border-strokedark text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-meta-4"
            >
              Batal
            </button>
            <button
              type="button"
              disabled={saving || !simResult.ok}
              onClick={handleSave}
              className="flex items-center gap-1.5 px-5 py-2 text-xs font-bold rounded-lg bg-primary text-white hover:bg-primary/90 disabled:opacity-50 shadow-sm transition"
            >
              <Save className="h-4 w-4" />
              <span>{saving ? 'Menyimpan...' : isEditing ? 'Simpan Perubahan' : 'Simpan Formula'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* POPUP: SIMULATOR UJI COBA INSTAN */}
      {showSimulatorModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Simulator Uji Coba Instan"
          onClick={() => setShowSimulatorModal(false)}
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-in fade-in"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl max-h-[90vh] rounded-xl border border-stroke dark:border-strokedark bg-gray-50 dark:bg-[#161618] shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-stroke dark:border-strokedark bg-white dark:bg-boxdark">
              <div className="flex items-center gap-2">
                <Play className="h-4 w-4 text-emerald-600" />
                <div>
                  <h3 className="text-xs font-black uppercase tracking-wider text-black dark:text-white">
                    Simulator Uji Coba Instan
                  </h3>
                  <p className="text-[10px] text-gray-500">Ubah contoh input batch di bawah untuk cek hasil seketika.</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowSimulatorModal(false)}
                className="p-1.5 rounded-lg text-gray-400 hover:text-black dark:hover:text-white hover:bg-gray-100 dark:hover:bg-meta-4"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">

              {/* RESULT CARD */}
              <div
                className={`p-4 rounded-xl border-2 shadow-xs space-y-2 ${simResult.ok
                  ? 'border-emerald-500 bg-white dark:bg-boxdark'
                  : 'border-rose-500 bg-rose-50 dark:bg-rose-950/30'
                  }`}
              >
                {simResult.ok ? (
                  <>
                    <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                      Hasil Kalkulasi ({simResult.matched_label})
                    </div>
                    {outputMode === 'SINGLE' ? (
                      <div className="flex items-baseline gap-1.5">
                        <span className="text-3xl font-black font-mono text-black dark:text-white tabular-nums">
                          {simResult.value}
                        </span>
                        {unit && <span className="text-sm font-bold text-gray-500">{unit}</span>}
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {Object.values(simResult.values || {}).map((item) => {
                          const outSpec = outputs.find((o) => o.key === item.key);
                          return (
                            <div
                              key={item.key}
                              className="flex items-center justify-between gap-2 text-xs py-1 border-b last:border-b-0 border-stroke dark:border-strokedark"
                            >
                              <span className="font-semibold text-gray-600 dark:text-gray-300 truncate">
                                {outSpec?.target_function_id && (
                                  <span className="mr-1 px-1 py-0.5 rounded text-[9px] font-mono font-bold bg-indigo-100 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300">
                                    F{outSpec.target_function_id}·P{outSpec.default_param_slot || 1}
                                  </span>
                                )}
                                {item.label}
                              </span>
                              <span className="font-mono font-black text-emerald-600 dark:text-emerald-400 shrink-0">
                                {item.value} {item.unit}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {simResult.clamped && (
                      <div className="text-[10px] text-amber-600 dark:text-amber-400 font-semibold flex items-center gap-1">
                        <AlertTriangle className="h-3 w-3" /> Nilai dibatasi ke rentang aman Min/Maks.
                      </div>
                    )}
                  </>
                ) : (
                  <div className="text-xs font-bold text-rose-600 dark:text-rose-400 flex items-start gap-1.5">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{simResult.error}</span>
                  </div>
                )}
              </div>

              {/* SIMULATOR INPUTS (DROPDOWN + ANGKA) */}
              <div className="space-y-2.5 text-xs">
                <div className="p-2 rounded-lg bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800/60 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[10px] font-bold text-emerald-800 dark:text-emerald-300 uppercase">
                      Muat Config Mesin (MACHCONF)
                    </label>
                    {loadingSimMachine && <span className="text-[10px] text-emerald-600">Memuat...</span>}
                  </div>
                  <select
                    value={simMachineNo}
                    onChange={(e) => handleLoadSimMachineConfig(e.target.value)}
                    className="w-full font-bold rounded border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                  >
                    <option value="">-- Nilai Manual / Default --</option>
                    {simMachineOptions.map((m) => (
                      <option key={m.no} value={m.no}>{m.label}</option>
                    ))}
                  </select>
                  <div className="grid grid-cols-3 gap-1 text-[10px] text-emerald-900 dark:text-emerald-200 font-mono">
                    <span>Kap: <b>{simCtx.machine_capacity_kg}kg</b></span>
                    <span>AirMaks: <b>{simCtx.machine_max_fill_l}L</b></span>
                    <span>Suhu: <b>{simCtx.machine_max_temp_c}°C</b></span>
                    <span>Winch: <b>{simCtx.machine_winch_max_speed}</b></span>
                    <span>DT1: <b>{simCtx.machine_dt1_max_l}L</b></span>
                    <span>ST1: <b>{simCtx.machine_st1_max_l}L</b></span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Berat Kain (kg)</label>
                    <input
                      type="number"
                      value={simCtx.fabric_weight_kg}
                      onChange={(e) => setSimCtx({ ...simCtx, fabric_weight_kg: Number(e.target.value) })}
                      className="w-full font-mono font-bold rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-black dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Liquor Ratio (1:x)</label>
                    <input
                      type="number"
                      step="0.5"
                      value={simCtx.liquor_ratio}
                      onChange={(e) => setSimCtx({ ...simCtx, liquor_ratio: Number(e.target.value) })}
                      className="w-full font-mono font-bold rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-black dark:text-white"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Jenis Kain / Serat</label>
                    <select
                      value={simCtx.fabric_type}
                      onChange={(e) => setSimCtx({ ...simCtx, fabric_type: e.target.value })}
                      className="w-full font-bold rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-black dark:text-white"
                    >
                      {FABRIC_TYPE_OPTIONS.map((ft) => (
                        <option key={ft} value={ft}>{ft}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Kedalaman Warna</label>
                    <select
                      value={simCtx.color_shade}
                      onChange={(e) => setSimCtx({ ...simCtx, color_shade: e.target.value })}
                      className="w-full font-bold rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-black dark:text-white"
                    >
                      {COLOR_SHADE_OPTIONS.map((sh) => (
                        <option key={sh} value={sh}>{sh}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setShowExtraSim((v) => !v)}
                  className="w-full flex items-center justify-between px-2 py-1 rounded text-[11px] font-bold text-gray-600 dark:text-gray-300 bg-gray-100/80 dark:bg-slate-800/70 hover:bg-gray-200/70 transition"
                >
                  <span>Input Batch Tambahan (Zat Warna, Redye, GSM, Artikel)</span>
                  <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showExtraSim ? 'rotate-180' : ''}`} />
                </button>

                {showExtraSim && (
                  <div className="space-y-2.5 pt-1">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Jenis Zat Warna</label>
                        <select
                          value={simCtx.dye_type}
                          onChange={(e) => setSimCtx({ ...simCtx, dye_type: e.target.value })}
                          className="w-full rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-black dark:text-white"
                        >
                          {DYE_TYPE_OPTIONS.map((dt) => (
                            <option key={dt} value={dt}>{dt}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Status Redye</label>
                        <select
                          value={simCtx.redye}
                          onChange={(e) => setSimCtx({ ...simCtx, redye: e.target.value })}
                          className="w-full rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-black dark:text-white"
                        >
                          <option value="0">Normal (0)</option>
                          <option value="1">Redye (1)</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="block text-[10px] font-bold text-gray-500 mb-0.5">GSM</label>
                        <input
                          type="number"
                          value={simCtx.fabric_gsm}
                          onChange={(e) => setSimCtx({ ...simCtx, fabric_gsm: Number(e.target.value) })}
                          className="w-full font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Panjang (m)</label>
                        <input
                          type="number"
                          value={simCtx.fabric_length}
                          onChange={(e) => setSimCtx({ ...simCtx, fabric_length: Number(e.target.value) })}
                          className="w-full font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Kap. Mesin</label>
                        <input
                          type="number"
                          value={simCtx.machine_capacity_kg}
                          onChange={(e) => setSimCtx({ ...simCtx, machine_capacity_kg: Number(e.target.value) })}
                          className="w-full font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Artikel Kain</label>
                      <input
                        type="text"
                        value={simCtx.article}
                        onChange={(e) => setSimCtx({ ...simCtx, article: e.target.value })}
                        className="w-full rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                      />
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Batch No</label>
                        <input
                          type="text"
                          value={simCtx.batch_no || ''}
                          onChange={(e) => setSimCtx({ ...simCtx, batch_no: e.target.value })}
                          className="w-full font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Program No</label>
                        <input
                          type="number"
                          value={simCtx.program_no ?? 1}
                          onChange={(e) => setSimCtx({ ...simCtx, program_no: Number(e.target.value) })}
                          className="w-full font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Warna (RGB)</label>
                        <input
                          type="color"
                          value={simCtx.color_hex || '#800080'}
                          onChange={(e) => setSimCtx({ ...simCtx, color_hex: e.target.value.toUpperCase() })}
                          className="w-full h-7 rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 cursor-pointer p-0.5"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Note1</label>
                      <input
                        type="text"
                        value={simCtx.note1 || ''}
                        onChange={(e) => setSimCtx({ ...simCtx, note1: e.target.value })}
                        placeholder="LOT-001A,LOT-001B"
                        className="w-full rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[10px] font-bold text-gray-500 mb-0.5">ImportState</label>
                        <input
                          type="number"
                          value={simCtx.import_state ?? 0}
                          onChange={(e) => setSimCtx({ ...simCtx, import_state: Number(e.target.value) })}
                          className="w-full font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-gray-500 mb-0.5">TypeOfProcedureNo</label>
                        <input
                          type="number"
                          value={simCtx.type_of_procedure_no ?? 1}
                          onChange={(e) => setSimCtx({ ...simCtx, type_of_procedure_no: Number(e.target.value) })}
                          className="w-full font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-gray-500 mb-0.5">ProcessType1</label>
                        <input
                          type="number"
                          value={simCtx.process_type_1 ?? 1}
                          onChange={(e) => setSimCtx({ ...simCtx, process_type_1: Number(e.target.value) })}
                          className="w-full font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-gray-500 mb-0.5">ProcessType2</label>
                        <input
                          type="number"
                          value={simCtx.process_type_2 ?? 1}
                          onChange={(e) => setSimCtx({ ...simCtx, process_type_2: Number(e.target.value) })}
                          className="w-full font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Param11 (Cycle)</label>
                        <input
                          type="number"
                          value={simCtx.parameter_11 ?? 2}
                          onChange={(e) => setSimCtx({ ...simCtx, parameter_11: Number(e.target.value) })}
                          className="w-full font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Param15 (Soda)</label>
                        <input
                          type="number"
                          value={simCtx.parameter_15 ?? 0}
                          onChange={(e) => setSimCtx({ ...simCtx, parameter_15: Number(e.target.value) })}
                          className="w-full font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Param16 (Salt)</label>
                        <input
                          type="number"
                          value={simCtx.parameter_16 ?? 0}
                          onChange={(e) => setSimCtx({ ...simCtx, parameter_16: Number(e.target.value) })}
                          className="w-full font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Param17 (Dye)</label>
                        <input
                          type="number"
                          value={simCtx.parameter_17 ?? 0}
                          onChange={(e) => setSimCtx({ ...simCtx, parameter_17: Number(e.target.value) })}
                          className="w-full font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Param18 (Water)</label>
                        <input
                          type="number"
                          value={simCtx.parameter_18 ?? 0}
                          onChange={(e) => setSimCtx({ ...simCtx, parameter_18: Number(e.target.value) })}
                          className="w-full font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-gray-500 mb-0.5">Param20 (Width)</label>
                        <input
                          type="number"
                          value={simCtx.parameter_20 ?? 6}
                          onChange={(e) => setSimCtx({ ...simCtx, parameter_20: Number(e.target.value) })}
                          className="w-full font-mono rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2 py-1 text-black dark:text-white"
                        />
                      </div>
                    </div>
                  </div>
                )}

                <div className="p-2 rounded bg-white dark:bg-boxdark border border-stroke dark:border-strokedark text-[10px] text-gray-500 flex justify-between">
                  <span>Total Air: <strong className="font-mono text-black dark:text-white">{(simCtx.fabric_weight_kg * simCtx.liquor_ratio).toFixed(0)} L</strong></span>
                  <span>Beban Mesin: <strong className="font-mono text-black dark:text-white">{simCtx.machine_capacity_kg > 0 ? ((simCtx.fabric_weight_kg / simCtx.machine_capacity_kg) * 100).toFixed(0) : 100}%</strong></span>
                </div>
              </div>
            </div>

            <div className="px-5 py-3 border-t border-stroke dark:border-strokedark bg-white dark:bg-boxdark flex justify-end">
              <button
                type="button"
                onClick={() => setShowSimulatorModal(false)}
                className="px-4 py-1.5 text-xs font-bold rounded-lg bg-primary text-white hover:bg-primary/90"
              >
                Tutup Simulator
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
