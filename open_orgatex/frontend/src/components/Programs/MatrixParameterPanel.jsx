import React, { useEffect } from 'react';
import { Calculator, Trash2, X, AlertCircle, Check } from 'lucide-react';
import { getFunctionIconMeta } from '../../utils/typeconfIcons';

function getChoicesForParam(paramDef, textChoices) {
  if (!paramDef || !paramDef.scale || paramDef.scale.mode !== 16) return [];
  const textGroup = paramDef.scale2?.text_group ?? paramDef.scale?.text_table_id;
  const choices = textChoices?.[String(textGroup)] || [];
  return [...choices].sort((a, b) => a.value - b.value);
}

function formulaMatchesFunctionIds(f, fnIds) {
  const idSet = new Set((fnIds || []).map((id) => Number(id)).filter((id) => !Number.isNaN(id)));
  const topTarget = f.target_function_id ? Number(f.target_function_id) : null;
  if (f.output_mode === 'MULTI' && Array.isArray(f.outputs) && f.outputs.length > 0) {
    const outTargets = f.outputs
      .map((o) => (o?.target_function_id ? Number(o.target_function_id) : topTarget))
      .filter((id) => id !== null && !Number.isNaN(id));
    if (outTargets.length === 0) return true;
    return outTargets.some((id) => idSet.has(id));
  }
  if (!topTarget) return true;
  return idSet.has(topTarget);
}

