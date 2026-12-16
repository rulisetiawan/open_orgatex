import React from 'react';
import { getFunctionIconMeta } from '../../utils/typeconfIcons';
import { describeParams, stepTitle } from '../../utils/programParams';
import FunctionIcon from './FunctionIcon';

// Di HP tiap fungsi ditumpuk ke bawah supaya parameternya tidak terpotong
const ROW = 'block border-t border-stroke py-2 dark:border-strokedark sm:table-row sm:py-0';
const CELL = 'block px-4 py-1 align-top sm:table-cell sm:py-2.5';

/**
 * Isi langkah sebagai tabel: satu baris per fungsi, lengkap dengan nama dan nilai parameternya.
 * `steps` berisi { step, stepIdx }. `resolved` = Map "langkah:slot:index" ke hasil formula batch.
 */
const StepTable = ({ steps, resourceRows, functions, parameters, textChoices, resolved, selectedSlot, showSteps = false }) => (
  <div className="overflow-x-auto">
    <table className="block w-full border-collapse text-left text-xs sm:table">
      <thead className="hidden sm:table-header-group">
        <tr className="text-[11px] text-body dark:text-bodydark">
          <th className="w-40 px-4 py-2 font-normal">Bagian</th>
          <th className="w-56 px-4 py-2 font-normal">Fungsi</th>
          <th className="px-4 py-2 font-normal">Parameter</th>
        </tr>
      </thead>
      {steps.map(({ step, stepIdx }) => {
        const stepNo = step.step_no || stepIdx + 1;
        const fns = [...(step.functions || [])].sort((a, b) => Number(a.column || 1) - Number(b.column || 1));
        return (
          <tbody key={stepIdx} data-step-table={stepNo} className="block sm:table-row-group">
            {showSteps && (
              <tr className="block sm:table-row">
                <th colSpan={3} scope="rowgroup" className="block border-t border-stroke bg-gray-50 px-4 py-2 text-xs font-medium text-black dark:border-strokedark dark:bg-meta-4/30 dark:text-white sm:table-cell">
                  Langkah {stepNo}
                  {stepTitle(step, stepNo) && <span className="ml-2 font-normal text-body dark:text-bodydark">{stepTitle(step, stepNo)}</span>}
                </th>
              </tr>
            )}
            {fns.length === 0 && (
              <tr className={ROW}>
                <td colSpan={3} className={`${CELL} text-body dark:text-bodydark`}>Langkah ini kosong.</td>
              </tr>
            )}
            {fns.map((fn) => {
              const slot = Number(fn.column || 1);
              const def = functions?.[String(fn.function_id)];
              const meta = getFunctionIconMeta(fn.function_id, def);
              const params = describeParams(fn, def, parameters, textChoices);
              return (
                <tr key={`${slot}-${fn.function_id}`} className={`${ROW} ${slot === selectedSlot ? 'bg-primary/5 dark:bg-primary/15' : ''}`}>
                  <td className={`${CELL} text-body dark:text-bodydark`}>
                    {resourceRows.find((r) => r.id === slot)?.shortName || `Slot ${slot}`}
                  </td>
                  <td className={CELL}>
                    <div className="flex items-center gap-2" title={`Fungsi ${fn.function_id}`}>
                      <FunctionIcon meta={meta} size={20} />
                      <span className="font-medium text-black dark:text-white">{def?.name || fn.name || meta.name}</span>
                    </div>
                  </td>
                  <td className={CELL}>
                    {params.length === 0 ? (
                      <span className="text-body dark:text-bodydark">–</span>
                    ) : (
                      <dl className="flex flex-wrap gap-x-6 gap-y-2">
                        {params.map((p) => {
                          const fx = resolved?.get(`${stepNo}:${slot}:${p.index}`);
                          return (
                            <div key={p.index} className="min-w-[88px]">
                              <dt className="text-[10px] leading-tight text-body dark:text-bodydark">{p.label}</dt>
                              <dd className="mt-0.5 font-medium tabular-nums text-black dark:text-white">
                                {p.text}
                                {p.unit && <span className="ml-1 font-normal text-body dark:text-bodydark">{p.unit}</span>}
                                {fx && (
                                  <span
                                    title={[fx.formula_name, fx.matched_label, `nilai di program: ${fx.fallback_value ?? '-'}`].filter(Boolean).join(' · ')}
                                    className="ml-1.5 rounded bg-primary/10 px-1 text-[10px] font-normal text-primary"
                                  >
                                    {fx.source === 'batch_param' ? 'dari batch' : 'formula'}
                                  </span>
                                )}
                              </dd>
                            </div>
                          );
                        })}
                      </dl>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        );
      })}
    </table>
  </div>
);

export default StepTable;
