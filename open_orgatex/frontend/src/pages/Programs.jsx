import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import {
  Plus, Trash2, ArrowUp, ArrowDown, Copy, FileCode, Gauge, Sliders, ChevronRight, Boxes, X, Calculator, Import,
  Clock, Droplet, Flame,
} from 'lucide-react';
import typeconfData from '../data/typeconf_functions.json';
import { useToast } from '../context/ToastContext';
import ProgramHeader, { TOOL_BUTTON } from '../components/Programs/ProgramHeader';
import ImportProgramModal from '../components/Programs/ImportProgramModal';
import { usePrograms } from '../hooks/usePrograms';
import { useProgramSaving } from '../hooks/useProgramSaving';
import { useProgramSource } from '../hooks/useProgramSource';
import { useProgramTransfer } from '../hooks/useProgramTransfer';
import { appendSteps, errorText, programKey, reindexSteps } from '../utils/programs';

// Helper function definitions from TYPECONF
const ALL_FUNCTIONS = typeconfData.functions || {};
const ALL_PARAMETERS = typeconfData.parameters || {};
const ALL_RESOURCES = typeconfData.resources || {};

// Function options generator for a specific slot/line, strictly from machine TYPECONF.CNF
export const getFunctionOptionsForLine = (line, funcsMap = ALL_FUNCTIONS, currentId = null) => {
  const funcs = funcsMap || ALL_FUNCTIONS;
  const options = Object.values(funcs)
    .filter(f => {
      const lines = Array.isArray(f.lines)
        ? f.lines
        : (ALL_FUNCTIONS[String(f.id)]?.lines || []);
      return lines.includes(Number(line));
    })
    .sort((a, b) => (a.name || '').localeCompare(b.name || ''));

  const result = [];
  if (currentId && !options.some(f => f.id === Number(currentId))) {
    const inMachine = funcs[String(currentId)];
    const fallback = inMachine || ALL_FUNCTIONS[String(currentId)];
    const fallbackName = fallback?.name || fallback?.name_local || 'Fungsi tidak dikenal';
    result.push({
      id: Number(currentId),
      label: inMachine
        ? `${fallbackName} · ID ${currentId}`
        : `⚠ TIDAK ADA DI TYPECONF MESIN · ID ${currentId} (${fallbackName})`,
      name: fallbackName,
      invalid: !inMachine
    });
  }
  for (const f of options) {
    result.push({
      id: f.id,
      label: `${f.name} · ID ${f.id}`,
      name: f.name
    });
  }
  return result;
};

// Generate parallel options (Slot 2..8) strictly from machine TYPECONF.CNF & resources
export const getParallelOptionsList = (funcsMap = ALL_FUNCTIONS, resourcesMap = ALL_RESOURCES) => {
  const funcs = funcsMap || ALL_FUNCTIONS;
  const resources = (resourcesMap && Object.keys(resourcesMap).length > 0) ? resourcesMap : ALL_RESOURCES;
  const result = [];

  for (let col = 2; col <= 8; col++) {
    const res = resources[String(col)];
    const resName = res?.name || `Slot ${col}`;
    const colFuncs = Object.values(funcs)
      .filter(f => {
        const lines = Array.isArray(f.lines)
          ? f.lines
          : (ALL_FUNCTIONS[String(f.id)]?.lines || []);
        return lines.includes(col);
      })
      .sort((a, b) => (a.name || '').localeCompare(b.name || ''));

    for (const f of colFuncs) {
      result.push({
        id: f.id,
        col: col,
        name: `${f.name} · ID ${f.id}`,
        label: `Slot ${col} (${resName}): ${f.name} · ID ${f.id}`
      });
    }
  }
  return result;
};

// Default line 1 functions matching program/Editor_PRG
const POPULAR_PARALLEL_FUNCTIONS = getParallelOptionsList(ALL_FUNCTIONS, ALL_RESOURCES);

// Common function categories for colors
const getFunctionMeta = (funcId, funcsMap = ALL_FUNCTIONS) => {
  const f = (funcsMap && funcsMap[String(funcId)]) || ALL_FUNCTIONS[String(funcId)];
  const name = f?.name || f?.name_local || `Fungsi #${funcId}`;

  if (funcId === 1) {
    return { name: 'Program Start', code: 'F1', color: 'border-emerald-600 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300', icon: FileCode };
  }
  if (funcId === 2) {
    return { name: 'Program End', code: 'F2', color: 'border-slate-600 bg-slate-50 text-slate-700 dark:bg-slate-900/60 dark:text-slate-300', icon: FileCode };
  }
  if (funcId === 141) {
    return { name: 'Temperature Control', code: 'F141', color: 'border-red-500 bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300', icon: Flame };
  }
  if (funcId === 713) {
    return { name: 'Fill Level', code: 'F713', color: 'border-blue-500 bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300', icon: Droplet };
  }
  if (funcId === 71) {
    return { name: 'Drain Percent', code: 'F71', color: 'border-cyan-600 bg-cyan-50 text-cyan-700 dark:bg-cyan-950/40 dark:text-cyan-300', icon: Droplet };
  }
  if (funcId === 404) {
    return { name: 'Dye Liquor Pump', code: 'F404', color: 'border-amber-500 bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300', icon: Gauge };
  }
  if (funcId === 712) {
    return { name: 'Material Flow', code: 'F712', color: 'border-purple-500 bg-purple-50 text-purple-700 dark:bg-purple-950/40 dark:text-purple-300', icon: Sliders };
  }
  if (funcId === 126 || funcId === 122) {
    return { name: name, code: `F${funcId}`, color: 'border-orange-500 bg-orange-50 text-orange-700 dark:bg-orange-950/40 dark:text-orange-300', icon: Clock };
  }
  return { name, code: `F${funcId}`, color: 'border-gray-400 bg-gray-50 text-gray-700 dark:bg-meta-4 dark:text-gray-300', icon: Boxes };
};

// Helper: Extract discrete choices for parameters (scale mode 16) matching Editor_PRG.html
export const getChoicesForParam = (paramDef, data = typeconfData) => {
  if (!paramDef || !paramDef.scale || paramDef.scale.mode !== 16) return [];
  const textGroup = paramDef.scale2?.text_group ?? paramDef.scale?.text_table_id;
  const choices = data?.text_choices?.[String(textGroup)] || [];
  return [...choices].sort((a, b) => a.value - b.value);
};

// Helper: Compute concise step summary matching Editor_PRG.html
export const getStepSummary = (step) => {
  if (!step) return '';
  const comment = (step.label || '').trim();
  if (comment) return comment;
  const mFn = step.functions?.find(f => f.column === 1);
  const fId = mFn?.function_id;
  const params = mFn?.params || [];
  if (fId === 141) return `${params[0] ?? 0} °C · ${params[2] ?? 0} min`;
  if (fId === 144) return `${params[0] ?? 0} min`;
  if (fId === 713) return `${params[1] ?? 0} L`;
  if (fId === 71) return `Drain ${params[0] ?? 0}%`;
  const fCount = step.functions?.length || 1;
  return fCount > 1 ? `${fCount} fungsi` : '';
};