export default function MatrixParameterPanel({
  isOpen,
  step,
  stepIdx,
  slotId,
  slotName,
  fn,
  machineFunctions,
  machineParameters,
  machineTextChoices,
  availableFormulas,
  activeMachineGroupName,
  onChangeLabel,
  onChangeFunction,
  onChangeParam,
  onBindFormula,
  onRemoveFunction,
  onClose,
  onInfoToast
}) {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !step || !fn) return null;

  const fId = Number(fn.function_id);
  const fDef = machineFunctions?.[String(fId)] || null;
  const meta = getFunctionIconMeta(fId, fDef);
  const Icon = meta.icon;
  const isBoundary = fId === 1 || fId === 2;

  const slotOptions = Object.values(machineFunctions || {})
    .filter((f) => Array.isArray(f.lines) && f.lines.includes(Number(slotId)))
    .sort((a, b) => (a.name || '').localeCompare(b.name || ''));

  const matchingFormulas = (availableFormulas || []).filter((f) =>
    formulaMatchesFunctionIds(f, [fId])
  );

  const paramsMeta = fDef?.parameters || [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Parameter ${meta.name}`}
    >
      <div
        className="w-full max-w-2xl max-h-[88vh] rounded-2xl border border-stroke bg-white dark:border-strokedark dark:bg-boxdark shadow-2xl flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-stroke dark:border-strokedark flex items-start justify-between gap-3 bg-gray-50/80 dark:bg-meta-4/30">
          <div className="flex items-center gap-3 min-w-0">
            <div className={`w-11 h-11 rounded-xl border flex items-center justify-center shrink-0 shadow-xs ${meta.bgColor} ${meta.borderColor}`}>
              <Icon size={24} weight="duotone" className={meta.color} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-primary/10 text-primary">
                  Langkah #{step.step_no || stepIdx + 1}
                </span>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-gray-200 dark:bg-meta-4 text-gray-700 dark:text-gray-300">
                  Slot {slotId}: {slotName}
                </span>
                {meta.badge && (
                  <span className={`text-[10px] font-extrabold px-1.5 py-0.5 rounded border ${meta.bgColor} ${meta.borderColor} ${meta.color}`}>
                    {meta.badge}
                  </span>
                )}
                <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-black/5 dark:bg-white/10 text-gray-600 dark:text-gray-300">
                  ID {fId}
                </span>
              </div>
              <h3 className="text-base font-extrabold text-black dark:text-white truncate mt-1" title={meta.name}>
                {meta.name}
              </h3>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            title="Tutup popup (Esc)"
            className="p-1.5 rounded-lg hover:bg-gray-200 dark:hover:bg-meta-4 text-gray-500 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {!fDef && (
            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-700 text-rose-700 dark:text-rose-300 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Fungsi ID <strong>{fId}</strong> tidak ditemukan di <code>typeconf_functions.json</code> mesin ini.
              </span>
            </div>
          )}

          {/* Comment & Function Switcher */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400 mb-1">
                Komentar Langkah (Maks 61 Karakter)
              </label>
              <input
                type="text"
                maxLength={61}
                value={step.label || ''}
                onChange={(e) => onChangeLabel(stepIdx, e.target.value)}
                placeholder="Contoh: Isi Air & Pompa"
                className="w-full rounded-lg border border-stroke dark:border-strokedark bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-black dark:text-white focus:border-primary outline-none"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400 mb-1">
                Fungsi pada Slot {slotId} ({slotName})
              </label>
              <select
                value={fId}
                onChange={(e) => onChangeFunction(stepIdx, slotId, Number(e.target.value))}
                className="w-full rounded-lg border border-stroke dark:border-strokedark bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-black dark:text-white focus:border-primary outline-none"
              >
                {!slotOptions.some((o) => Number(o.id) === fId) && (
                  <option value={fId}>
                    {meta.name} · ID {fId}
                  </option>
                )}
                {slotOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.name} · ID {opt.id}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Parameters Grid P1..P6 */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">
                Parameter Fungsi ({paramsMeta.length})
              </span>
            </div>

            {paramsMeta.length === 0 ? (
              <div className="p-5 rounded-xl border border-dashed border-stroke dark:border-strokedark text-center text-xs text-gray-400">
                Fungsi ini tidak memiliki parameter input.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                {paramsMeta.slice(0, 6).map((pMeta, pIdx) => {
                  const paramDef = machineParameters?.[String(pMeta.definition_id)];
                  const pName = paramDef?.name || `Parameter ${pIdx + 1}`;
                  const pUnit = paramDef?.unit || '';
                  const curVal = fn.params?.[pIdx] ?? 0;
                  const choices = getChoicesForParam(paramDef, machineTextChoices);

                  const rawBinding = fn.param_formulas?.[String(pIdx)];
                  const boundFormulaId = typeof rawBinding === 'object' ? rawBinding?.formula_id : rawBinding;
                  const boundOutputKey = typeof rawBinding === 'object' ? rawBinding?.output_key : null;
                  const boundFormula = boundFormulaId
                    ? (availableFormulas || []).find((f) => Number(f.id) === Number(boundFormulaId))
                    : null;

                  const minVal = paramDef?.scale?.min ?? paramDef?.min ?? 0;
                  const maxVal = paramDef?.scale?.max ?? paramDef?.max ?? 99999;

                  return (
                    <div
                      key={pIdx}
                      className={`p-3 rounded-xl border transition ${
                        boundFormulaId
                          ? 'bg-indigo-50/70 dark:bg-indigo-950/30 border-indigo-400 dark:border-indigo-700'
                          : 'bg-gray-50/50 dark:bg-meta-4/20 border-stroke dark:border-strokedark'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1 mb-2">
                        <label className="text-[11px] font-bold text-gray-700 dark:text-gray-200 truncate" title={pName}>
                          P{pIdx + 1}: {pName}
                        </label>
                        {!isBoundary && (
                          <button
                            type="button"
                            onClick={() => {
                              if (boundFormulaId) {
                                onBindFormula(stepIdx, slotId, pIdx, null);
                              } else if (matchingFormulas.length > 0) {
                                onBindFormula(stepIdx, slotId, pIdx, matchingFormulas[0].id);
                              } else if (onInfoToast) {
                                onInfoToast(`Belum ada formula untuk Fungsi ID ${fId} di grup "${activeMachineGroupName || 'mesin'}".`);
                              }
                            }}
                            title={boundFormulaId ? 'Kembalikan ke input manual' : 'Ikat ke Formula (fx)'}
                            className={`shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-black transition ${
                              boundFormulaId
                                ? 'bg-indigo-600 text-white hover:bg-rose-600'
                                : 'bg-gray-200 dark:bg-meta-4 text-gray-600 dark:text-gray-300 hover:bg-indigo-100 hover:text-indigo-700'
                            }`}
                          >
                            <Calculator className="w-2.5 h-2.5" />
                            <span>{boundFormulaId ? 'fx ×' : 'fx'}</span>
                          </button>
                        )}
                      </div>

                      {boundFormulaId ? (
                        <div className="space-y-1.5">
                          <select
                            value={boundFormulaId}
                            onChange={(e) => onBindFormula(stepIdx, slotId, pIdx, Number(e.target.value))}
                            className="w-full text-[11px] font-bold rounded border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 py-1.5 px-2 text-indigo-800 dark:text-indigo-200 outline-none"
                          >
                            {(!boundFormula || !matchingFormulas.some((f) => Number(f.id) === Number(boundFormulaId))) && (
                              <option value={boundFormulaId}>
                                {boundFormula ? `${boundFormula.code} · ${boundFormula.name}` : `Formula #${boundFormulaId}`}
                              </option>
                            )}
                            {matchingFormulas.map((f) => (
                              <option key={f.id} value={f.id}>
                                {f.code} · {f.name}
                              </option>
                            ))}
                          </select>
                          {boundFormula?.output_mode === 'MULTI' && boundFormula.outputs?.length > 0 && (
                            <select
                              value={boundOutputKey || boundFormula.outputs[0].key}
                              onChange={(e) => onBindFormula(stepIdx, slotId, pIdx, boundFormulaId, e.target.value)}
                              className="w-full text-[10px] font-semibold rounded border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-900 py-1 px-2 text-black dark:text-white outline-none"
                            >
                              {boundFormula.outputs.map((o) => (
                                <option key={o.key} value={o.key}>
                                  Output: {o.label} {o.unit ? `(${o.unit})` : ''}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      ) : choices.length > 0 ? (
                        <div>
                          <select
                            value={curVal}
                            onChange={(e) => onChangeParam(stepIdx, slotId, pIdx, Number(e.target.value))}
                            className="w-full rounded-lg border border-stroke dark:border-strokedark bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-black dark:text-white outline-none focus:border-primary"
                          >
                            {!choices.some((c) => Number(c.value) === Number(curVal)) && (
                              <option value={curVal}>Nilai {curVal}</option>
                            )}
                            {choices.map((c) => (
                              <option key={c.value} value={c.value}>
                                {c.label || c.text || `Opsi ${c.value}`} ({c.value})
                              </option>
                            ))}
                          </select>
                          <p className="text-[10px] text-gray-400 mt-1">Pilihan diskrit dari CNF mesin</p>
                        </div>
                      ) : (
                        <div>
                          <div className="flex items-center gap-1.5">
                            <input
                              type="number"
                              step="any"
                              min={minVal}
                              max={maxVal > minVal ? maxVal : undefined}
                              value={curVal}
                              onChange={(e) => onChangeParam(stepIdx, slotId, pIdx, Number(e.target.value))}
                              className="w-full rounded-lg border border-stroke dark:border-strokedark bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-bold text-black dark:text-white outline-none focus:border-primary"
                            />
                            {pUnit && (
                              <span className="text-[11px] font-bold text-gray-500 dark:text-gray-400 shrink-0">
                                {pUnit}
                              </span>
                            )}
                          </div>
                          <p className="text-[10px] text-gray-400 mt-1">
                            Min: {minVal} · Maks: {maxVal}
                          </p>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Modal Footer */}
        <div className="px-5 py-3.5 border-t border-stroke dark:border-strokedark bg-gray-50/80 dark:bg-meta-4/30 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              onRemoveFunction(stepIdx, slotId);
              onClose();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 px-3 py-2 text-xs font-bold text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/50 transition"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{slotId === 1 ? 'Kosongkan ke No Operation' : `Hapus dari Slot ${slotId}`}</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-bold text-white hover:bg-primary/90 transition shadow-xs"
          >
            <Check className="w-4 h-4" />
            <span>Selesai</span>
          </button>
        </div>
      </div>
    </div>
  );
}
