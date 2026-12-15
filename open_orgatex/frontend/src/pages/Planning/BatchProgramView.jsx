import React, { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Calculator,
  CheckCircle2,
  LayoutGrid,
  List,
  Loader2,
} from 'lucide-react';
import api, { getApiErrorMessage } from '../../services/api';
import typeconfFallback from '../../data/typeconf_da02_da03.json';
import {
  getCompactParamBadge,
  getFunctionIconMeta,
  getOrderedResourceRows,
} from '../../utils/typeconfIcons';
import { BATCH_STATUS, batchStatus } from '../../utils/batchStatus';
import BatchParameters from '../../components/Planning/BatchParameters';

const FALLBACK_FUNCTIONS = typeconfFallback.functions || {};
const FALLBACK_PARAMETERS = typeconfFallback.parameters || {};
const FALLBACK_RESOURCES = typeconfFallback.resources || {};
const FALLBACK_TEXT_CHOICES = typeconfFallback.text_choices || {};

const cleanMachineNo = (raw) => {
  const s = String(raw || '').trim().toUpperCase().replace(/^MESIN_/, '');
  if (!s || s === 'PLANNING' || s === 'UNASSIGNED') return '';
  return s;
};

const formatParamVal = (val) => {
  if (val === null || val === undefined || val === '') return '-';
  const num = Number(val);
  if (Number.isNaN(num)) return String(val);
  return Number.isInteger(num) ? String(num) : String(Number(num.toFixed(2)));
};

/**
 * Halaman Detail Program Batch (/planning/batch/:batchId/program).
 * Menampilkan program dengan tampilan 2D Matrix Grid (identik dengan ProgramMatrix)
 * atau tampilan Step, dengan seluruh parameter otomatis terisi dari data batch & formula `fx`.
 */
