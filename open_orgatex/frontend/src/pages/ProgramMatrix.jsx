import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { Plus, Search, Copy, Trash2, GripVertical, ArrowLeft, ArrowRight, ClipboardCopy, ClipboardPaste, FolderDown, Import } from 'lucide-react';
import typeconfFallback from '../data/typeconf_da02_da03.json';
import { useToast } from '../context/ToastContext';
import MatrixParameterPanel from '../components/Programs/MatrixParameterPanel';
import ProgramHeader, { TOOL_BUTTON } from '../components/Programs/ProgramHeader';
import ImportProgramModal from '../components/Programs/ImportProgramModal';
import { usePrograms } from '../hooks/usePrograms';
import { useProgramSaving } from '../hooks/useProgramSaving';
import { useProgramSource } from '../hooks/useProgramSource';
import { useProgramTransfer } from '../hooks/useProgramTransfer';
import { appendSteps, blankSteps, errorText, programKey, reindexSteps } from '../utils/programs';
import {
  getFunctionIconMeta,
  buildDefaultParams,
  getCompactParamBadge,
  getOrderedResourceRows
} from '../utils/typeconfIcons';

const STEP_CLIPBOARD_KEY = 'orgatex_matrix_step_clipboard_v1';

function readStepClipboard() {
  try {
    const raw = localStorage.getItem(STEP_CLIPBOARD_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export default function ProgramMatrix() {
  const { toast } = useToast();
  const navigate = useNavigate();
  const { programs, machines, fetchPrograms } = usePrograms();
  const { busy, download, send } = useProgramTransfer(machines);

  // Program yang sedang disusun
  const [activeMachine, setActiveMachine] = useState('');
  const [programNo, setProgramNo] = useState('');
  const [programName, setProgramName] = useState('');
  const [steps, setSteps] = useState(blankSteps);
  const [ready, setReady] = useState(false);
  const [showImport, setShowImport] = useState(false);

  // Machine-specific TYPECONF state
  const [machineFunctions, setMachineFunctions] = useState(typeconfFallback.functions || {});
  const [machineParameters, setMachineParameters] = useState(typeconfFallback.parameters || {});
  const [machineResources, setMachineResources] = useState(typeconfFallback.resources || {});
  const [machineTextChoices, setMachineTextChoices] = useState(typeconfFallback.text_choices || {});
  const [configLoading, setConfigLoading] = useState(false);
  const [usesBaseline, setUsesBaseline] = useState(false);

  // Formula grup mesin
  const [availableFormulas, setAvailableFormulas] = useState([]);
  const [activeMachineGroupName, setActiveMachineGroupName] = useState('');

  // Selection, Popup & Drag/Drop state
  const [selectedCell, setSelectedCell] = useState({ stepIdx: 0, slotId: 1 });
  const [selectedStepIndices, setSelectedStepIndices] = useState([0]);
  const selectionAnchorRef = useRef(0);
  const [copiedSteps, setCopiedSteps] = useState(() => readStepClipboard());
  const [isParamModalOpen, setIsParamModalOpen] = useState(false);
  const [dragPayload, setDragPayload] = useState(null);
  const [hoverTarget, setHoverTarget] = useState(null);

  const selectSingleStep = useCallback((stepIdx, slotId = 1) => {
    setSelectedCell({ stepIdx, slotId });
    setSelectedStepIndices([stepIdx]);
    selectionAnchorRef.current = stepIdx;
  }, []);

  // Palette filter
  const [paletteSlotFilter, setPaletteSlotFilter] = useState('ALL');
  const [paletteSearch, setPaletteSearch] = useState('');

  // Fungsi, resource, dan parameter dari TYPECONF mesin terpilih
  useEffect(() => {
    if (!activeMachine) return undefined;
    let cancelled = false;
    // Tanpa data mesin, pakai daftar acuan; jangan menyisakan fungsi milik mesin sebelumnya
    const applyConfig = (data) => {
      const own = Object.keys(data?.functions || {}).length > 0;
      const pick = (key) => (own && Object.keys(data[key] || {}).length > 0 ? data[key] : typeconfFallback[key] || {});
      setMachineFunctions(pick('functions'));
      setMachineParameters(pick('parameters'));
      setMachineResources(pick('resources'));
      setMachineTextChoices(pick('text_choices'));
      setUsesBaseline(!own || data.config_sources?.has_machine_typeconf === false);
    };
    const loadConfig = async () => {
      setConfigLoading(true);
      try {
        const res = await axios.get(`/api/programs/machine-workspace/${activeMachine}/config`);
        if (cancelled) return;
        applyConfig(res.data);
      } catch (err) {
        if (cancelled) return;
        applyConfig(null);
        toast.error(`Fungsi mesin ${activeMachine} gagal dimuat: ${errorText(err)}`);
      } finally {
        if (!cancelled) setConfigLoading(false);
      }
    };
    loadConfig();
    return () => {
      cancelled = true;
    };
  }, [activeMachine]);

  // Fetch formulas for active machine
  useEffect(() => {
    if (!activeMachine) return undefined;
    let cancelled = false;
    axios
      .get('/api/formulas/', { params: { machine_no: activeMachine } })
      .then((res) => {
        if (cancelled) return;
        setAvailableFormulas(res.data?.formulas || []);
        setActiveMachineGroupName(res.data?.machine_group || '');
      })
      .catch(() => {
        if (!cancelled) setAvailableFormulas([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeMachine]);

  // Ordered rows: Slot 6..2 on top, Slot 1 (main tank) at bottom
  const resourceRows = useMemo(() => getOrderedResourceRows(machineResources), [machineResources]);

  // Palette functions grouped/filtered strictly from typeconf_functions.json
  const paletteFunctions = useMemo(() => {
    const q = paletteSearch.trim().toLowerCase();
    return Object.values(machineFunctions || {})
      .filter((f) => Array.isArray(f.lines) && f.lines.length > 0)
      .filter((f) => {
        if (paletteSlotFilter !== 'ALL') {
          return f.lines.includes(Number(paletteSlotFilter));
        }
        return true;
      })
      .filter((f) => {
        if (!q) return true;
        return (
          String(f.name || '').toLowerCase().includes(q) ||
          String(f.id || '').includes(q)
        );
      })
      .sort((a, b) => {
        const lineA = a.lines?.[0] ?? 99;
        const lineB = b.lines?.[0] ?? 99;
        if (lineA !== lineB) return lineA - lineB;
        return Number(a.id) - Number(b.id);
      });
  }, [machineFunctions, paletteSlotFilter, paletteSearch]);

  // Real-time TYPECONF validation
  const invalidFunctions = useMemo(() => {
    const issues = [];
    (steps || []).forEach((st, idx) => {
      (st.functions || []).forEach((fn) => {
        const fDef = machineFunctions?.[String(fn.function_id)];
        if (!fDef) {
          issues.push({ step_no: st.step_no || idx + 1, function_id: fn.function_id });
        }
      });
    });
    return issues;
  }, [steps, machineFunctions]);

  // Selected step & function for Parameter Popup
  const selectedStep = selectedCell ? steps[selectedCell.stepIdx] : null;
  const selectedFn = useMemo(() => {
    if (!selectedStep || !selectedCell) return null;
    return (selectedStep.functions || []).find((f) => Number(f.column || 1) === Number(selectedCell.slotId)) || null;
  }, [selectedStep, selectedCell]);
  const selectedSlotMeta = useMemo(
    () => resourceRows.find((r) => r.id === Number(selectedCell?.slotId)) || { id: 1, name: 'main tank' },
    [resourceRows, selectedCell]
  );

  const saving = useProgramSaving({
    active: ready,
    programNo,
    programName,
    machineCode: activeMachine,
    steps,
    invalidCount: invalidFunctions.length,
    fetchPrograms,
    onSaved: (saved) => onSaved(saved),
  });

  const showProgram = (p) => {
    setProgramNo(p.programNo);
    setProgramName(p.programName);
    setActiveMachine(p.machineCode);
    setSteps(p.steps);
    selectSingleStep(0, 1);
    setIsParamModalOpen(false);
    setReady(true);
  };
  const onSaved = useProgramSource('grid', {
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
    selectSingleStep(0, 1);
    toast.success(`Langkah dari "${source.program_name}" masuk ke grid. Periksa lalu simpan.`);
  };

  const handleExport = async () => {
    if (!(await saving.ensureSaved())) return;
    try {
      const res = await axios.post(`/api/programs/export-to-machine/${activeMachine}/${Number(programNo)}`);
      toast.success(`${res.data?.filename || 'Berkas .PRG'} disimpan ke folder mesin ${activeMachine}.`);
    } catch (err) {
      toast.error(`Gagal mengekspor: ${errorText(err)}`);
    }
  };

  // Place or replace a function at (stepIdx, slotId)
  const placeFunctionAtCell = (stepIdx, slotId, functionId) => {
    const fDef = machineFunctions?.[String(functionId)];
    if (!fDef) return;
    if (!Array.isArray(fDef.lines) || !fDef.lines.includes(Number(slotId))) {
      toast.error(`Fungsi "${fDef.name}" (ID ${functionId}) tidak diizinkan pada Slot ${slotId}.`);
      return;
    }

    const defaultParams = buildDefaultParams(fDef, machineParameters, machineTextChoices);
    setSteps((prev) => {
      const next = prev.map((st, idx) => {
        if (idx !== stepIdx) return st;
        const funcs = [...(st.functions || [])];
        const existingIdx = funcs.findIndex((f) => Number(f.column || 1) === Number(slotId));
        const newFnObj = {
          function_id: Number(functionId),
          name: fDef.name,
          column: Number(slotId),
          flags: 0,
          params: defaultParams,
          param_formulas: {}
        };
        if (existingIdx >= 0) {
          funcs[existingIdx] = newFnObj;
        } else {
          funcs.push(newFnObj);
        }
        funcs.sort((a, b) => Number(a.column || 1) - Number(b.column || 1));
        return {
          ...st,
          label: Number(slotId) === 1 && !st.label ? fDef.name : st.label,
          functions: funcs
        };
      });
      return reindexSteps(next);
    });
    selectSingleStep(stepIdx, Number(slotId));
    setIsParamModalOpen(true);
  };

  // Append a new step
  // Tambah langkah. Tanpa initialMainFuncId => langkah KOSONG (tanpa fungsi apa pun).
  // Dengan initialMainFuncId (drop dari palet) => langkah berisi fungsi tersebut.
  const handleAddStep = (initialMainFuncId = null, insertIndex = null) => {
    const fDef = initialMainFuncId != null ? machineFunctions?.[String(initialMainFuncId)] : null;
    const newStep = {
      step_no: steps.length + 1,
      label: fDef?.name || '',
      functions: fDef
        ? [
            {
              function_id: Number(fDef.id),
              name: fDef.name,
              column: 1,
              flags: 0,
              params: buildDefaultParams(fDef, machineParameters, machineTextChoices),
              param_formulas: {}
            }
          ]
        : []
    };

    let targetIdx = insertIndex;
    if (targetIdx === null) {
      const lastIsEnd = steps.length > 0 && steps[steps.length - 1]?.functions?.some((f) => Number(f.function_id) === 2);
      targetIdx = lastIsEnd ? steps.length - 1 : steps.length;
    }
    setSteps((prev) => {
      const next = [...prev];
      next.splice(Math.min(targetIdx, next.length), 0, newStep);
      return reindexSteps(next);
    });
    selectSingleStep(targetIdx, 1);
  };

  const handleSelectStepFooter = (stepIdx, event) => {
    if (event?.shiftKey) {
      const anchor = Math.max(0, Math.min(steps.length - 1, selectionAnchorRef.current ?? stepIdx));
      const start = Math.min(anchor, stepIdx);
      const end = Math.max(anchor, stepIdx);
      const range = [];
      for (let i = start; i <= end; i += 1) range.push(i);
      setSelectedStepIndices(range);
      setSelectedCell({ stepIdx, slotId: 1 });
      return;
    }
    if (event?.ctrlKey || event?.metaKey) {
      setSelectedStepIndices((prev) => {
        const exists = prev.includes(stepIdx);
        const next = exists ? prev.filter((i) => i !== stepIdx) : [...prev, stepIdx].sort((a, b) => a - b);
        return next.length > 0 ? next : [stepIdx];
      });
      setSelectedCell({ stepIdx, slotId: 1 });
      selectionAnchorRef.current = stepIdx;
      return;
    }
    selectSingleStep(stepIdx, 1);
  };

  const handleCopySteps = useCallback(() => {
    const indices = (selectedStepIndices.length > 0
      ? selectedStepIndices
      : selectedCell
      ? [selectedCell.stepIdx]
      : []
    ).filter((idx) => idx >= 0 && idx < steps.length);

    if (indices.length === 0) {
      toast.info('Pilih minimal 1 langkah untuk disalin.');
      return;
    }

    const cloned = indices.map((idx) => JSON.parse(JSON.stringify(steps[idx])));
    setCopiedSteps(cloned);
    try {
      localStorage.setItem(STEP_CLIPBOARD_KEY, JSON.stringify(cloned));
    } catch {
      // ignore storage quota errors
    }
    const stepNumbers = indices.map((i) => steps[i]?.step_no || i + 1);
    const labelText =
      stepNumbers.length === 1
        ? `Langkah #${stepNumbers[0]}`
        : `${stepNumbers.length} langkah (#${stepNumbers[0]}–#${stepNumbers[stepNumbers.length - 1]})`;
    toast.success(`${labelText} disalin. Bisa ditempel di program ini, program baru, atau program lain.`);
  }, [selectedStepIndices, selectedCell, steps, toast]);

  const handlePasteSteps = useCallback(() => {
    const sourceList = copiedSteps.length > 0 ? copiedSteps : readStepClipboard();
    if (!sourceList || sourceList.length === 0) {
      toast.info('Clipboard kosong. Salin langkah terlebih dahulu.');
      return;
    }

    const cloned = JSON.parse(JSON.stringify(sourceList));
    const lastIsEnd =
      steps.length > 0 && steps[steps.length - 1]?.functions?.some((f) => Number(f.function_id) === 2);

    let insertIdx;
    if (selectedCell && selectedCell.stepIdx >= 0 && selectedCell.stepIdx < steps.length) {
      if (selectedCell.stepIdx === steps.length - 1 && lastIsEnd) {
        insertIdx = steps.length - 1;
      } else {
        insertIdx = selectedCell.stepIdx + 1;
      }
    } else {
      insertIdx = lastIsEnd ? steps.length - 1 : steps.length;
    }

    setSteps((prev) => {
      const next = [...prev];
      next.splice(Math.min(insertIdx, next.length), 0, ...cloned);
      return reindexSteps(next);
    });

    const newIndices = cloned.map((_, idx) => insertIdx + idx);
    setSelectedStepIndices(newIndices);
    setSelectedCell({ stepIdx: insertIdx, slotId: 1 });
    selectionAnchorRef.current = insertIdx;
    toast.success(`${cloned.length} langkah berhasil ditempel.`);
  }, [copiedSteps, steps, selectedCell, toast]);

  const handleDuplicateStep = (stepIdx) => {
    const indices = (selectedStepIndices.length > 1 && selectedStepIndices.includes(stepIdx)
      ? selectedStepIndices
      : [stepIdx]
    ).filter((idx) => idx >= 0 && idx < steps.length);

    if (indices.length === 0) return;
    const cloned = indices.map((idx) => JSON.parse(JSON.stringify(steps[idx])));
    const insertAt = Math.max(...indices) + 1;

    setSteps((prev) => {
      const next = [...prev];
      next.splice(insertAt, 0, ...cloned);
      return reindexSteps(next);
    });
    const newIndices = cloned.map((_, idx) => insertAt + idx);
    setSelectedStepIndices(newIndices);
    setSelectedCell({ stepIdx: insertAt, slotId: 1 });
    selectionAnchorRef.current = insertAt;
  };

  const handleMoveStep = (stepIdx, delta) => {
    const target = stepIdx + delta;
    if (target < 0 || target >= steps.length) return;
    setSteps((prev) => {
      const next = [...prev];
      const [item] = next.splice(stepIdx, 1);
      next.splice(target, 0, item);
      return reindexSteps(next);
    });
    selectSingleStep(target, selectedCell?.slotId || 1);
  };

  const handleDeleteStep = (stepIdx) => {
    const indicesToDelete = (selectedStepIndices.length > 1 && selectedStepIndices.includes(stepIdx)
      ? selectedStepIndices
      : [stepIdx]
    ).filter((idx) => idx >= 0 && idx < steps.length);

    if (steps.length - indicesToDelete.length < 1) {
      toast.info('Minimal harus ada 1 langkah dalam program.');
      return;
    }
    const delSet = new Set(indicesToDelete);
    const firstDeleted = Math.min(...indicesToDelete);
    setSteps((prev) => reindexSteps(prev.filter((_, i) => !delSet.has(i))));
    selectSingleStep(Math.max(0, firstDeleted - 1), 1);
  };

  useEffect(() => {
    const onKeyDown = (e) => {
      if (isParamModalOpen || showImport || document.querySelector('dialog[open]')) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        handleCopySteps();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
        e.preventDefault();
        handlePasteSteps();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isParamModalOpen, showImport, handleCopySteps, handlePasteSteps]);

  // Parameter Panel handlers
  const handleChangeLabel = (stepIdx, newLabel) => {
    setSteps((prev) => prev.map((st, idx) => (idx === stepIdx ? { ...st, label: newLabel } : st)));
  };

  const handleChangeFunction = (stepIdx, slotId, newFuncId) => {
    placeFunctionAtCell(stepIdx, slotId, newFuncId);
  };

  const handleChangeParam = (stepIdx, slotId, paramIdx, value) => {
    setSteps((prev) =>
      prev.map((st, idx) => {
        if (idx !== stepIdx) return st;
        return {
          ...st,
          functions: (st.functions || []).map((fn) => {
            if (Number(fn.column || 1) !== Number(slotId)) return fn;
            const params = [...(fn.params || [])];
            while (params.length <= paramIdx) params.push(0);
            params[paramIdx] = Number.isNaN(value) ? 0 : value;
            return { ...fn, params };
          })
        };
      })
    );
  };

  const handleBindFormula = (stepIdx, slotId, paramIdx, formulaId, outputKey = null) => {
    setSteps((prev) =>
      prev.map((st, idx) => {
        if (idx !== stepIdx) return st;
        return {
          ...st,
          functions: (st.functions || []).map((fn) => {
            if (Number(fn.column || 1) !== Number(slotId)) return fn;
            const nextFormulas = { ...(fn.param_formulas || {}) };
            if (!formulaId) {
              delete nextFormulas[String(paramIdx)];
            } else {
              const fObj = availableFormulas.find((f) => Number(f.id) === Number(formulaId));
              nextFormulas[String(paramIdx)] = {
                formula_id: Number(formulaId),
                formula_code: fObj?.code || '',
                formula_name: fObj?.name || '',
                ...(outputKey ? { output_key: outputKey } : {})
              };
            }
            return { ...fn, param_formulas: nextFormulas };
          })
        };
      })
    );
  };

  const handleRemoveFunction = (stepIdx, slotId) => {
    if (Number(slotId) === 1) {
      placeFunctionAtCell(stepIdx, 1, 3);
      return;
    }
    setSteps((prev) =>
      prev.map((st, idx) => {
        if (idx !== stepIdx) return st;
        return {
          ...st,
          functions: (st.functions || []).filter((fn) => Number(fn.column || 1) !== Number(slotId))
        };
      })
    );
    setSelectedCell({ stepIdx, slotId: 1 });
  };

  // Drag & Drop handlers
  const handlePaletteDragStart = (e, func) => {
    const payload = {
      source: 'palette',
      functionId: Number(func.id),
      allowedLines: func.lines || []
    };
    setDragPayload(payload);
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData('text/plain', JSON.stringify(payload));
  };

  const handleCellDragStart = (e, stepIdx, slotId, fn) => {
    const fDef = machineFunctions?.[String(fn.function_id)];
    const payload = {
      source: 'cell',
      functionId: Number(fn.function_id),
      allowedLines: fDef?.lines || [Number(slotId)],
      fromStepIdx: stepIdx,
      fromSlotId: Number(slotId)
    };
    setDragPayload(payload);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', JSON.stringify(payload));
  };

  const handleCellDrop = (e, stepIdx, slotId) => {
    e.preventDefault();
    setHoverTarget(null);
    let payload = dragPayload;
    if (!payload) {
      try {
        payload = JSON.parse(e.dataTransfer.getData('text/plain'));
      } catch {
        payload = null;
      }
    }
    if (!payload) return;

    if (!payload.allowedLines.includes(Number(slotId))) {
      toast.error(`Fungsi ID ${payload.functionId} tidak cocok untuk Slot ${slotId}.`);
      setDragPayload(null);
      return;
    }

    if (payload.source === 'palette') {
      placeFunctionAtCell(stepIdx, slotId, payload.functionId);
    } else if (payload.source === 'cell') {
      if (payload.fromStepIdx === stepIdx && payload.fromSlotId === Number(slotId)) {
        setDragPayload(null);
        return;
      }
      setSteps((prev) => {
        const next = prev.map((st) => ({ ...st, functions: [...(st.functions || [])] }));
        const fromFuncs = next[payload.fromStepIdx]?.functions || [];
        const toFuncs = next[stepIdx]?.functions || [];
        const fromIdx = fromFuncs.findIndex((f) => Number(f.column || 1) === Number(payload.fromSlotId));
        if (fromIdx < 0) return prev;
        const movingFn = { ...fromFuncs[fromIdx], column: Number(slotId) };
        const toIdx = toFuncs.findIndex((f) => Number(f.column || 1) === Number(slotId));

        if (toIdx >= 0) {
          const swappedFn = { ...toFuncs[toIdx], column: Number(payload.fromSlotId) };
          fromFuncs[fromIdx] = swappedFn;
          toFuncs[toIdx] = movingFn;
        } else {
          if (Number(payload.fromSlotId) === 1) {
            const nopDef = machineFunctions?.['3'];
            fromFuncs[fromIdx] = {
              function_id: 3,
              name: nopDef?.name || 'No Operation',
              column: 1,
              flags: 0,
              params: [],
              param_formulas: {}
            };
          } else {
            fromFuncs.splice(fromIdx, 1);
          }
          toFuncs.push(movingFn);
          toFuncs.sort((a, b) => Number(a.column || 1) - Number(b.column || 1));
        }
        return reindexSteps(next);
      });
      setSelectedCell({ stepIdx, slotId: Number(slotId) });
    }
    setDragPayload(null);
  };

  const handleDropNewStep = (e) => {
    e.preventDefault();
    setHoverTarget(null);
    let payload = dragPayload;
    if (!payload) {
      try {
        payload = JSON.parse(e.dataTransfer.getData('text/plain'));
      } catch {
        payload = null;
      }
    }
    if (!payload || payload.source !== 'palette') return;
    if (!payload.allowedLines.includes(1)) {
      toast.info('Langkah baru otomatis dibuat dengan fungsi Program Utama (Slot 1). Drop fungsi Slot 2–6 pada kolom langkah yang sudah ada.');
      setDragPayload(null);
      return;
    }
    handleAddStep(payload.functionId, null);
    setDragPayload(null);
  };

  // Save, Compile, Export
  if (!ready) {
    return <p className="py-20 text-center text-sm text-body dark:text-bodydark">Membuka program…</p>;
  }

  return (
    <>
        <div className="flex flex-col gap-3">
          <ProgramHeader
            programNo={programNo}
            onProgramNo={setProgramNo}
            programName={programName}
            onProgramName={setProgramName}
            machines={machines}
            machineCode={activeMachine}
            onMachine={setActiveMachine}
            invalid={invalidFunctions}
            loadingConfig={configLoading}
            usesBaseline={usesBaseline}
            onBack={() => saving.leave(() => navigate('/programs'))}
            onDownload={async () => (await saving.ensureSaved()) && download(Number(programNo), activeMachine)}
            onSend={async () => (await saving.ensureSaved()) && send(Number(programNo), programName, activeMachine)}
            sending={busy === 'send'}
            onSave={saving.save}
            isSaving={saving.isSaving}
            isDirty={saving.isDirty}
          >
            <button type="button" onClick={() => setShowImport(true)} className={TOOL_BUTTON}>
              <Import className="h-3.5 w-3.5" />
              Impor langkah
            </button>
            <button type="button" onClick={handleExport} title="Simpan .PRG ke folder mesin di server" aria-label="Simpan .PRG ke folder mesin di server" className={`${TOOL_BUTTON} w-8 !px-0`}>
              <FolderDown className="h-3.5 w-3.5" />
            </button>
          </ProgramHeader>

          {/* FULL-WIDTH PROPORTIONAL 2D MATRIX GRID */}
          <div className="rounded-xl border border-stroke bg-white dark:border-strokedark dark:bg-boxdark flex flex-col overflow-hidden shadow-xs">
            {/* Step Controls Bar */}
            <div className="px-4 py-2.5 border-b border-stroke dark:border-strokedark bg-gray-50/70 dark:bg-meta-4/30 flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300 flex-wrap">
                <span className="font-extrabold text-black dark:text-white">{steps.length} Langkah</span>
                {selectedStepIndices.length > 1 && (
                  <span className="inline-flex items-center rounded-md bg-primary/10 px-2 py-0.5 text-[11px] font-bold text-primary">
                    {selectedStepIndices.length} langkah dipilih
                  </span>
                )}
                <span>·</span>
                <span>Drag fungsi dari palet bawah ke grid. Shift+Klik di baris LANGKAH untuk pilih blok step.</span>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => handleAddStep()}
                  className="inline-flex items-center gap-1 rounded-lg bg-primary/10 text-primary hover:bg-primary hover:text-white px-2.5 py-1 text-xs font-bold transition"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Tambah Langkah</span>
                </button>
                <button
                  type="button"
                  onClick={handleCopySteps}
                  disabled={selectedStepIndices.length === 0 && !selectedCell}
                  title="Salin langkah/blok terpilih ke clipboard (Ctrl+C) untuk ditempel di program ini, program baru, atau program lain"
                  className="inline-flex items-center gap-1 rounded-lg border border-stroke dark:border-strokedark bg-white dark:bg-boxdark px-2.5 py-1 text-xs font-bold text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-meta-4 disabled:opacity-35 transition"
                >
                  <ClipboardCopy className="w-3.5 h-3.5" />
                  <span>Salin{selectedStepIndices.length > 1 ? ` (${selectedStepIndices.length})` : ''}</span>
                </button>
                <button
                  type="button"
                  onClick={handlePasteSteps}
                  disabled={copiedSteps.length === 0}
                  title={
                    copiedSteps.length > 0
                      ? `Tempel ${copiedSteps.length} langkah dari clipboard (Ctrl+V)`
                      : 'Belum ada langkah yang disalin'
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/40 px-2.5 py-1 text-xs font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 disabled:opacity-35 transition"
                >
                  <ClipboardPaste className="w-3.5 h-3.5" />
                  <span>Tempel{copiedSteps.length > 0 ? ` (${copiedSteps.length})` : ''}</span>
                </button>
                {selectedCell && (
                  <>
                    <button
                      type="button"
                      onClick={() => handleMoveStep(selectedCell.stepIdx, -1)}
                      disabled={selectedCell.stepIdx <= 0}
                      title="Geser Langkah ke Kiri"
                      className="p-1.5 rounded-lg border border-stroke dark:border-strokedark text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-meta-4 disabled:opacity-35"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMoveStep(selectedCell.stepIdx, 1)}
                      disabled={selectedCell.stepIdx >= steps.length - 1}
                      title="Geser Langkah ke Kanan"
                      className="p-1.5 rounded-lg border border-stroke dark:border-strokedark text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-meta-4 disabled:opacity-35"
                    >
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDuplicateStep(selectedCell.stepIdx)}
                      title={selectedStepIndices.length > 1 ? `Duplikasi ${selectedStepIndices.length} Langkah` : 'Duplikasi Langkah'}
                      className="p-1.5 rounded-lg border border-stroke dark:border-strokedark text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-meta-4"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteStep(selectedCell.stepIdx)}
                      title={selectedStepIndices.length > 1 ? `Hapus ${selectedStepIndices.length} Langkah` : 'Hapus Langkah'}
                      className="p-1.5 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* 2D Scrollable Matrix (All 6 rows clearly visible, px-0 so sticky left-0 sits flush at x=0) */}
            <div className="overflow-x-auto py-2 px-0 bg-slate-50/70 dark:bg-[#161618]">
              <table className="border-collapse min-w-full">
                <tbody>
                  {resourceRows.map((row) => {
                    const isAllowedDragRow = dragPayload
                      ? dragPayload.allowedLines.includes(row.id)
                      : false;
                    const isPaletteActive = paletteSlotFilter === String(row.id);

                    return (
                      <tr
                        key={row.id}
                        className={
                          row.isMain
                            ? 'bg-emerald-50/40 dark:bg-emerald-950/15'
                            : 'bg-white/80 dark:bg-boxdark/60'
                        }
                      >
                        {/* Sticky Left Resource Header (100% opaque + z-20 so scrolled cells never bleed through) */}
                        <th
                          scope="row"
                          onClick={() => {
                            setPaletteSlotFilter(String(row.id));
                            setSelectedCell((prev) => ({
                              stepIdx: prev?.stepIdx ?? 0,
                              slotId: row.id
                            }));
                          }}
                          title={
                            isPaletteActive
                              ? `${row.shortName} (S${row.id}) — Klik lagi untuk tampilkan semua fungsi di palet`
                              : `Klik untuk filter Palet Fungsi: ${row.shortName} (S${row.id})`
                          }
                          className={`sticky left-0 z-30 w-44 min-w-[176px] border border-stroke dark:border-strokedark px-2.5 py-2 text-left align-middle shadow-[4px_0_8px_-2px_rgba(0,0,0,0.08)] cursor-pointer select-none transition ${
                            row.isMain
                              ? 'bg-emerald-100 dark:bg-emerald-950 border-t-2 border-t-emerald-500 hover:bg-emerald-200/70 dark:hover:bg-emerald-900/80'
                              : 'bg-slate-100 dark:bg-slate-900 hover:bg-slate-200/80 dark:hover:bg-slate-800'
                          } ${isPaletteActive ? 'ring-2 ring-inset ring-primary' : ''}`}
                        >
                          <div className="flex items-center gap-2">
                            <div className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 shadow-xs ${row.bgColor} ${row.borderColor}`}>
                              {row.icon && <row.icon size={18} weight="duotone" className={row.color} />}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-1">
                                <span
                                  className={`text-[11px] font-extrabold truncate ${
                                    row.isMain
                                      ? 'text-emerald-900 dark:text-emerald-200'
                                      : 'text-gray-800 dark:text-gray-200'
                                  }`}
                                >
                                  {row.shortName}
                                </span>
                                <span className="text-[9px] font-mono font-bold px-1 py-0.5 rounded bg-black/5 dark:bg-white/10 text-gray-600 dark:text-gray-300 shrink-0">
                                  S{row.id}
                                </span>
                              </div>
                              <div
                                className={`text-[9px] font-bold tracking-wider mt-0.5 ${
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
                          const fn = (step.functions || []).find(
                            (f) => Number(f.column || 1) === row.id
                          );
                          const isSelected =
                            selectedCell?.stepIdx === stepIdx &&
                            Number(selectedCell?.slotId) === row.id;
                          const isColInBlock =
                            selectedStepIndices.length > 1 && selectedStepIndices.includes(stepIdx);
                          const isHovered =
                            hoverTarget &&
                            hoverTarget !== 'NEW_STEP' &&
                            hoverTarget.stepIdx === stepIdx &&
                            Number(hoverTarget.slotId) === row.id;

                          const fDef = fn ? machineFunctions?.[String(fn.function_id)] : null;
                          const meta = fn ? getFunctionIconMeta(fn.function_id, fDef) : null;
                          const Icon = meta?.icon;
                          const paramBadge = fn
                            ? getCompactParamBadge(fn, fDef, machineParameters, machineTextChoices)
                            : '';

                          return (
                            <td
                              key={`${row.id}-${stepIdx}`}
                              onDragOver={(e) => {
                                if (isAllowedDragRow) {
                                  e.preventDefault();
                                  setHoverTarget({ stepIdx, slotId: row.id });
                                }
                              }}
                              onDragLeave={() => {
                                if (
                                  hoverTarget &&
                                  hoverTarget !== 'NEW_STEP' &&
                                  hoverTarget.stepIdx === stepIdx &&
                                  hoverTarget.slotId === row.id
                                ) {
                                  setHoverTarget(null);
                                }
                              }}
                              onDrop={(e) => handleCellDrop(e, stepIdx, row.id)}
                              onClick={(e) => {
                                if (e.shiftKey || e.ctrlKey || e.metaKey) {
                                  handleSelectStepFooter(stepIdx, e);
                                  return;
                                }
                                selectSingleStep(stepIdx, row.id);
                                // Palet fungsi di bawah menyesuaikan baris (slot) yang diklik
                                setPaletteSlotFilter(String(row.id));
                                if (fn) {
                                  setIsParamModalOpen(true);
                                }
                              }}
                              className={`w-[104px] min-w-[104px] h-[72px] border border-stroke dark:border-strokedark p-1 align-middle text-center cursor-pointer transition ${
                                row.isMain ? 'border-t-2 border-t-emerald-500/70' : ''
                              } ${
                                isSelected
                                  ? 'ring-2 ring-inset ring-primary bg-primary/5 dark:bg-primary/15'
                                  : isHovered
                                  ? 'ring-2 ring-inset ring-emerald-500 bg-emerald-50 dark:bg-emerald-950/40'
                                  : isColInBlock
                                  ? 'bg-primary/5 dark:bg-primary/10'
                                  : isAllowedDragRow
                                  ? 'bg-sky-50/50 dark:bg-sky-950/20'
                                  : 'hover:bg-gray-100/70 dark:hover:bg-meta-4/30'
                              }`}
                            >
                              {fn ? (
                                <div
                                  draggable
                                  onDragStart={(e) => handleCellDragStart(e, stepIdx, row.id, fn)}
                                  title={`${meta.name} (ID ${fn.function_id}) — Klik untuk parameter`}
                                  className={`h-full w-full rounded-lg border px-1.5 py-1 flex flex-col items-center justify-between shadow-xs select-none ${meta.bgColor} ${meta.borderColor}`}
                                >
                                  <div className="w-full flex items-center justify-between gap-0.5">
                                    <span className="text-[8px] font-mono font-bold text-gray-500 dark:text-gray-400">
                                      {fn.function_id}
                                    </span>
                                    {meta.badge ? (
                                      <span className={`text-[7px] font-extrabold px-1 rounded bg-white/80 dark:bg-black/35 ${meta.color}`}>
                                        {meta.badge}
                                      </span>
                                    ) : (
                                      <GripVertical className="w-2.5 h-2.5 opacity-35 dark:text-gray-300" />
                                    )}
                                  </div>
                                  <div className="flex items-center justify-center">
                                    <Icon size={20} weight="duotone" className={meta.color} />
                                  </div>
                                  <div className="w-full">
                                    <div className="text-[10px] font-extrabold leading-tight truncate text-gray-800 dark:text-gray-100">
                                      {meta.short}
                                    </div>
                                    {paramBadge && (
                                      <div className={`text-[9px] font-bold truncate leading-tight ${meta.color}`}>
                                        {paramBadge}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              ) : (
                                <div className="h-full w-full flex items-center justify-center">
                                  {isAllowedDragRow ? (
                                    <span className="text-[9px] font-bold text-sky-600 dark:text-sky-400 border border-dashed border-sky-400 rounded px-1.5 py-0.5">
                                      Drop
                                    </span>
                                  ) : (
                                    <span className="w-1.5 h-1.5 rounded-full bg-gray-200 dark:bg-strokedark" />
                                  )}
                                </div>
                              )}
                            </td>
                          );
                        })}

                        {/* Drop column to add a new step (on Slot 1) */}
                        <td
                          onDragOver={(e) => {
                            if (row.isMain && dragPayload?.allowedLines?.includes(1)) {
                              e.preventDefault();
                              setHoverTarget('NEW_STEP');
                            }
                          }}
                          onDragLeave={() => {
                            if (hoverTarget === 'NEW_STEP') setHoverTarget(null);
                          }}
                          onDrop={(e) => {
                            if (row.isMain) handleDropNewStep(e);
                          }}
                          onClick={() => {
                            if (row.isMain) handleAddStep();
                          }}
                          className={`w-[88px] min-w-[88px] border border-dashed border-stroke dark:border-strokedark p-1 text-center align-middle transition ${
                            row.isMain
                              ? hoverTarget === 'NEW_STEP'
                                ? 'bg-emerald-100 dark:bg-emerald-950/50 border-emerald-500 cursor-pointer'
                                : 'bg-gray-50/80 dark:bg-meta-4/20 hover:bg-primary/5 cursor-pointer'
                              : 'bg-transparent opacity-30'
                          }`}
                        >
                          {row.isMain && (
                            <div className="flex flex-col items-center justify-center gap-1 text-gray-500 dark:text-gray-400">
                              <Plus className="w-4 h-4 text-primary" />
                              <span className="text-[9px] font-bold leading-tight">Langkah Baru</span>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}

                  {/* Step Number Footer Row */}
                  <tr>
                    <th className="sticky left-0 z-30 border border-stroke dark:border-strokedark bg-slate-200 dark:bg-slate-800 px-2.5 py-1.5 text-[10px] font-extrabold text-gray-700 dark:text-gray-200 text-left shadow-[4px_0_8px_-2px_rgba(0,0,0,0.08)]">
                      <div>LANGKAH / STEP</div>
                      <div className="text-[8px] font-medium text-gray-500 dark:text-gray-400">
                        Shift+Klik: pilih blok
                      </div>
                    </th>
                    {steps.map((step, stepIdx) => {
                      const isPrimaryCol = selectedCell?.stepIdx === stepIdx;
                      const isInBlock = selectedStepIndices.includes(stepIdx);
                      return (
                        <th
                          key={`step-footer-${stepIdx}`}
                          onClick={(e) => handleSelectStepFooter(stepIdx, e)}
                          title="Klik: pilih 1 langkah | Shift+Klik: pilih blok langkah | Ctrl+Klik: tambah/lepas pilihan"
                          className={`border border-stroke dark:border-strokedark px-1.5 py-1.5 text-center cursor-pointer select-none transition ${
                            isPrimaryCol
                              ? 'bg-primary text-white'
                              : isInBlock
                              ? 'bg-primary/80 text-white'
                              : 'bg-gray-100 dark:bg-slate-900 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-meta-4'
                          }`}
                        >
                          <div className="text-[11px] font-extrabold leading-none">{step.step_no || stepIdx + 1}</div>
                          <div
                            className={`text-[9px] truncate max-w-[96px] mx-auto mt-0.5 ${
                              isPrimaryCol || isInBlock ? 'text-white/90' : 'text-gray-500 dark:text-gray-400'
                            }`}
                            title={step.label}
                          >
                            {step.label || '-'}
                          </div>
                        </th>
                      );
                    })}
                    <th className="border border-stroke dark:border-strokedark bg-gray-100 dark:bg-slate-900 text-[10px] text-gray-400 px-1">
                      +
                    </th>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* BOTTOM: DRAG & DROP FUNCTION PALETTE */}
          <div className="rounded-xl border border-stroke bg-white dark:border-strokedark dark:bg-boxdark p-3 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-xs font-extrabold text-black dark:text-white mr-1">
                  Palet Fungsi ({paletteFunctions.length}):
                </span>
                {[
                  { key: 'ALL', label: 'Semua' },
                  { key: '1', label: 'Main Tank (Utama)' },
                  { key: '2', label: 'Pump' },
                  { key: '3', label: 'Winch' },
                  { key: '4', label: 'AT1' },
                  { key: '5', label: 'AT2' },
                  { key: '6', label: 'ST1' }
                ].map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setPaletteSlotFilter(tab.key)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition ${
                      paletteSlotFilter === tab.key
                        ? 'bg-primary text-white shadow-xs'
                        : 'bg-gray-100 dark:bg-meta-4 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-meta-4/80'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="relative w-60">
                <Search className="w-3.5 h-3.5 text-gray-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={paletteSearch}
                  onChange={(e) => setPaletteSearch(e.target.value)}
                  placeholder="Cari fungsi atau ID..."
                  className="w-full rounded-lg border border-stroke dark:border-strokedark bg-gray-50 dark:bg-slate-900 pl-8 pr-2.5 py-1.5 text-xs text-black dark:text-white outline-none focus:border-primary"
                />
              </div>
            </div>

            <div className="flex items-stretch gap-2 overflow-x-auto pb-1.5">
              {paletteFunctions.map((func) => {
                const meta = getFunctionIconMeta(func.id, func);
                const Icon = meta.icon;
                const slotLabel = (func.lines || []).map((l) => `S${l}`).join(',');

                return (
                  <div
                    key={func.id}
                    draggable
                    onDragStart={(e) => handlePaletteDragStart(e, func)}
                    onDragEnd={() => {
                      setDragPayload(null);
                      setHoverTarget(null);
                    }}
                    onClick={() => {
                      if (selectedCell && (func.lines || []).includes(Number(selectedCell.slotId))) {
                        placeFunctionAtCell(selectedCell.stepIdx, selectedCell.slotId, func.id);
                      } else if ((func.lines || []).includes(1)) {
                        handleAddStep(func.id);
                      } else {
                        toast.info(`Drag "${func.name}" ke baris Slot ${slotLabel} pada grid.`);
                      }
                    }}
                    title={`${func.name} (ID ${func.id}) · Slot ${slotLabel} — Drag ke grid atau klik`}
                    className={`shrink-0 w-[108px] rounded-lg border p-2 cursor-grab active:cursor-grabbing hover:scale-[1.03] transition flex flex-col items-center justify-between gap-1.5 select-none ${meta.bgColor} ${meta.borderColor}`}
                  >
                    <div className="w-full flex items-center justify-between text-[9px] font-mono font-bold text-gray-500 dark:text-gray-400">
                      <span>#{func.id}</span>
                      {meta.badge ? (
                        <span className={`px-1 rounded text-[8px] font-extrabold bg-white/85 dark:bg-black/35 ${meta.color}`}>
                          {meta.badge}
                        </span>
                      ) : (
                        <span className="px-1 rounded bg-black/10 dark:bg-white/15">{slotLabel}</span>
                      )}
                    </div>
                    <div className="flex items-center justify-center">
                      <Icon size={24} weight="duotone" className={meta.color} />
                    </div>
                    <div className="text-[10px] font-bold text-center leading-tight line-clamp-2 w-full text-gray-800 dark:text-gray-100">
                      {func.name}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* POPUP MODAL: PARAMETER INSPECTOR */}
          <MatrixParameterPanel
            isOpen={isParamModalOpen}
            step={selectedStep}
            stepIdx={selectedCell?.stepIdx ?? 0}
            slotId={selectedSlotMeta.id}
            slotName={selectedSlotMeta.name}
            fn={selectedFn}
            machineFunctions={machineFunctions}
            machineParameters={machineParameters}
            machineTextChoices={machineTextChoices}
            availableFormulas={availableFormulas}
            activeMachineGroupName={activeMachineGroupName}
            onChangeLabel={handleChangeLabel}
            onChangeFunction={handleChangeFunction}
            onChangeParam={handleChangeParam}
            onBindFormula={handleBindFormula}
            onRemoveFunction={handleRemoveFunction}
            onClose={() => setIsParamModalOpen(false)}
            onInfoToast={(msg) => toast.info(msg)}
          />
        </div>
      {showImport && (
        <ImportProgramModal
          programs={programs}
          machines={machines}
          machineCode={activeMachine}
          excludeKey={programKey(activeMachine, programNo)}
          onImport={handleImport}
          onClose={() => setShowImport(false)}
        />
      )}
    </>
  );
}