/** Editor program berupa daftar langkah; pasangan tampilan Grid (ProgramMatrix). */
export default function Programs() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { programs, machines, fetchPrograms } = usePrograms();
  const { busy, download, send } = useProgramTransfer(machines);

  const [programNo, setProgramNo] = useState('');
  const [programName, setProgramName] = useState('');
  const [machineCode, setMachineCode] = useState('');
  const [steps, setSteps] = useState([]);
  const [ready, setReady] = useState(false);
  const [selectedStepIdx, setSelectedStepIdx] = useState(0);
  const [showImport, setShowImport] = useState(false);

  // Add Step Modal State
  const [showAddStepModal, setShowAddStepModal] = useState(false);
  const [newStepLabel, setNewStepLabel] = useState('');
  const [newStepFuncId, setNewStepFuncId] = useState('');

  // Auto-scroll ref ke langkah aktif di daftar linear (seperti Editor_PRG.html)
  const selectedStepRef = useRef(null);
  useEffect(() => {
    if (selectedStepRef.current) {
      selectedStepRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [selectedStepIdx]);

  useEffect(() => {
    if (!showAddStepModal) return undefined;
    const onKey = (e) => e.key === 'Escape' && setShowAddStepModal(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showAddStepModal]);

  // Machine-Specific Configuration State (strictly from Config/TYPECONF.CNF, CONFTEXT.CNF, USERCONF.CNF, MACHCONF.CNF — never .AWL)
  const [machineFunctions, setMachineFunctions] = useState(ALL_FUNCTIONS);
  const [machineParameters, setMachineParameters] = useState(ALL_PARAMETERS);
  const [machineTextChoices, setMachineTextChoices] = useState(typeconfData.text_choices || {});
  const [usesBaseline, setUsesBaseline] = useState(false);
  const [configLoading, setConfigLoading] = useState(false);
  const [parallelOptions, setParallelOptions] = useState(POPULAR_PARALLEL_FUNCTIONS);

  // Parameter Formulas assigned to the active machine's Machine Group
  const [availableFormulas, setAvailableFormulas] = useState([]);
  const [activeMachineGroupName, setActiveMachineGroupName] = useState('');

  // Formula yang berlaku untuk grup mesin ini
  useEffect(() => {
    if (!machineCode) return undefined;
    let cancelled = false;
    axios.get('/api/formulas/', { params: { machine_no: machineCode } }).then(
      (res) => {
        if (cancelled) return;
        setAvailableFormulas(res.data?.formulas || []);
        setActiveMachineGroupName(res.data?.machine_group || '');
      },
      () => !cancelled && setAvailableFormulas([])
    );
    return () => {
      cancelled = true;
    };
  }, [machineCode]);

  // Fungsi, resource, dan parameter dari TYPECONF mesin terpilih
  useEffect(() => {
    if (!machineCode) return undefined;
    let cancelled = false;
    const applyConfig = (data) => {
      const own = Object.keys(data?.functions || {}).length > 0;
      const pick = (key) => (own && Object.keys(data[key] || {}).length > 0 ? data[key] : typeconfData[key] || {});
      setMachineFunctions(pick('functions'));
      setMachineParameters(pick('parameters'));
      setMachineTextChoices(pick('text_choices'));
      setParallelOptions(getParallelOptionsList(pick('functions'), pick('resources')));
      setUsesBaseline(!own || data.config_sources?.has_machine_typeconf === false);
    };
    setConfigLoading(true);
    axios
      .get(`/api/programs/machine-workspace/${machineCode}/config`)
      .then(
        (res) => !cancelled && applyConfig(res.data),
        (err) => {
          if (cancelled) return;
          applyConfig(null);
          toast.error(`Fungsi mesin ${machineCode} gagal dimuat: ${errorText(err)}`);
        }
      )
      .finally(() => !cancelled && setConfigLoading(false));
    return () => {
      cancelled = true;
    };
  }, [machineCode, toast]);

  // Real-time check: detect any Function ID in current steps that is NOT in this machine's TYPECONF.CNF
  const invalidTypeconfFunctions = useMemo(() => {
    if (!machineFunctions || Object.keys(machineFunctions).length === 0) return [];
    const issues = [];
    (steps || []).forEach((st, sIdx) => {
      (st.functions || []).forEach((fn) => {
        const fidStr = String(fn.function_id);
        if (!machineFunctions[fidStr]) {
          issues.push({
            step_no: st.step_no || sIdx + 1,
            column: fn.column || 1,
            function_id: fn.function_id,
            label: st.label || `Langkah ${st.step_no || sIdx + 1}`
          });
        }
      });
    });
    return issues;
  }, [steps, machineFunctions]);

  const saving = useProgramSaving({
    active: ready,
    programNo,
    programName,
    machineCode,
    steps,
    invalidCount: invalidTypeconfFunctions.length,
    fetchPrograms,
    onSaved: (saved) => onSaved(saved),
  });

  const showProgram = (p) => {
    setProgramNo(p.programNo);
    setProgramName(p.programName);
    setMachineCode(p.machineCode);
    setSteps(p.steps);
    setSelectedStepIdx(0);
    setReady(true);
  };
  const onSaved = useProgramSource('edit', {
    onDraft: (p) => {
      showProgram(p);
      saving.markNew();
    },
    onLoaded: (p) => {
      showProgram(p);
      saving.markLoaded(p);
    },
  });

  const handleImport = (imported, source, mode) => {
    setSteps((prev) => (mode === 'APPEND' ? appendSteps(prev, imported) : reindexSteps(imported)));
    setSelectedStepIdx(0);
    toast.success(`Langkah dari "${source.program_name}" masuk ke editor. Periksa lalu simpan.`);
  };

  // STEP OPERATIONS (Mengikuti Alur Editor_PRG.html)
  const currentStep = steps[selectedStepIdx] || null;
  const isBoundaryStep = selectedStepIdx === 0 || selectedStepIdx === steps.length - 1;

  // Add Step: Buka modal agar user bisa tulis nama langkah & pilih fungsi utama (tidak langsung Runtime)
  const handleAddStep = () => {
    const line1Opts = getFunctionOptionsForLine(1, machineFunctions);
    setNewStepLabel('');
    setNewStepFuncId(line1Opts[0]?.id ? String(line1Opts[0].id) : '144');
    setShowAddStepModal(true);
  };

  const handleConfirmAddStep = (e) => {
    if (e) e.preventDefault();
    const fid = Number(newStepFuncId) || 144;
    const fDef = (machineFunctions && machineFunctions[String(fid)]) || ALL_FUNCTIONS[String(fid)];
    const defParams = [0, 0, 0, 0, 0, 0];
    if (fDef?.parameters) {
      fDef.parameters.forEach((p, i) => {
        if (i < 6) defParams[i] = p.default ?? 0;
      });
    }

    const insertIdx = Math.min(Math.max(1, selectedStepIdx + 1), Math.max(1, steps.length - 1));
    const newStepObj = {
      step_no: insertIdx + 1,
      label: newStepLabel.trim(),
      functions: [
        { function_id: fid, column: 1, flags: 0, params: defParams }
      ]
    };
    const updated = [...steps];
    updated.splice(insertIdx, 0, newStepObj);
    updated.forEach((s, idx) => { s.step_no = idx + 1; });
    setSteps(updated);
    setSelectedStepIdx(insertIdx);
    setShowAddStepModal(false);
  };

  // Duplicate Step: Duplikasi tepat di bawah langkah saat ini
  const handleDuplicateStep = () => {
    if (isBoundaryStep) return;
    const cloned = JSON.parse(JSON.stringify(currentStep));
    const insertIdx = selectedStepIdx + 1;
    const updated = [...steps];
    updated.splice(insertIdx, 0, cloned);
    updated.forEach((s, idx) => { s.step_no = idx + 1; });
    setSteps(updated);
    setSelectedStepIdx(insertIdx);
  };

  // Move Step Up
  const handleMoveUp = () => {
    if (selectedStepIdx <= 1 || isBoundaryStep) return;
    const updated = [...steps];
    const prev = updated[selectedStepIdx - 1];
    updated[selectedStepIdx - 1] = updated[selectedStepIdx];
    updated[selectedStepIdx] = prev;
    updated.forEach((s, idx) => { s.step_no = idx + 1; });
    setSteps(updated);
    setSelectedStepIdx(selectedStepIdx - 1);
  };

  // Move Step Down
  const handleMoveDown = () => {
    if (selectedStepIdx >= steps.length - 2 || isBoundaryStep) return;
    const updated = [...steps];
    const nxt = updated[selectedStepIdx + 1];
    updated[selectedStepIdx + 1] = updated[selectedStepIdx];
    updated[selectedStepIdx] = nxt;
    updated.forEach((s, idx) => { s.step_no = idx + 1; });
    setSteps(updated);
    setSelectedStepIdx(selectedStepIdx + 1);
  };

  // Delete Step
  const handleDeleteStep = () => {
    if (isBoundaryStep) return;
    if (steps.length <= 2) {
      toast.warning('Program harus memiliki minimal satu langkah antara Start dan End.');
      return;
    }
    const updated = steps.filter((_, idx) => idx !== selectedStepIdx);
    updated.forEach((s, idx) => { s.step_no = idx + 1; });
    setSteps(updated);
    setSelectedStepIdx(Math.min(selectedStepIdx, updated.length - 2));
  };

  // Update Current Step Label / Comment
  const handleUpdateLabel = (val) => {
    const updated = [...steps];
    updated[selectedStepIdx].label = val.slice(0, 61);
    setSteps(updated);
  };

  // Change Main Function (Column = 1)
  const handleChangeMainFunction = (newFuncId) => {
    const updated = [...steps];
    const step = updated[selectedStepIdx];
    const fDef = (machineFunctions && machineFunctions[String(newFuncId)]) || ALL_FUNCTIONS[String(newFuncId)];
    const defParams = [0, 0, 0, 0, 0, 0];
    if (fDef?.parameters) {
      fDef.parameters.forEach((p, i) => {
        if (i < 6) defParams[i] = p.default || 0;
      });
    }

    const mainFnIdx = step.functions.findIndex(f => f.column === 1);
    if (mainFnIdx >= 0) {
      step.functions[mainFnIdx].function_id = Number(newFuncId);
      step.functions[mainFnIdx].params = defParams;
      step.functions[mainFnIdx].treatment_params = {};
    } else {
      step.functions.unshift({ function_id: Number(newFuncId), column: 1, flags: 0, params: defParams });
    }
    setSteps(updated);
  };

  // Update Parameter Value
  const handleUpdateParam = (fnIdx, pIdx, val) => {
    const updated = [...steps];
    const step = updated[selectedStepIdx];
    if (!step.functions[fnIdx].params) step.functions[fnIdx].params = [0, 0, 0, 0, 0, 0];
    step.functions[fnIdx].params[pIdx] = parseFloat(val) || 0;
    setSteps(updated);
  };

  // Bind or unbind a Parameter Formula (`fx`) to a specific function parameter slot
  const handleBindParamFormula = (fnIdx, pIdx, formulaId, outputKey = null) => {
    const updated = [...steps];
    const step = updated[selectedStepIdx];
    const fn = step.functions[fnIdx];
    if (!fn) return;
    if (!fn.param_formulas) fn.param_formulas = {};
    if (!fn.params) fn.params = [0, 0, 0, 0, 0, 0];

    if (!formulaId) {
      delete fn.param_formulas[String(pIdx)];
    } else {
      const fObj = availableFormulas.find((f) => Number(f.id) === Number(formulaId));
      const resolvedOutKey =
        outputKey ||
        (fObj?.output_mode === 'MULTI' && fObj?.outputs?.length > 0 ? fObj.outputs[0].key : null);
      fn.param_formulas[String(pIdx)] = {
        formula_id: Number(formulaId),
        output_key: resolvedOutKey,
      };
      // Set fallback numeric preview from formula default
      if (fObj) {
        const outSpec = resolvedOutKey
          ? (fObj.outputs || []).find((o) => o.key === resolvedOutKey)
          : null;
        const fb = outSpec?.default_fallback ?? fObj.default_fallback;
        if (fb !== null && fb !== undefined && Number.isFinite(Number(fb))) {
          fn.params[pIdx] = Number(fb);
        }
      }
    }
    setSteps(updated);
  };

  // Apply a Multi-Parameter Formula packet to multiple parameter slots at once (1 click)
  const handleApplyMultiFormulaPacket = (fnIdx, formulaId, maxParams = 6) => {
    const fObj = availableFormulas.find((f) => Number(f.id) === Number(formulaId));
    if (!fObj || fObj.output_mode !== 'MULTI' || !Array.isArray(fObj.outputs)) return;
    const updated = [...steps];
    const step = updated[selectedStepIdx];
    const fn = step.functions[fnIdx];
    if (!fn) return;
    if (!fn.param_formulas) fn.param_formulas = {};
    if (!fn.params) fn.params = [0, 0, 0, 0, 0, 0];

    let applied = 0;
    fObj.outputs.forEach((outSpec, idx) => {
      // If output specifies a target_function_id, try matching a function on this step first
      let targetFn = fn;
      if (outSpec.target_function_id && Number(outSpec.target_function_id) !== Number(fn.function_id)) {
        const matchedStepFn = (step.functions || []).find(
          (sf) => Number(sf.function_id) === Number(outSpec.target_function_id)
        );
        if (!matchedStepFn) return;
        targetFn = matchedStepFn;
      }
      if (!targetFn.param_formulas) targetFn.param_formulas = {};
      if (!targetFn.params) targetFn.params = [0, 0, 0, 0, 0, 0];

      const slotIdx = outSpec.default_param_slot ? Number(outSpec.default_param_slot) - 1 : idx;
      if (slotIdx >= 0 && slotIdx < maxParams) {
        targetFn.param_formulas[String(slotIdx)] = {
          formula_id: Number(fObj.id),
          output_key: outSpec.key,
        };
        if (outSpec.default_fallback !== null && outSpec.default_fallback !== undefined) {
          targetFn.params[slotIdx] = Number(outSpec.default_fallback) || 0;
        }
        applied++;
      }
    });
    setSteps(updated);
    toast.success(`Paket formula "${fObj.name}" dipasang ke ${applied} parameter sekaligus!`);
  };

  // Cek apakah formula cocok dengan salah satu Function ID (atau formula Umum/Bebas tanpa target ID)
  const formulaMatchesFunctionIds = (f, fnIds) => {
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
  };

  // Apply any Formula (SINGLE or MULTI, including mixed target_function_id) directly to the current Program Step
  const handleApplyFormulaToStep = (formulaId) => {
    if (!formulaId) return;
    const fObj = availableFormulas.find((f) => Number(f.id) === Number(formulaId));
    if (!fObj) return;
    const updated = [...steps];
    const step = updated[selectedStepIdx];
    if (!step || !Array.isArray(step.functions) || step.functions.length === 0) return;

    const mainFn = step.functions[0];
    let applied = 0;

    if (fObj.output_mode === 'MULTI' && Array.isArray(fObj.outputs) && fObj.outputs.length > 0) {
      fObj.outputs.forEach((outSpec, idx) => {
        let targetFn = mainFn;
        if (outSpec.target_function_id) {
          const matched = step.functions.find(
            (sf) => Number(sf.function_id) === Number(outSpec.target_function_id)
          );
          if (matched) targetFn = matched;
          else if (fObj.outputs.some((o) => o.target_function_id && step.functions.some((sf) => Number(sf.function_id) === Number(o.target_function_id)))) {
            return;
          }
        }
        if (!targetFn.param_formulas) targetFn.param_formulas = {};
        if (!targetFn.params) targetFn.params = [0, 0, 0, 0, 0, 0];
        const slotIdx = outSpec.default_param_slot ? Number(outSpec.default_param_slot) - 1 : idx;
        if (slotIdx >= 0 && slotIdx < 6) {
          targetFn.param_formulas[String(slotIdx)] = {
            formula_id: Number(fObj.id),
            output_key: outSpec.key,
          };
          if (outSpec.default_fallback !== null && outSpec.default_fallback !== undefined) {
            targetFn.params[slotIdx] = Number(outSpec.default_fallback) || 0;
          }
          applied++;
        }
      });
    } else {
      let targetFn = mainFn;
      if (fObj.target_function_id) {
        const matched = step.functions.find(
          (sf) => Number(sf.function_id) === Number(fObj.target_function_id)
        );
        if (matched) targetFn = matched;
      }
      if (!targetFn.param_formulas) targetFn.param_formulas = {};
      if (!targetFn.params) targetFn.params = [0, 0, 0, 0, 0, 0];
      const slotIdx = fObj.outputs?.[0]?.default_param_slot
        ? Number(fObj.outputs[0].default_param_slot) - 1
        : 0;
      const safeSlot = Math.max(0, Math.min(5, slotIdx));
      targetFn.param_formulas[String(safeSlot)] = {
        formula_id: Number(fObj.id),
        output_key: null,
      };
      if (fObj.default_fallback !== null && fObj.default_fallback !== undefined) {
        targetFn.params[safeSlot] = Number(fObj.default_fallback) || 0;
      }
      applied = 1;
    }

    setSteps(updated);
    toast.success(`Formula "${fObj.name}" diterapkan ke ${applied} parameter pada langkah ini.`);
  };

  const handleClearStepFormulas = () => {
    const updated = [...steps];
    const step = updated[selectedStepIdx];
    if (!step?.functions) return;
    step.functions.forEach((fn) => {
      if (fn.param_formulas) fn.param_formulas = {};
    });
    setSteps(updated);
    toast.info('Semua formula (fx) pada langkah ini dilepas kembali ke nilai manual.');
  };

  // Add Parallel Function (Column 2..13)
  const handleAddParallelFunction = (funcId, col) => {
    const updated = [...steps];
    const step = updated[selectedStepIdx];
    const exists = step.functions.some(f => f.column === col);
    if (exists) {
      toast.warning(`Resource slot ${col} sudah digunakan pada langkah ini.`);
      return;
    }
    const fDef = (machineFunctions && machineFunctions[String(funcId)]) || ALL_FUNCTIONS[String(funcId)];
    const defParams = [0, 0, 0, 0, 0, 0];
    if (fDef?.parameters) {
      fDef.parameters.forEach((p, i) => {
        if (i < 6) defParams[i] = p.default || 0;
      });
    }
    step.functions.push({
      function_id: Number(funcId),
      column: col,
      flags: 0,
      params: defParams
    });
    setSteps(updated);
  };

  // Remove Parallel Function
  const handleRemoveParallelFunction = (fnIdx) => {
    const updated = [...steps];
    updated[selectedStepIdx].functions.splice(fnIdx, 1);
    setSteps(updated);
  };

  // Validation Checks
  const validationIssues = useMemo(() => {
    const issues = [];
    if (steps.length < 2) {
      issues.push('Program harus memiliki minimal langkah Start dan End.');
    } else {
      if (steps[0]?.functions?.find(f => f.column === 1)?.function_id !== 1) {
        issues.push('Langkah 1 WAJIB berupa "Program Start (F1)".');
      }
      if (steps[steps.length - 1]?.functions?.find(f => f.column === 1)?.function_id !== 2) {
        issues.push('Langkah terakhir WAJIB berupa "Program End (F2)".');
      }
    }
    return issues;
  }, [steps]);

  if (!ready) {
    return <p className="py-20 text-center text-sm text-body dark:text-bodydark">Membuka program…</p>;
  }

  const mainFn = currentStep?.functions?.find(f => f.column === 1);
  const mainFnMeta = mainFn ? getFunctionMeta(mainFn.function_id, machineFunctions) : null;
  const fDef = mainFn ? ((machineFunctions && machineFunctions[String(mainFn.function_id)]) || ALL_FUNCTIONS[String(mainFn.function_id)]) : null;
  const parallelFns = currentStep?.functions?.filter(f => f.column > 1) || [];

  return (
    <div className="space-y-3">
      <ProgramHeader
        programNo={programNo}
        onProgramNo={setProgramNo}
        programName={programName}
        onProgramName={setProgramName}
        machines={machines}
        machineCode={machineCode}
        onMachine={setMachineCode}
        invalid={invalidTypeconfFunctions}
        loadingConfig={configLoading}
        usesBaseline={usesBaseline}
        onBack={() => saving.leave(() => navigate('/programs'))}
        onDownload={async () => (await saving.ensureSaved()) && download(Number(programNo), machineCode)}
        onSend={async () => (await saving.ensureSaved()) && send(Number(programNo), programName, machineCode)}
        sending={busy === 'send'}
        onSave={saving.save}
        isSaving={saving.isSaving}
        isDirty={saving.isDirty}
      >
        <button type="button" onClick={() => setShowImport(true)} className={TOOL_BUTTON}>
          <Import className="h-3.5 w-3.5" />
          Impor langkah
        </button>
      </ProgramHeader>

      {/* MAIN TWO-COLUMN STEP STUDIO */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">

        {/* KOLOM KIRI: DAFTAR LANGKAH LINEAR (5 COLS) */}
        <div className="lg:col-span-5 bg-white dark:bg-boxdark rounded-2xl border border-stroke dark:border-strokedark overflow-hidden">
          <div className="px-4 py-3 bg-gray-50 dark:bg-meta-4/30 border-b border-stroke dark:border-strokedark flex items-center justify-between gap-2">
            <div>
              <span className="text-xs font-bold uppercase tracking-wider text-black dark:text-white flex items-center gap-1.5">
                <Boxes className="h-4 w-4 text-primary" />
                Urutan Langkah ({steps.length})
              </span>
            </div>
            
            <div className="flex items-center gap-1.5">
              <button
                onClick={handleAddStep}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold bg-primary hover:bg-primary/90 text-white rounded shadow-sm transition active:scale-95"
                title="Sisipkan langkah tepat setelah langkah aktif (seperti Editor_PRG.html)"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Tambah Langkah</span>
              </button>
            </div>
          </div>

            <div className="divide-y divide-stroke dark:divide-strokedark max-h-[650px] overflow-y-auto">
              {steps.map((s, idx) => {
                const mFn = s.functions?.find(f => f.column === 1);
                const meta = mFn ? getFunctionMeta(mFn.function_id, machineFunctions) : null;
                const isSelected = selectedStepIdx === idx;
                const isStart = idx === 0;
                const isEnd = idx === steps.length - 1;
                const summary = getStepSummary(s);
                const stepTitle = s.label?.trim() || meta?.name || `Fungsi ${mFn?.function_id || idx + 1}`;
                const fnSubLabel = s.label?.trim() ? `${meta?.name || `Fungsi #${mFn?.function_id || '-'}`}${summary ? ` · ${summary}` : ''}` : summary;

                return (
                  <div
                    key={idx}
                    ref={isSelected ? selectedStepRef : null}
                    onClick={() => setSelectedStepIdx(idx)}
                    className={`p-3 cursor-pointer transition flex items-center justify-between ${isSelected
                      ? 'bg-primary/5 dark:bg-primary/15 border-l-4 border-primary shadow-xs'
                      : 'hover:bg-gray-50 dark:hover:bg-meta-4/30'
                      }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        className={`w-7 h-7 rounded-md flex items-center justify-center font-mono text-xs font-bold shrink-0 ${
                          isSelected
                            ? 'bg-primary text-white'
                            : isStart || isEnd
                            ? 'bg-gray-200 dark:bg-meta-4 text-gray-700 dark:text-gray-300'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        {String(idx + 1).padStart(2, '0')}
                      </span>

                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-black dark:text-white truncate">
                            {stepTitle}
                          </span>
                          {isStart && (
                            <span className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300 border border-emerald-300">
                              Start
                            </span>
                          )}
                          {isEnd && (
                            <span className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-300 border border-slate-300">
                              End
                            </span>
                          )}
                        </div>
                        {fnSubLabel && (
                          <p className="text-[11px] text-gray-500 dark:text-gray-400 truncate mt-0.5 font-medium">
                            {fnSubLabel}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <ChevronRight className={`h-4 w-4 ${isSelected ? 'text-teal-600 dark:text-teal-400' : 'text-gray-300 dark:text-gray-600'}`} />
                    </div>
                  </div>
                );
              })}
            </div>
        </div>

        {/* KOLOM KANAN: DETAIL & PARAMETER LANGKAH AKTIF (7 COLS) */}
        <div className="lg:col-span-7 bg-white dark:bg-boxdark rounded-2xl border border-stroke dark:border-strokedark p-5 space-y-5">
          {currentStep ? (
            <>
              {/* STEP ACTION TOOLBAR */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-4 border-b border-stroke dark:border-strokedark gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-mono font-black text-primary px-2 py-0.5 bg-primary/10 rounded">
                      LANGKAH #{String(selectedStepIdx + 1).padStart(2, '0')}
                    </span>
                    <h3 className="text-base font-bold text-black dark:text-white">
                      {mainFnMeta?.name || 'Detail Langkah'}
                    </h3>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    onClick={handleMoveUp}
                    disabled={selectedStepIdx <= 1 || isBoundaryStep}
                    className="flex items-center gap-1 px-2.5 py-1 text-xs font-semibold bg-gray-100 dark:bg-meta-4 hover:bg-gray-200 disabled:opacity-40 rounded border border-stroke dark:border-strokedark transition"
                    title="Geser Langkah Naik"
                  >
                    <ArrowUp className="h-3 w-3" />
                    <span>Naik</span>
                  </button>

                  <button
                    onClick={handleMoveDown}
                    disabled={selectedStepIdx >= steps.length - 2 || isBoundaryStep}
                    className="flex items-center gap-1 px-2.5 py-1 text-xs font-semibold bg-gray-100 dark:bg-meta-4 hover:bg-gray-200 disabled:opacity-40 rounded border border-stroke dark:border-strokedark transition"
                    title="Geser Langkah Turun"
                  >
                    <ArrowDown className="h-3 w-3" />
                    <span>Turun</span>
                  </button>

                  <button
                    onClick={handleDuplicateStep}
                    disabled={isBoundaryStep}
                    className="flex items-center gap-1 px-2.5 py-1 text-xs font-semibold bg-gray-100 dark:bg-meta-4 hover:bg-gray-200 disabled:opacity-40 rounded border border-stroke dark:border-strokedark transition"
                    title="Duplikasi Langkah"
                  >
                    <Copy className="h-3 w-3" />
                    <span>Duplikasi</span>
                  </button>

                  <button
                    onClick={handleDeleteStep}
                    disabled={isBoundaryStep}
                    className="flex items-center gap-1 px-2.5 py-1 text-xs font-semibold bg-rose-50 text-rose-600 hover:bg-rose-100 disabled:opacity-40 rounded border border-rose-200 dark:bg-rose-950/40 dark:border-rose-900/50 transition"
                    title="Hapus Langkah"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>Hapus</span>
                  </button>
                </div>
              </div>

              {/* STEP COMMENT / LABEL */}
              <div>
                <label className="block text-xs font-bold text-gray-700 dark:text-gray-300 uppercase tracking-wider mb-1">
                  Komentar / Teks Tampilan Operator (Maksimal 61 Karakter)
                </label>
                <input
                  type="text"
                  value={currentStep.label || ''}
                  onChange={(e) => handleUpdateLabel(e.target.value)}
                  placeholder="Contoh: MASUK AIR DINGIN, PENAIKAN SUHU, SAMPEL WARNA"
                  maxLength={61}
                  className="w-full text-xs font-medium rounded border border-stroke bg-transparent py-2 px-3 text-black dark:text-white outline-none focus:border-primary transition"
                />
                <span className="text-[10px] text-gray-400 mt-0.5 block">
                  Teks ini akan muncul langsung pada baris status HMI SECOM saat langkah proses berjalan.
                </span>
              </div>

              {/* FUNGSI UTAMA (SLOT 1) */}
              <div className="bg-gray-50/80 dark:bg-meta-4/30 p-4 rounded-lg border border-stroke dark:border-strokedark space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-black dark:text-white flex items-center gap-1.5">
                    <Sliders className="h-3.5 w-3.5 text-primary" />
                    Fungsi Utama (Slot 1)
                  </span>
                  <div className="flex items-center gap-2">
                    {isBoundaryStep && (
                      <span className="text-[10px] bg-amber-50 text-amber-700 font-bold px-2 py-0.5 rounded border border-amber-500/20">
                        Terkunci (Batas Siklus SECOM)
                      </span>
                    )}
                  </div>
                </div>

                {!isBoundaryStep && (
                  <div>
                    <label className="block text-[11px] font-semibold text-gray-500 mb-1">Pilih Fungsi Utama:</label>
                    <select
                      value={mainFn?.function_id || 141}
                      onChange={(e) => handleChangeMainFunction(e.target.value)}
                      className="w-full text-xs font-bold rounded border border-stroke bg-white dark:bg-boxdark py-2 px-3 text-black dark:text-white outline-none focus:border-primary transition"
                    >
                      {getFunctionOptionsForLine(1, machineFunctions, mainFn?.function_id).map(pf => (
                        <option key={pf.id} value={pf.id}>{pf.label}</option>
                      ))}
                    </select>
                  </div>
                )}

                {/* PARAMETER FIELDS P1..P6 */}
                {fDef && fDef.parameters && fDef.parameters.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 pt-2">
                    {fDef.parameters.slice(0, 6).map((pMeta, pIdx) => {
                      const paramDef = (machineParameters && machineParameters[String(pMeta.definition_id)]) || ALL_PARAMETERS[String(pMeta.definition_id)];
                      const pName = paramDef?.name || `Parameter ${pIdx + 1}`;
                      const pUnit = paramDef?.unit || '';
                      const curVal = mainFn?.params?.[pIdx] ?? 0;
                      const choices = getChoicesForParam(paramDef, { text_choices: machineTextChoices });
                      const rawBinding = mainFn?.param_formulas?.[String(pIdx)];
                      const boundFormulaId = typeof rawBinding === 'object' ? rawBinding?.formula_id : rawBinding;
                      const boundOutputKey = typeof rawBinding === 'object' ? rawBinding?.output_key : null;
                      const boundFormula = boundFormulaId
                        ? availableFormulas.find((f) => Number(f.id) === Number(boundFormulaId))
                        : null;

                      const slot1MatchingFormulas = availableFormulas.filter((f) =>
                        formulaMatchesFunctionIds(f, [mainFn?.function_id])
                      );

                      return (
                        <div
                          key={pIdx}
                          className={`p-3 rounded border shadow-sm transition ${
                            boundFormulaId
                              ? 'bg-indigo-50/60 dark:bg-indigo-950/25 border-indigo-400 dark:border-indigo-700'
                              : 'bg-white dark:bg-boxdark border-stroke dark:border-strokedark'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <label className="block text-[11px] font-bold text-gray-700 dark:text-gray-300 truncate" title={pName}>
                              P{pIdx + 1}: {pName}
                            </label>
                            {!isBoundaryStep && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (boundFormulaId) {
                                    handleBindParamFormula(0, pIdx, null);
                                  } else if (slot1MatchingFormulas.length > 0) {
                                    handleBindParamFormula(0, pIdx, slot1MatchingFormulas[0].id);
                                  } else {
                                    toast.info(
                                      `Belum ada formula untuk Fungsi ID ${mainFn?.function_id || '-'} di grup "${activeMachineGroupName || machineCode}".`
                                    );
                                  }
                                }}
                                title={boundFormulaId ? 'Kembalikan ke angka manual' : 'Isi otomatis dengan Formula (fx)'}
                                className={`shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-black transition ${
                                  boundFormulaId
                                    ? 'bg-indigo-600 text-white hover:bg-rose-600'
                                    : 'bg-gray-100 dark:bg-meta-4 text-gray-500 hover:bg-indigo-100 hover:text-indigo-700'
                                }`}
                              >
                                <Calculator className="h-2.5 w-2.5" />
                                <span>{boundFormulaId ? 'fx ×' : 'fx'}</span>
                              </button>
                            )}
                          </div>

                          {boundFormulaId ? (
                            <div className="mt-1.5 space-y-1.5">
                              <select
                                value={boundFormulaId}
                                onChange={(e) => handleBindParamFormula(0, pIdx, Number(e.target.value))}
                                className="w-full text-[11px] font-bold rounded border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 py-1 px-1.5 text-indigo-800 dark:text-indigo-200 outline-none"
                              >
                                {(!boundFormula || !slot1MatchingFormulas.some((f) => Number(f.id) === Number(boundFormulaId))) && (
                                  <option value={boundFormulaId}>
                                    {boundFormula ? `${boundFormula.code} · ${boundFormula.name}` : `Formula #${boundFormulaId}`}
                                  </option>
                                )}
                                {slot1MatchingFormulas.map((f) => (
                                  <option key={f.id} value={f.id}>
                                    {f.code} · {f.name}
                                  </option>
                                ))}
                              </select>
                              {boundFormula?.output_mode === 'MULTI' && boundFormula.outputs?.length > 0 && (
                                <select
                                  value={boundOutputKey || boundFormula.outputs[0].key}
                                  onChange={(e) => handleBindParamFormula(0, pIdx, boundFormulaId, e.target.value)}
                                  className="w-full text-[10px] font-semibold rounded border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-900 py-1 px-1.5 text-black dark:text-white outline-none"
                                >
                                  {boundFormula.outputs.map((o) => (
                                    <option key={o.key} value={o.key}>
                                      Output: {o.label} {o.unit ? `(${o.unit})` : ''}
                                    </option>
                                  ))}
                                </select>
                              )}
                              <div className="flex items-center gap-1.5 text-[10px] text-indigo-700 dark:text-indigo-300">
                                <span className="shrink-0">Fallback:</span>
                                <input
                                  type="number"
                                  step="any"
                                  value={curVal}
                                  onChange={(e) => handleUpdateParam(0, pIdx, e.target.value)}
                                  className="w-20 text-[11px] font-mono font-bold rounded border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-900 py-0.5 px-1.5 text-black dark:text-white"
                                />
                                {pUnit && <span className="font-mono">{pUnit}</span>}
                              </div>
                            </div>
                          ) : (
                            <>
                              <div className="flex items-center gap-1.5 mt-1.5">
                                {choices.length > 0 ? (
                                  <select
                                    value={curVal}
                                    onChange={(e) => handleUpdateParam(0, pIdx, e.target.value)}
                                    className="w-full text-xs font-bold rounded border border-stroke bg-white dark:bg-boxdark py-1.5 px-2 text-black dark:text-white outline-none focus:border-primary transition"
                                  >
                                    {!choices.some(c => c.value === curVal) && (
                                      <option value={curVal}>{curVal} · Nilai Asli</option>
                                    )}
                                    {choices.map(c => (
                                      <option key={c.value} value={c.value}>
                                        {c.text} ({c.value})
                                      </option>
                                    ))}
                                  </select>
                                ) : (
                                  <>
                                    <input
                                      type="number"
                                      step="any"
                                      value={curVal}
                                      onChange={(e) => handleUpdateParam(0, pIdx, e.target.value)}
                                      className="w-full text-xs font-mono font-bold rounded border border-stroke bg-transparent py-1.5 px-2 text-black dark:text-white outline-none focus:border-primary transition"
                                    />
                                    {pUnit && (
                                      <span className="text-[11px] font-bold text-gray-500 font-mono bg-gray-100 dark:bg-meta-4 px-1.5 py-1 rounded">
                                        {pUnit}
                                      </span>
                                    )}
                                  </>
                                )}
                              </div>
                              <span className="text-[9px] text-gray-400 block mt-1">
                                {choices.length > 0
                                  ? 'Pilihan diskrit dari CNF mesin'
                                  : `Min: ${pMeta.minimum} · Maks: ${Math.round(pMeta.maximum)}`}
                              </span>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="text-xs text-gray-400 italic py-2">
                    Fungsi ini tidak memerlukan parameter input numerik (F1 Start / F2 End).
                  </div>
                )}
              </div>

              {/* FUNGSI PARALEL / SUB-FUNGSI (SLOT 2..13) */}
              {!isBoundaryStep && (
                <div className="bg-gray-50/80 dark:bg-meta-4/30 p-4 rounded-lg border border-stroke dark:border-strokedark space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="text-xs font-bold uppercase tracking-wider text-black dark:text-white flex items-center gap-1.5">
                        <Gauge className="h-3.5 w-3.5 text-amber-500" />
                        Fungsi Paralel / Resource Tambahan (Slot 2–13)
                      </span>
                      <p className="text-[10px] text-gray-400">
                        Menjalankan pompa, winch, atau tangki dosing secara bersamaan di langkah yang sama.
                      </p>
                    </div>

                    {/* ADD PARALLEL DROPDOWN */}
                    <div className="flex items-center gap-2">
                      <select
                        id="parallel-selector"
                        className="text-xs rounded border border-stroke bg-white dark:bg-boxdark py-1 px-2 text-black dark:text-white outline-none"
                      >
                        {parallelOptions.map(pf => (
                          <option key={`${pf.id}-${pf.col}`} value={`${pf.id},${pf.col}`}>
                            {pf.label || `Slot ${pf.col}: ${pf.name}`}
                          </option>
                        ))}
                      </select>
                      <button
                        onClick={() => {
                          const val = document.getElementById('parallel-selector').value;
                          const [fId, col] = val.split(',').map(Number);
                          handleAddParallelFunction(fId, col);
                        }}
                        className="flex items-center gap-1 px-2.5 py-1 text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white rounded shadow-sm transition"
                      >
                        <Plus className="h-3 w-3" />
                        <span>Tambah</span>
                      </button>
                    </div>
                  </div>

                  {parallelFns.length === 0 ? (
                    <div className="text-xs text-gray-400 italic py-2">
                      Belum ada fungsi paralel tambahan di langkah ini (hanya menjalankan fungsi utama).
                    </div>
                  ) : (
                    <div className="space-y-2 pt-1">
                      {parallelFns.map((fn, pFnIdx) => {
                        const actualIdx = currentStep.functions.findIndex(f => f.column === fn.column);
                        const fMeta = getFunctionMeta(fn.function_id, machineFunctions);
                        const subDef = (machineFunctions && machineFunctions[String(fn.function_id)]) || ALL_FUNCTIONS[String(fn.function_id)];

                        return (
                          <div key={fn.column} className="bg-white dark:bg-boxdark p-3 rounded border border-stroke dark:border-strokedark shadow-sm">
                            <div className="flex items-center justify-between pb-2 border-b border-stroke dark:border-strokedark">
                              <span className="text-xs font-bold text-amber-600 dark:text-amber-400 flex items-center gap-1">
                                Slot {fn.column}: {fMeta.name}
                              </span>
                              <button
                                onClick={() => handleRemoveParallelFunction(actualIdx)}
                                className="text-rose-500 hover:text-rose-700 text-xs font-semibold"
                              >
                                Hapus
                              </button>
                            </div>

                            {subDef?.parameters && subDef.parameters.length > 0 && (
                              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-2">
                                {subDef.parameters.slice(0, 4).map((pMeta, pIdx) => {
                                  const paramDef = (machineParameters && machineParameters[String(pMeta.definition_id)]) || ALL_PARAMETERS[String(pMeta.definition_id)];
                                  const pName = paramDef?.name || `P${pIdx + 1}`;
                                  const pUnit = paramDef?.unit || '';
                                  const curVal = fn.params?.[pIdx] ?? 0;
                                  const choices = getChoicesForParam(paramDef, { text_choices: machineTextChoices });
                                  const rawBinding = fn?.param_formulas?.[String(pIdx)];
                                  const boundFormulaId = typeof rawBinding === 'object' ? rawBinding?.formula_id : rawBinding;
                                  const boundOutputKey = typeof rawBinding === 'object' ? rawBinding?.output_key : null;
                                  const boundFormula = boundFormulaId
                                    ? availableFormulas.find((f) => Number(f.id) === Number(boundFormulaId))
                                    : null;

                                  const slotFnMatchingFormulas = availableFormulas.filter((f) =>
                                    formulaMatchesFunctionIds(f, [fn?.function_id])
                                  );

                                  return (
                                    <div key={pIdx} className={boundFormulaId ? 'p-1.5 rounded bg-indigo-50/60 dark:bg-indigo-950/25 border border-indigo-300 dark:border-indigo-700' : ''}>
                                      <div className="flex items-center justify-between gap-1">
                                        <label className="block text-[10px] font-bold text-gray-500 truncate" title={pName}>{pName}</label>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            if (boundFormulaId) handleBindParamFormula(actualIdx, pIdx, null);
                                            else if (slotFnMatchingFormulas.length > 0) handleBindParamFormula(actualIdx, pIdx, slotFnMatchingFormulas[0].id);
                                            else toast.info(`Belum ada formula untuk Fungsi ID ${fn?.function_id || '-'} di grup "${activeMachineGroupName || machineCode}".`);
                                          }}
                                          className={`px-1 py-0.5 rounded text-[9px] font-black ${
                                            boundFormulaId
                                              ? 'bg-indigo-600 text-white hover:bg-rose-600'
                                              : 'bg-gray-100 dark:bg-meta-4 text-gray-500 hover:text-indigo-600'
                                          }`}
                                        >
                                          {boundFormulaId ? 'fx×' : 'fx'}
                                        </button>
                                      </div>
                                      {boundFormulaId ? (
                                        <div className="mt-1 space-y-1">
                                          <select
                                            value={boundFormulaId}
                                            onChange={(e) => handleBindParamFormula(actualIdx, pIdx, Number(e.target.value))}
                                            className="w-full text-[10px] font-bold rounded border border-indigo-300 bg-white dark:bg-slate-900 py-0.5 px-1 text-indigo-800 dark:text-indigo-200"
                                          >
                                            {(!boundFormula || !slotFnMatchingFormulas.some((f) => Number(f.id) === Number(boundFormulaId))) && (
                                              <option value={boundFormulaId}>
                                                {boundFormula ? `${boundFormula.code} · ${boundFormula.name}` : `Formula #${boundFormulaId}`}
                                              </option>
                                            )}
                                            {slotFnMatchingFormulas.map((f) => (
                                              <option key={f.id} value={f.id}>{f.code} · {f.name}</option>
                                            ))}
                                          </select>
                                          {boundFormula?.output_mode === 'MULTI' && boundFormula.outputs?.length > 0 && (
                                            <select
                                              value={boundOutputKey || boundFormula.outputs[0].key}
                                              onChange={(e) => handleBindParamFormula(actualIdx, pIdx, boundFormulaId, e.target.value)}
                                              className="w-full text-[9px] rounded border border-indigo-200 bg-white dark:bg-slate-900 py-0.5 px-1"
                                            >
                                              {boundFormula.outputs.map((o) => (
                                                <option key={o.key} value={o.key}>{o.label}</option>
                                              ))}
                                            </select>
                                          )}
                                        </div>
                                      ) : (
                                        <div className="flex items-center gap-1 mt-1">
                                          {choices.length > 0 ? (
                                            <select
                                              value={curVal}
                                              onChange={(e) => handleUpdateParam(actualIdx, pIdx, e.target.value)}
                                              className="w-full text-xs font-bold rounded border border-stroke bg-white dark:bg-boxdark py-1 px-1.5 text-black dark:text-white outline-none focus:border-primary transition"
                                            >
                                              {!choices.some(c => c.value === curVal) && (
                                                <option value={curVal}>{curVal}</option>
                                              )}
                                              {choices.map(c => (
                                                <option key={c.value} value={c.value}>
                                                  {c.text} ({c.value})
                                                </option>
                                              ))}
                                            </select>
                                          ) : (
                                            <>
                                              <input
                                                type="number"
                                                step="any"
                                                value={curVal}
                                                onChange={(e) => handleUpdateParam(actualIdx, pIdx, e.target.value)}
                                                className="w-full text-xs font-mono font-bold rounded border border-stroke bg-transparent py-1 px-1.5 text-black dark:text-white outline-none focus:border-primary"
                                              />
                                              {pUnit && <span className="text-[10px] text-gray-400 font-mono">{pUnit}</span>}
                                            </>
                                          )}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {validationIssues.length > 0 && (
                <ul className="space-y-0.5 rounded-xl bg-danger/10 px-3 py-2 text-xs text-danger">
                  {validationIssues.map((issue) => <li key={issue}>{issue}</li>)}
                </ul>
              )}
            </>
          ) : (
            <div className="py-12 text-center text-gray-400">
              Pilih langkah di sebelah kiri untuk mengedit parameter.
            </div>
          )}
        </div>
      </div>

      {showImport && (
        <ImportProgramModal
          programs={programs}
          machines={machines}
          machineCode={machineCode}
          excludeKey={programKey(machineCode, programNo)}
          onImport={handleImport}
          onClose={() => setShowImport(false)}
        />
      )}

      {/* ADD STEP MODAL */}
      {showAddStepModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
          onClick={() => setShowAddStepModal(false)}
        >
          <form
            onSubmit={handleConfirmAddStep}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-xl border border-stroke dark:border-strokedark bg-white dark:bg-boxdark shadow-2xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between pb-3 border-b border-stroke dark:border-strokedark">
              <div>
                <h3 className="text-sm font-bold text-black dark:text-white flex items-center gap-1.5">
                  <Plus className="h-4 w-4 text-primary" />
                  Tambah Langkah Baru
                </h3>
                <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">
                  Disisipkan setelah Langkah #{String(Math.min(Math.max(1, selectedStepIdx + 1), Math.max(1, steps.length - 1))).padStart(2, '0')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddStepModal(false)}
                className="text-gray-400 hover:text-black dark:hover:text-white p-1"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-gray-700 dark:text-gray-300 mb-1">
                  Nama / Keterangan Langkah (Opsional, maks 61 karakter)
                </label>
                <input
                  type="text"
                  autoFocus
                  maxLength={61}
                  value={newStepLabel}
                  onChange={(e) => setNewStepLabel(e.target.value)}
                  placeholder="Contoh: ISI AIR DINGIN, NAIK SUHU 60C, DOSING ZAT WARNA"
                  className="w-full text-xs font-medium rounded-lg border border-stroke dark:border-strokedark bg-transparent py-2 px-3 text-black dark:text-white outline-none focus:border-primary transition"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-700 dark:text-gray-300 mb-1">
                  Pilih Fungsi Utama (Slot 1)
                </label>
                <select
                  value={newStepFuncId}
                  onChange={(e) => setNewStepFuncId(e.target.value)}
                  className="w-full text-xs font-bold rounded-lg border border-stroke dark:border-strokedark bg-white dark:bg-boxdark py-2 px-3 text-black dark:text-white outline-none focus:border-primary transition"
                >
                  {getFunctionOptionsForLine(1, machineFunctions).map((pf) => (
                    <option key={pf.id} value={pf.id}>
                      {pf.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-stroke dark:border-strokedark">
              <button
                type="button"
                onClick={() => setShowAddStepModal(false)}
                className="px-3.5 py-1.5 text-xs font-semibold text-gray-600 dark:text-gray-300 bg-gray-100 dark:bg-meta-4 hover:bg-gray-200 rounded-lg transition"
              >
                Batal
              </button>
              <button
                type="submit"
                className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-bold text-white bg-primary hover:bg-primary/90 rounded-lg shadow transition"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Tambahkan Langkah</span>
              </button>
            </div>
          </form>
        </div>
      )}

    </div>
  );
}