export default function BatchProgramView() {
  const { batchId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();

  const [batch, setBatch] = useState(location.state?.batch || null);
  const [loadingBatch, setLoadingBatch] = useState(!location.state?.batch);
  const [viewMode, setViewMode] = useState('grid'); // 'grid' | 'step'
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [programName, setProgramName] = useState('');
  const [programSource, setProgramSource] = useState('');
  const [steps, setSteps] = useState([]);
  const [resolvedItems, setResolvedItems] = useState([]);

  const [machineFunctions, setMachineFunctions] = useState(FALLBACK_FUNCTIONS);
  const [machineParameters, setMachineParameters] = useState(FALLBACK_PARAMETERS);
  const [machineResources, setMachineResources] = useState(FALLBACK_RESOURCES);
  const [machineTextChoices, setMachineTextChoices] = useState(FALLBACK_TEXT_CHOICES);

  const [selectedCell, setSelectedCell] = useState(null); // { stepIdx, slotId }

  // 1. Fetch batch if opened directly or refreshed
  useEffect(() => {
    if (location.state?.batch) {
      setBatch(location.state.batch);
      setLoadingBatch(false);
      return;
    }
    if (!batchId) {
      setLoadingBatch(false);
      setError('ID batch tidak ditemukan.');
      return;
    }
    let cancelled = false;
    setLoadingBatch(true);
    api
      .get(`/planning/batch/${encodeURIComponent(batchId)}`)
      .then((res) => {
        if (!cancelled) setBatch(res.data);
      })
      .catch((err) => {
        if (!cancelled) setError(getApiErrorMessage(err, 'Gagal memuat data batch.'));
      })
      .finally(() => {
        if (!cancelled) setLoadingBatch(false);
      });
    return () => {
      cancelled = true;
    };
  }, [batchId, location.state]);

  const programNo = Number(batch?.program_no);
  const machineNo = cleanMachineNo(batch?.machine_no);

  // 2. Fetch evaluated program steps + machine TYPECONF config
  useEffect(() => {
    if (loadingBatch || !batch) return;
    if (!Number.isFinite(programNo) || programNo <= 0) {
      setLoading(false);
      setError('Nomor program pada batch ini belum tersedia.');
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError('');

    const batchContext = {
      batch_no: batch.batch_no || '',
      program_no: programNo,
      procedure_no: batch.procedure_no || batch.recipe_name || '',
      fabric_weight_kg: Number(batch.fabric_weight_kg) || 0,
      liquor_ratio: Number(batch.liquor_ratio) || 0,
      total_water_l:
        batch.total_water_l !== '' && batch.total_water_l !== null && batch.total_water_l !== undefined
          ? Number(batch.total_water_l)
          : undefined,
      fabric_length: Number(batch.fabric_length) || 200,
      fabric_type: batch.fabric_type || '',
      color_shade: batch.color_shade || '',
      fabric_gsm: Number(batch.fabric_gsm) || 180,
      dye_type: batch.dye_type || '',
      chamber_count: Number(batch.chamber_count) || 1,
      redye: Number(batch.redye) || 0,
      article: batch.article || '',
      color_name: batch.color_name || '',
      color_code: batch.color_code || '',
      color_hex: batch.color_hex || '',
      color_rgb: batch.color_rgb,
      customer: batch.customer || '',
      note1: batch.note1 || '',
      import_state: Number(batch.import_state) || 0,
      type_of_procedure_no: Number(batch.type_of_procedure_no) || 1,
      process_type_1: Number(batch.process_type_1) || 1,
      process_type_2: Number(batch.process_type_2) || 1,
      parameters: batch.parameters || {},
    };

    const previewReq = api.post('/formulas/preview-program', {
      program_no: programNo,
      machine_no: machineNo || null,
      batch_context: batchContext,
    });

    const configReq = machineNo
      ? api.get(`/programs/machine-workspace/${encodeURIComponent(machineNo)}/config`).catch(() => null)
      : Promise.resolve(null);

    Promise.all([previewReq, configReq])
      .then(([prevRes, cfgRes]) => {
        if (cancelled) return;
        const pData = prevRes?.data || {};
        let loadedSteps = Array.isArray(pData.steps) ? pData.steps : [];
        let items = Array.isArray(pData.resolved_items) ? pData.resolved_items : [];
        const snapshotItems = Array.isArray(batch.resolved_formula_params) ? batch.resolved_formula_params : [];
        if (items.length === 0 && snapshotItems.length > 0 && loadedSteps.length > 0) {
          const snapByKey = new Map();
          snapshotItems.forEach((it) => {
            snapByKey.set(`${it.step_no}:${it.column ?? 1}:${it.param_index}`, it);
          });
          loadedSteps = loadedSteps.map((st, sIdx) => {
            const stNo = st.step_no || sIdx + 1;
            const fns = (st.functions || []).map((fn) => {
              const col = Number(fn.column || 1);
              const nextParams = Array.isArray(fn.params) ? [...fn.params] : [];
              let touched = false;
              for (let i = 0; i < Math.max(nextParams.length, 6); i += 1) {
                const snap = snapByKey.get(`${stNo}:${col}:${i}`);
                if (snap && snap.computed_value !== undefined) {
                  while (nextParams.length <= i) nextParams.push(0);
                  nextParams[i] = Number(snap.computed_value);
                  touched = true;
                }
              }
              return touched ? { ...fn, params: nextParams } : fn;
            });
            return { ...st, functions: fns };
          });
          items = snapshotItems;
        }
        setProgramName(pData.program_name || batch.recipe_name || `PROGRAM #${programNo}`);
        setProgramSource(pData.source || '');
        setSteps(loadedSteps);
        setResolvedItems(items);

        const cData = cfgRes?.data;
        const hasOwn = Object.keys(cData?.functions || {}).length > 0;
        const pick = (key, fb) =>
          hasOwn && Object.keys(cData?.[key] || {}).length > 0 ? cData[key] : fb;
        setMachineFunctions(pick('functions', FALLBACK_FUNCTIONS));
        setMachineParameters(pick('parameters', FALLBACK_PARAMETERS));
        setMachineResources(pick('resources', FALLBACK_RESOURCES));
        setMachineTextChoices(pick('text_choices', FALLBACK_TEXT_CHOICES));

        // Auto-select first step main function (or first formula-bound cell)
        if (loadedSteps.length > 0) {
          if (items.length > 0) {
            const firstIdx = loadedSteps.findIndex((s, i) => (s.step_no || i + 1) === items[0].step_no);
            setSelectedCell({
              stepIdx: firstIdx >= 0 ? firstIdx : 0,
              slotId: Number(items[0].column || 1),
            });
          } else {
            const firstFn = (loadedSteps[0].functions || [])[0];
            setSelectedCell({
              stepIdx: 0,
              slotId: Number(firstFn?.column || 1),
            });
          }
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(getApiErrorMessage(err, 'Gagal memuat detail program.'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [loadingBatch, batch, programNo, machineNo]);

  const resourceRows = useMemo(() => getOrderedResourceRows(machineResources), [machineResources]);

  // Map (step_no, column, param_index) -> resolved formula info
  const resolvedMap = useMemo(() => {
    const m = new Map();
    (resolvedItems || []).forEach((it) => {
      m.set(`${it.step_no}:${it.column ?? 1}:${it.param_index}`, it);
    });
    return m;
  }, [resolvedItems]);

  // Set of (step_no, column) that have at least one formula-computed param
  const cellHasFormula = useMemo(() => {
    const s = new Set();
    (resolvedItems || []).forEach((it) => {
      s.add(`${it.step_no}:${it.column ?? 1}`);
    });
    return s;
  }, [resolvedItems]);

  const getFuncMeta = (fn) => {
    const fDef = machineFunctions?.[String(fn.function_id)] || FALLBACK_FUNCTIONS[String(fn.function_id)];
    const name = fDef?.name || fn.name || `Fungsi #${fn.function_id}`;
    const paramDefs = Array.isArray(fDef?.parameters) ? fDef.parameters : [];
    const values = Array.isArray(fn.params) ? fn.params : [];
    const maxLen = Math.max(paramDefs.length, values.length);
    const params = [];
    for (let i = 0; i < maxLen; i += 1) {
      const pDef = paramDefs[i] || {};
      const pInfo =
        (pDef.id != null && (machineParameters?.[String(pDef.id)] || FALLBACK_PARAMETERS[String(pDef.id)])) || {};
      const rawVal = values[i] !== undefined ? values[i] : pDef.default ?? 0;
      const choiceGroup = pDef.text_choice_group || pInfo.text_choice_group;
      const choices = choiceGroup ? machineTextChoices?.[String(choiceGroup)] : null;
      const choiceLabel = Array.isArray(choices)
        ? choices.find((c) => Number(c.value) === Number(rawVal))?.label
        : null;
      params.push({
        index: i,
        label: pDef.name || pInfo.name || `Param ${i + 1}`,
        unit: pDef.unit || pInfo.unit || '',
        value: rawVal,
        choiceLabel,
      });
    }
    return { name, fDef, params };
  };

  const selectedStep = selectedCell ? steps[selectedCell.stepIdx] || null : null;
  const selectedFn = useMemo(() => {
    if (!selectedStep || !selectedCell) return null;
    return (selectedStep.functions || []).find((f) => Number(f.column || 1) === Number(selectedCell.slotId)) || null;
  }, [selectedStep, selectedCell]);
  const selectedFnMeta = useMemo(() => (selectedFn ? getFuncMeta(selectedFn) : null), [selectedFn, machineFunctions, machineParameters, machineTextChoices]);

  const prgLabel = Number.isFinite(programNo) ? `M_${String(programNo).padStart(4, '0')}` : '-';
  const goBack = () => {
    const from = location.state?.from;
    if (from) navigate(from);
    else navigate(-1);
  };

  return (
    <div className="flex flex-col gap-3">
      {/* Top Header Bar */}
      <div className="rounded-xl border border-stroke bg-white px-4 py-3 shadow-xs dark:border-strokedark dark:bg-boxdark">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={goBack}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-stroke bg-white px-2.5 text-xs font-semibold text-black hover:bg-gray-100 dark:border-strokedark dark:bg-boxdark dark:text-white dark:hover:bg-meta-4"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Kembali</span>
            </button>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded bg-primary/10 px-2 py-0.5 font-mono text-xs font-bold text-primary">
                  {prgLabel}
                </span>
                <h1 className="truncate text-sm font-bold text-black dark:text-white">
                  {programName || 'Detail Program Batch'}
                </h1>
                {machineNo && (
                  <span className="rounded bg-gray-100 px-2 py-0.5 text-[11px] font-semibold text-gray-700 dark:bg-meta-4 dark:text-gray-200">
                    Mesin {machineNo}
                  </span>
                )}
                {batch && (() => {
                  const stKey = batchStatus(batch);
                  const stMeta = BATCH_STATUS[stKey] || BATCH_STATUS.PLANNING;
                  const notSent = ['PLANNING', 'QUEUED', 'WAITING_LA'].includes(String(batch.status || '').toUpperCase());
                  return (
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${stMeta.badge}`}>
                      {notSent ? `Belum dikirim ke HMI (${stMeta.label})` : stMeta.label}
                    </span>
                  );
                })()}
                {programSource === 'FTP_HMI' && (
                  <span className="rounded bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200">
                    Program dari HMI
                  </span>
                )}
              </div>
              {batch && (
                <>
                  <p className="mt-0.5 truncate text-[11px] text-body dark:text-bodydark">
                    Batch <strong className="text-black dark:text-white">{batch.batch_no || '-'}</strong>
                    {batch.fabric_weight_kg != null && ` · ${batch.fabric_weight_kg} kg`}
                    {batch.liquor_ratio != null && ` · LR 1:${batch.liquor_ratio}`}
                    {batch.total_water_l != null && ` (${batch.total_water_l} L)`}
                    {batch.article && ` · ${batch.article}`}
                    {batch.color_name && ` · ${batch.color_name}`}
                  </p>
                  <BatchParameters batch={batch} />
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border border-stroke bg-gray-50 p-0.5 dark:border-strokedark dark:bg-meta-4">
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-semibold transition-colors ${
                  viewMode === 'grid'
                    ? 'bg-white text-primary shadow-sm dark:bg-boxdark dark:text-white'
                    : 'text-body hover:text-black dark:text-bodydark dark:hover:text-white'
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                Grid
              </button>
              <button
                type="button"
                onClick={() => setViewMode('step')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-semibold transition-colors ${
                  viewMode === 'step'
                    ? 'bg-white text-primary shadow-sm dark:bg-boxdark dark:text-white'
                    : 'text-body hover:text-black dark:text-bodydark dark:hover:text-white'
                }`}
              >
                <List className="h-3.5 w-3.5" />
                Step
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Main Content */}
      {loadingBatch || loading ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-stroke bg-white py-20 text-xs text-body dark:border-strokedark dark:bg-boxdark dark:text-bodydark">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
          <span>Memuat program dan menghitung parameter formula batch...</span>
        </div>
      ) : error ? (
        <div className="flex items-center gap-2 rounded-xl border border-danger/30 bg-danger/10 p-4 text-xs text-danger">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : steps.length === 0 ? (
        <div className="rounded-xl border border-stroke bg-white py-16 text-center text-xs text-body dark:border-strokedark dark:bg-boxdark dark:text-bodydark">
          Program ini belum memiliki langkah (step).
        </div>
      ) : viewMode === 'grid' ? (
        <>
          {/* 2D MATRIX GRID (Identical structure to ProgramMatrix.jsx) */}
          <div className="flex flex-col overflow-hidden rounded-xl border border-stroke bg-white shadow-xs dark:border-strokedark dark:bg-boxdark">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stroke bg-gray-50/70 px-4 py-2.5 text-xs dark:border-strokedark dark:bg-meta-4/30">
              <div className="flex flex-wrap items-center gap-2 text-gray-600 dark:text-gray-300">
                <span className="font-extrabold text-black dark:text-white">{steps.length} Langkah</span>
                <span>·</span>
                {resolvedItems.length > 0 ? (
                  <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <strong>{resolvedItems.length}</strong> parameter otomatis terisi formula{' '}
                    <span className="rounded bg-emerald-100 px-1 font-mono text-[10px] font-bold dark:bg-emerald-900/50">
                      fx
                    </span>
                  </span>
                ) : (
                  <span>Klik sel fungsi untuk melihat detail parameter.</span>
                )}
              </div>
              <span className="text-[11px] text-body dark:text-bodydark">
                Klik sel pada grid untuk melihat parameter di bawah
              </span>
            </div>

            <div className="overflow-x-auto bg-slate-50/70 px-0 py-2 dark:bg-[#161618]">
              <table className="min-w-full border-collapse">
                <tbody>
                  {resourceRows.map((row) => (
                    <tr
                      key={row.id}
                      className={
                        row.isMain
                          ? 'bg-emerald-50/40 dark:bg-emerald-950/15'
                          : 'bg-white/80 dark:bg-boxdark/60'
                      }
                    >
                      {/* Sticky Left Resource Header */}
                      <th
                        scope="row"
                        className={`sticky left-0 z-30 w-44 min-w-[176px] select-none border border-stroke px-2.5 py-2 text-left align-middle shadow-[4px_0_8px_-2px_rgba(0,0,0,0.08)] dark:border-strokedark ${
                          row.isMain
                            ? 'border-t-2 border-t-emerald-500 bg-emerald-100 dark:bg-emerald-950'
                            : 'bg-slate-100 dark:bg-slate-900'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <div
                            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border shadow-xs ${row.bgColor} ${row.borderColor}`}
                          >
                            {row.icon && <row.icon size={18} weight="duotone" className={row.color} />}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1">
                              <span
                                className={`truncate text-[11px] font-extrabold ${
                                  row.isMain
                                    ? 'text-emerald-900 dark:text-emerald-200'
                                    : 'text-gray-800 dark:text-gray-200'
                                }`}
                              >
                                {row.shortName}
                              </span>
                              <span className="shrink-0 rounded bg-black/5 px-1 py-0.5 font-mono text-[9px] font-bold text-gray-600 dark:bg-white/10 dark:text-gray-300">
                                S{row.id}
                              </span>
                            </div>
                            <div
                              className={`mt-0.5 text-[9px] font-bold tracking-wider ${
                                row.isMain
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-gray-500 dark:text-gray-400'
                              }`}
                            >
                              {row.roleLabel}
                            </div>
                          </div>
                        </div>
                      </th>

                      {/* Step Cells */}
                      {steps.map((step, stepIdx) => {
                        const stepNo = step.step_no || stepIdx + 1;
                        const fn = (step.functions || []).find((f) => Number(f.column || 1) === row.id);
                        const isSelected =
                          selectedCell?.stepIdx === stepIdx && Number(selectedCell?.slotId) === row.id;

                        const fDef = fn ? machineFunctions?.[String(fn.function_id)] || FALLBACK_FUNCTIONS[String(fn.function_id)] : null;
                        const meta = fn ? getFunctionIconMeta(fn.function_id, fDef) : null;
                        const Icon = meta?.icon;
                        const paramBadge = fn
                          ? getCompactParamBadge(fn, fDef, machineParameters, machineTextChoices)
                          : '';
                        const hasFx = fn ? cellHasFormula.has(`${stepNo}:${row.id}`) : false;

                        return (
                          <td
                            key={`${row.id}-${stepIdx}`}
                            onClick={() => setSelectedCell({ stepIdx, slotId: row.id })}
                            className={`h-[72px] w-[104px] min-w-[104px] cursor-pointer border border-stroke p-1 text-center align-middle transition dark:border-strokedark ${
                              row.isMain ? 'border-t-2 border-t-emerald-500/70' : ''
                            } ${
                              isSelected
                                ? 'bg-primary/5 ring-2 ring-inset ring-primary dark:bg-primary/15'
                                : 'hover:bg-gray-100/70 dark:hover:bg-meta-4/30'
                            }`}
                          >
                            {fn ? (
                              <div
                                title={`${meta.name} (ID ${fn.function_id})${hasFx ? ' · Terisi Formula fx' : ''}`}
                                className={`flex h-full w-full select-none flex-col items-center justify-between rounded-lg border px-1.5 py-1 shadow-xs ${meta.bgColor} ${meta.borderColor}`}
                              >
                                <div className="flex w-full items-center justify-between gap-0.5">
                                  <span className="font-mono text-[8px] font-bold text-gray-500 dark:text-gray-400">
                                    {fn.function_id}
                                  </span>
                                  <div className="flex items-center gap-0.5">
                                    {hasFx && (
                                      <span className="rounded bg-emerald-600 px-1 font-mono text-[7px] font-extrabold text-white">
                                        fx
                                      </span>
                                    )}
                                    {meta.badge ? (
                                      <span
                                        className={`rounded bg-white/80 px-1 text-[7px] font-extrabold dark:bg-black/35 ${meta.color}`}
                                      >
                                        {meta.badge}
                                      </span>
                                    ) : null}
                                  </div>
                                </div>
                                <div className="flex items-center justify-center">
                                  <Icon size={20} weight="duotone" className={meta.color} />
                                </div>
                                <div className="w-full">
                                  <div className="truncate text-[10px] font-extrabold leading-tight text-gray-800 dark:text-gray-100">
                                    {meta.short}
                                  </div>
                                  {paramBadge && (
                                    <div className={`truncate text-[9px] font-bold leading-tight ${meta.color}`}>
                                      {paramBadge}
                                    </div>
                                  )}
                                </div>
                              </div>
                            ) : (
                              <div className="flex h-full w-full items-center justify-center">
                                <span className="h-1.5 w-1.5 rounded-full bg-gray-200 dark:bg-strokedark" />
                              </div>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}

                  {/* Step Number Footer Row */}
                  <tr>
                    <th className="sticky left-0 z-30 border border-stroke bg-slate-200 px-2.5 py-1.5 text-left text-[10px] font-extrabold text-gray-700 shadow-[4px_0_8px_-2px_rgba(0,0,0,0.08)] dark:border-strokedark dark:bg-slate-800 dark:text-gray-200">
                      <div>LANGKAH / STEP</div>
                      <div className="text-[8px] font-medium text-gray-500 dark:text-gray-400">
                        Klik sel untuk detail parameter
                      </div>
                    </th>
                    {steps.map((step, stepIdx) => {
                      const isPrimaryCol = selectedCell?.stepIdx === stepIdx;
                      return (
                        <th
                          key={`step-footer-${stepIdx}`}
                          onClick={() => {
                            const mainFn = (step.functions || []).find((f) => Number(f.column || 1) === 1);
                            const fallbackFn = (step.functions || [])[0];
                            setSelectedCell({
                              stepIdx,
                              slotId: Number(mainFn?.column || fallbackFn?.column || 1),
                            });
                          }}
                          className={`cursor-pointer select-none border border-stroke px-1.5 py-1.5 text-center transition dark:border-strokedark ${
                            isPrimaryCol
                              ? 'bg-primary text-white'
                              : 'bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-slate-900 dark:text-gray-300 dark:hover:bg-meta-4'
                          }`}
                        >
                          <div className="text-[11px] font-extrabold leading-none">
                            {step.step_no || stepIdx + 1}
                          </div>
                          <div
                            className={`mx-auto mt-0.5 max-w-[96px] truncate text-[9px] ${
                              isPrimaryCol ? 'text-white/90' : 'text-gray-500 dark:text-gray-400'
                            }`}
                            title={step.label}
                          >
                            {step.label || '-'}
                          </div>
                        </th>
                      );
                    })}
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* Selected Cell Parameter Detail Panel */}
          <div className="rounded-xl border border-stroke bg-white p-4 shadow-xs dark:border-strokedark dark:bg-boxdark">
            {selectedStep && selectedFn && selectedFnMeta ? (
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stroke pb-2.5 dark:border-strokedark">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-primary/10 px-2 py-0.5 font-mono text-xs font-bold text-primary">
                      Step {selectedStep.step_no || selectedCell.stepIdx + 1}
                    </span>
                    <span className="text-xs font-semibold text-black dark:text-white">
                      {selectedStep.label || `Langkah ${selectedCell.stepIdx + 1}`}
                    </span>
                    <span className="text-xs text-body dark:text-bodydark">·</span>
                    <span className="rounded bg-gray-100 px-2 py-0.5 text-[11px] font-bold text-gray-800 dark:bg-meta-4 dark:text-gray-200">
                      Slot {selectedCell.slotId}
                    </span>
                    <span className="text-xs font-bold text-black dark:text-white">
                      {selectedFnMeta.name} (F{selectedFn.function_id})
                    </span>
                  </div>
                </div>

                {selectedFnMeta.params.length > 0 ? (
                  <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {selectedFnMeta.params.map((p) => {
                      const stepNo = selectedStep.step_no || selectedCell.stepIdx + 1;
                      const resInfo = resolvedMap.get(`${stepNo}:${selectedCell.slotId}:${p.index}`);
                      return (
                        <div
                          key={p.index}
                          className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-xs ${
                            resInfo
                              ? 'border-emerald-200 bg-emerald-50/70 dark:border-emerald-800/60 dark:bg-emerald-950/30'
                              : 'border-stroke bg-gray-50/70 dark:border-strokedark dark:bg-meta-4/30'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium text-black dark:text-white">{p.label}</div>
                            {resInfo ? (
                              <div className="mt-0.5 flex items-center gap-1 text-[10px] text-emerald-700 dark:text-emerald-300">
                                <Calculator className="h-3 w-3 shrink-0" />
                                <span className="truncate">
                                  {resInfo.formula_code || resInfo.formula_name}
                                  {resInfo.matched_label ? ` · ${resInfo.matched_label}` : ''}
                                </span>
                              </div>
                            ) : (
                              <div className="mt-0.5 text-[10px] text-body dark:text-bodydark">
                                Nilai default program
                              </div>
                            )}
                          </div>
                          <div className="shrink-0 text-right font-mono font-bold text-black dark:text-white">
                            {p.choiceLabel ? `${p.choiceLabel} (${formatParamVal(p.value)})` : formatParamVal(p.value)}
                            {p.unit ? (
                              <span className="ml-1 font-sans text-[10px] font-normal text-body dark:text-bodydark">
                                {p.unit}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="mt-3 text-xs text-body dark:text-bodydark">Fungsi ini tidak memiliki parameter.</p>
                )}
              </div>
            ) : (
              <p className="text-xs text-body dark:text-bodydark">
                Sel kosong — klik sel fungsi pada matriks di atas untuk melihat detail parameter.
              </p>
            )}
          </div>
        </>
      ) : (
        /* STEP VIEW */
        <div className="space-y-3">
          {steps.map((st, sIdx) => {
            const stepNo = st.step_no || sIdx + 1;
            const fns = [...(st.functions || [])].sort(
              (a, b) => Number(a.column || 1) - Number(b.column || 1)
            );
            return (
              <div
                key={stepNo}
                className="rounded-xl border border-stroke bg-white p-4 shadow-xs dark:border-strokedark dark:bg-boxdark"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stroke pb-2 dark:border-strokedark">
                  <div className="flex items-center gap-2">
                    <span className="inline-flex h-6 min-w-[24px] items-center justify-center rounded-md bg-primary/10 px-1.5 font-mono text-xs font-bold text-primary">
                      {stepNo}
                    </span>
                    <span className="text-xs font-semibold text-black dark:text-white">
                      {st.label || `Langkah ${stepNo}`}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    {st.summary_temp != null && st.summary_temp > 0 && (
                      <span className="rounded bg-orange-50 px-2 py-0.5 font-medium text-orange-700 dark:bg-orange-950/40 dark:text-orange-300">
                        {formatParamVal(st.summary_temp)} °C
                      </span>
                    )}
                    {st.summary_time_min > 0 && (
                      <span className="rounded bg-blue-50 px-2 py-0.5 font-medium text-blue-700 dark:bg-blue-950/40 dark:text-blue-300">
                        {formatParamVal(st.summary_time_min)} min
                      </span>
                    )}
                    {st.summary_water_l > 0 && (
                      <span className="rounded bg-cyan-50 px-2 py-0.5 font-medium text-cyan-700 dark:bg-cyan-950/40 dark:text-cyan-300">
                        {formatParamVal(st.summary_water_l)} L
                      </span>
                    )}
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
                  {fns.map((fn) => {
                    const col = Number(fn.column || 1);
                    const meta = getFuncMeta(fn);
                    return (
                      <div
                        key={`${stepNo}-${col}-${fn.function_id}`}
                        className="rounded-lg border border-stroke bg-gray-50/70 p-3 dark:border-strokedark dark:bg-meta-4/30"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                col === 1
                                  ? 'bg-primary text-white'
                                  : 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200'
                              }`}
                            >
                              {col === 1 ? 'Utama (S1)' : `Paralel (S${col})`}
                            </span>
                            <span className="text-xs font-semibold text-black dark:text-white">
                              {meta.name}
                            </span>
                          </div>
                          <span className="font-mono text-[10px] text-body dark:text-bodydark">
                            F{fn.function_id}
                          </span>
                        </div>

                        {meta.params.length > 0 ? (
                          <table className="mt-2 w-full text-[11px]">
                            <tbody className="divide-y divide-stroke/60 dark:divide-strokedark/60">
                              {meta.params.map((p) => {
                                const resInfo = resolvedMap.get(`${stepNo}:${col}:${p.index}`);
                                return (
                                  <tr key={p.index}>
                                    <td className="py-1 pr-2 text-body dark:text-bodydark">{p.label}</td>
                                    <td className="py-1 text-right font-mono font-semibold text-black dark:text-white">
                                      {p.choiceLabel
                                        ? `${p.choiceLabel} (${formatParamVal(p.value)})`
                                        : formatParamVal(p.value)}
                                      {p.unit ? (
                                        <span className="ml-1 font-sans text-[10px] font-normal text-body dark:text-bodydark">
                                          {p.unit}
                                        </span>
                                      ) : null}
                                    </td>
                                    <td className="py-1 pl-2 text-right">
                                      {resInfo ? (
                                        <span
                                          title={`${resInfo.formula_name}: ${resInfo.matched_label || 'Evaluated'} (Default: ${resInfo.fallback_value})`}
                                          className="inline-flex items-center gap-1 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200"
                                        >
                                          <Calculator className="h-2.5 w-2.5" />
                                          {resInfo.formula_code || 'fx'}
                                        </span>
                                      ) : (
                                        <span className="text-[10px] text-gray-400">Default</span>
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        ) : (
                          <p className="mt-1.5 text-[10px] text-body dark:text-bodydark">Tidak ada parameter.</p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
