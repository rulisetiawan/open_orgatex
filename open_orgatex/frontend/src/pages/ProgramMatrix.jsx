import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import axios from 'axios';
import { Plus, Search, Copy, Trash2, ArrowLeft, ArrowRight, ClipboardCopy, ClipboardPaste, Eraser, FolderDown, Import, Undo2 } from 'lucide-react';
import typeconfFallback from '../data/typeconf_da02_da03.json';
import { useToast } from '../context/ToastContext';
import MatrixParameterPanel from '../components/Programs/MatrixParameterPanel';
import ProgramHeader, { TOOL_BUTTON } from '../components/Programs/ProgramHeader';
import ImportProgramModal from '../components/Programs/ImportProgramModal';
import { usePrograms } from '../hooks/usePrograms';
import { useProgramSaving } from '../hooks/useProgramSaving';
import { useProgramSource } from '../hooks/useProgramSource';
import { useProgramTransfer } from '../hooks/useProgramTransfer';
import { clearCells, copyCells, insertSteps, isEdgeStep, moveSteps, pasteCells, shiftCells } from '../utils/programBlocks';
import { appendSteps, blankSteps, errorText, programKey, reindexSteps } from '../utils/programs';
import FunctionIcon from '../components/Programs/FunctionIcon';
import Segmented from '../components/UI/Segmented';
import {
  FUNCTION_GROUPS,
  getFunctionIconMeta,
  buildDefaultParams,
  getCompactParamBadge,
  getOrderedResourceRows
} from '../utils/typeconfIcons';

const STEP_CLIPBOARD_KEY = 'orgatex_matrix_step_clipboard_v1';

/** { kind: 'steps', steps } atau { kind: 'cells', width, cells }. Format lama berupa daftar langkah. */
function readClipboard() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STEP_CLIPBOARD_KEY) || 'null');
    if (Array.isArray(parsed)) return parsed.length > 0 ? { kind: 'steps', steps: parsed } : null;
    return parsed?.kind ? parsed : null;
  } catch {
    return null;
  }
}

const clipSize = (clip) => (clip?.kind === 'cells' ? clip.cells.length : clip?.steps?.length || 0);

export default function ProgramMatrix() {
  const { toast } = useToast();
  const navigate = useNavigate();
  // Terisi bila dibuka dari halaman program batch
  const { state: origin } = useLocation();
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
  const [clipboard, setClipboard] = useState(readClipboard);
  // Blok kotak { a, b }: dua sudut berisi { stepIdx, slotId }. null = yang dipilih langkah utuh.
  const [cellBlock, setCellBlock] = useState(null);
  const selectingRef = useRef(null);
  const [isParamModalOpen, setIsParamModalOpen] = useState(false);
  const [dragPayload, setDragPayload] = useState(null);
  const [hoverTarget, setHoverTarget] = useState(null);

  const selectSingleStep = useCallback((stepIdx, slotId = 1) => {
    setSelectedCell({ stepIdx, slotId });
    setSelectedStepIndices([stepIdx]);
    setCellBlock(null);
    selectionAnchorRef.current = stepIdx;
  }, []);

  const selectCells = useCallback((a, b = a) => {
    setSelectedCell(a);
    setSelectedStepIndices([a.stepIdx]);
    setCellBlock({ a, b });
    selectionAnchorRef.current = a.stepIdx;
  }, []);

  const selectSteps = useCallback((indices) => {
    if (indices.length === 0) return;
    setSelectedStepIndices(indices);
    setSelectedCell({ stepIdx: indices[0], slotId: 1 });
    setCellBlock(null);
    selectionAnchorRef.current = indices[0];
  }, []);

  // Riwayat untuk Urungkan (Ctrl+Z)
  const historyRef = useRef([]);
  const lastStepsRef = useRef(steps);
  const skipHistoryRef = useRef(false);
  const [canUndo, setCanUndo] = useState(false);
  useEffect(() => {
    if (lastStepsRef.current === steps) return;
    if (!skipHistoryRef.current) historyRef.current = [...historyRef.current, lastStepsRef.current].slice(-50);
    skipHistoryRef.current = false;
    lastStepsRef.current = steps;
    setCanUndo(historyRef.current.length > 0);
  }, [steps]);

  const handleUndo = useCallback(() => {
    const previous = historyRef.current.pop();
    if (!previous) return;
    skipHistoryRef.current = true;
    setSteps(previous);
    selectSingleStep(Math.min(selectionAnchorRef.current, previous.length - 1), 1);
  }, [selectSingleStep]);

  useEffect(() => {
    const stop = () => {
      selectingRef.current = null;
    };
    window.addEventListener('mouseup', stop);
    return () => window.removeEventListener('mouseup', stop);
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

  // Blok kotak terpilih: rentang langkah dan slot yang tercakup
  const cellRect = useMemo(() => {
    if (!cellBlock) return null;
    const { a, b } = cellBlock;
    const rows = [a, b].map((c) => resourceRows.findIndex((r) => r.id === Number(c.slotId)));
    return {
      from: Math.min(a.stepIdx, b.stepIdx),
      to: Math.max(a.stepIdx, b.stepIdx),
      slots: resourceRows.slice(Math.min(...rows), Math.max(...rows) + 1).map((r) => r.id)
    };
  }, [cellBlock, resourceRows]);
  const isMultiCell = Boolean(cellRect && (cellRect.to > cellRect.from || cellRect.slots.length > 1));
  const inRect = (stepIdx, slotId) =>
    Boolean(cellRect && stepIdx >= cellRect.from && stepIdx <= cellRect.to && cellRect.slots.includes(slotId));

  const pasteOptions = useMemo(
    () => ({
      isAllowed: (id, slot) => {
        const def = machineFunctions?.[String(id)];
        return Boolean(def) && (def.lines || []).includes(Number(slot));
      },
      nopName: machineFunctions?.['3']?.name
    }),
    [machineFunctions]
  );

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
    historyRef.current = [];
    skipHistoryRef.current = true;
    setSteps(p.steps);
    selectSingleStep(Math.min(origin?.stepIdx || 0, p.steps.length - 1), 1);
    setIsParamModalOpen(false);
    setReady(true);
  };
  // Langkah yang tadi dibuka di halaman batch bisa jauh di kanan
  useEffect(() => {
    if (ready && origin?.stepIdx) {
      document.querySelector(`[data-step-head="${origin.stepIdx}"]`)?.scrollIntoView({ block: 'nearest', inline: 'center' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);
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
      setCellBlock(null);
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
      setCellBlock(null);
      selectionAnchorRef.current = stepIdx;
      return;
    }
    selectSingleStep(stepIdx, 1);
  };

  const reportCells = useCallback((verb, r) => {
    if (r.placed === 0) {
      toast.error('Tidak ada yang ditempel: fungsinya tidak tersedia di mesin ini, atau tujuannya Program Start.');
      return;
    }
    const notes = [
      r.replaced > 0 && `${r.replaced} fungsi lama diganti`,
      r.added > 0 && `${r.added} langkah baru ditambahkan`,
      r.skipped > 0 && `${r.skipped} dilewati karena tidak bisa dipasang di sana`
    ].filter(Boolean);
    toast[r.skipped > 0 ? 'info' : 'success'](`${r.placed} fungsi ${verb}${notes.length > 0 ? `, ${notes.join(', ')}` : ''}.`);
  }, [toast]);

  const handleCopy = useCallback(() => {
    const clip = cellRect
      ? copyCells(steps, cellRect)
      : { kind: 'steps', steps: selectedStepIndices.filter((i) => steps[i]).map((i) => JSON.parse(JSON.stringify(steps[i]))) };
    if (clipSize(clip) === 0) {
      toast.info('Belum ada fungsi yang bisa disalin di bagian yang dipilih.');
      return;
    }
    setClipboard(clip);
    try {
      localStorage.setItem(STEP_CLIPBOARD_KEY, JSON.stringify(clip));
    } catch {
      // tetap bisa ditempel di halaman ini
    }
    toast.success(
      clip.kind === 'cells'
        ? `${clip.cells.length} fungsi disalin. Pilih langkah tujuan lalu Ctrl+V.`
        : `${clip.steps.length} langkah disalin. Pilih langkah tujuan lalu Ctrl+V, bisa juga di program lain.`
    );
  }, [cellRect, selectedStepIndices, steps, toast]);

  const handlePaste = useCallback(() => {
    const clip = readClipboard() || clipboard;
    if (clipSize(clip) === 0) {
      toast.info('Belum ada yang disalin.');
      return;
    }
    const target = cellRect
      ? Array.from({ length: cellRect.to - cellRect.from + 1 }, (_, i) => cellRect.from + i)
      : selectedStepIndices;

    if (clip.kind === 'steps') {
      const r = insertSteps(steps, clip.steps, Math.max(...target) + 1);
      if (r.indices.length === 0) {
        toast.info('Program Start dan Program End sudah ada di program ini.');
        return;
      }
      setSteps(r.steps);
      selectSteps(r.indices);
      toast.success(`${r.indices.length} langkah ditempel.`);
      return;
    }

    // Tujuan lebih lebar dari salinan: ulangi sampai penuh, seperti di Excel
    const starts = clip.width === 1 ? target : target.filter((_, i) => i % clip.width === 0 && (i === 0 || i + clip.width <= target.length));
    const total = { placed: 0, replaced: 0, skipped: 0, added: 0 };
    let next = steps;
    let from = null;
    let to = 0;
    starts.forEach((at) => {
      const r = pasteCells(next, clip, at, pasteOptions);
      next = r.steps;
      from = from ?? r.from;
      to = r.to;
      Object.keys(total).forEach((k) => {
        total[k] += r[k];
      });
    });
    reportCells('ditempel', total);
    if (total.placed === 0) return;
    setSteps(next);
    const slots = resourceRows.map((r) => r.id).filter((id) => clip.cells.some((c) => Number(c.fn.column || 1) === id));
    selectCells({ stepIdx: from, slotId: slots[0] }, { stepIdx: to, slotId: slots[slots.length - 1] });
  }, [clipboard, cellRect, selectedStepIndices, steps, pasteOptions, reportCells, resourceRows, selectCells, selectSteps, toast]);

  const handleClearCells = useCallback(() => {
    if (!cellRect) return;
    const r = clearCells(steps, cellRect, pasteOptions.nopName);
    if (r.cleared === 0) return;
    setSteps(r.steps);
    toast.success(`${r.cleared} fungsi dikosongkan. Ctrl+Z untuk membatalkan.`);
  }, [cellRect, steps, pasteOptions, toast]);

  const handleDuplicateStep = () => {
    const r = insertSteps(steps, selectedStepIndices.map((i) => steps[i]).filter(Boolean), Math.max(...selectedStepIndices) + 1);
    if (r.indices.length === 0) {
      toast.info('Program Start dan Program End tidak bisa diduplikasi.');
      return;
    }
    setSteps(r.steps);
    selectSteps(r.indices);
  };

  const applyMoveSteps = (indices, at) => {
    const r = moveSteps(steps, indices, at);
    if (r.indices.length === 0) {
      toast.info('Program Start dan Program End tidak bisa dipindah.');
      return;
    }
    setSteps(r.steps);
    selectSteps(r.indices);
  };

  const handleMoveStep = (delta) =>
    applyMoveSteps(selectedStepIndices, delta < 0 ? Math.min(...selectedStepIndices) - 1 : Math.max(...selectedStepIndices) + 2);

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
        handleCopy();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
        e.preventDefault();
        handlePaste();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleUndo();
      } else if (e.key === 'Delete' && cellRect) {
        e.preventDefault();
        handleClearCells();
      } else if (e.key === 'Escape') {
        selectSingleStep(selectionAnchorRef.current, 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isParamModalOpen, showImport, handleCopy, handlePaste, handleUndo, handleClearCells, cellRect, selectSingleStep]);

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

  const startDrag = (e, payload) => {
    setDragPayload(payload);
    e.dataTransfer.effectAllowed = 'copyMove';
    e.dataTransfer.setData('text/plain', JSON.stringify(payload));
  };
  const endDrag = () => {
    setDragPayload(null);
    setHoverTarget(null);
  };
  const wantsCopy = (e) => e.ctrlKey || e.metaKey || e.altKey;

  // Celah tujuan langkah: sebelum atau sesudah kolom, menurut posisi kursor
  const insertIndexAt = (e, stepIdx) => {
    const box = e.currentTarget.getBoundingClientRect();
    return e.clientX > box.left + box.width / 2 ? stepIdx + 1 : stepIdx;
  };
  const overSteps = (e, stepIdx) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = wantsCopy(e) ? 'copy' : 'move';
    const insertAt = stepIdx == null ? steps.length : insertIndexAt(e, stepIdx);
    setHoverTarget((prev) => (prev?.insertAt === insertAt ? prev : { insertAt }));
  };
  const dropSteps = (e, stepIdx) => {
    e.preventDefault();
    const at = stepIdx == null ? steps.length : insertIndexAt(e, stepIdx);
    if (wantsCopy(e)) {
      const r = insertSteps(steps, dragPayload.indices.map((i) => steps[i]), at);
      setSteps(r.steps);
      selectSteps(r.indices);
    } else {
      applyMoveSteps(dragPayload.indices, at);
    }
    endDrag();
  };

  const handleCellDragStart = (e, stepIdx, slotId, fn) => {
    if (isMultiCell && inRect(stepIdx, slotId)) {
      startDrag(e, { source: 'block', rect: cellRect, grabIdx: stepIdx, allowedLines: [] });
      return;
    }
    const fDef = machineFunctions?.[String(fn.function_id)];
    const payload = {
      source: 'cell',
      functionId: Number(fn.function_id),
      allowedLines: fDef?.lines || [Number(slotId)],
      fromStepIdx: stepIdx,
      fromSlotId: Number(slotId)
    };
    startDrag(e, payload);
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

    if (payload.source === 'steps') {
      dropSteps(e, stepIdx);
      return;
    }
    if (payload.source === 'block') {
      const delta = Math.max(-payload.rect.from, stepIdx - payload.grabIdx);
      endDrag();
      if (delta === 0) return;
      const copy = wantsCopy(e);
      const r = shiftCells(steps, payload.rect, delta, { copy, ...pasteOptions });
      if (!copy && r.skipped > 0) {
        toast.error('Blok tidak dipindah: sebagian fungsinya tidak bisa dipasang di sana.');
        return;
      }
      reportCells(copy ? 'disalin' : 'dipindah', r);
      if (r.placed === 0) return;
      setSteps(r.steps);
      const { slots } = payload.rect;
      selectCells({ stepIdx: r.from, slotId: slots[0] }, { stepIdx: r.to, slotId: slots[slots.length - 1] });
      return;
    }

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
      const copying = wantsCopy(e);
      setSteps((prev) => {
        const next = prev.map((st) => ({ ...st, functions: [...(st.functions || [])] }));
        const fromFuncs = next[payload.fromStepIdx]?.functions || [];
        const toFuncs = next[stepIdx]?.functions || [];
        const fromIdx = fromFuncs.findIndex((f) => Number(f.column || 1) === Number(payload.fromSlotId));
        if (fromIdx < 0) return prev;
        const movingFn = { ...JSON.parse(JSON.stringify(fromFuncs[fromIdx])), column: Number(slotId) };
        if (copying) {
          next[stepIdx].functions = [...toFuncs.filter((f) => Number(f.column || 1) !== Number(slotId)), movingFn]
            .sort((a, b) => Number(a.column || 1) - Number(b.column || 1));
          return reindexSteps(next);
        }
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
      selectCells({ stepIdx, slotId: Number(slotId) });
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
            onBack={() => saving.leave(() => (origin?.from ? navigate(origin.from, { state: origin.fromState }) : navigate('/programs')))}
            backLabel={origin?.from ? `Kembali ke batch ${origin.batchNo || ''}`.trim() : undefined}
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
          {origin?.from && (
            <p className="px-1 text-xs text-body dark:text-bodydark">
              Dibuka dari batch {origin.batchNo || '-'}. Perubahan berlaku untuk semua batch yang memakai program ini, dan baru dipakai mesin setelah dikirim ulang.
            </p>
          )}

          {/* FULL-WIDTH PROPORTIONAL 2D MATRIX GRID */}
          <div className="rounded-xl border border-stroke bg-white dark:border-strokedark dark:bg-boxdark flex flex-col overflow-hidden shadow-xs">
            {/* Step Controls Bar */}
            <div className="px-4 py-2.5 border-b border-stroke dark:border-strokedark bg-gray-50/70 dark:bg-meta-4/30 flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300 flex-wrap">
                <span className="font-extrabold text-black dark:text-white">{steps.length} Langkah</span>
                {(isMultiCell || selectedStepIndices.length > 1) && (
                  <span className="inline-flex items-center rounded-md bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                    {isMultiCell
                      ? `${cellRect.to - cellRect.from + 1} langkah × ${cellRect.slots.length} slot dipilih`
                      : `${selectedStepIndices.length} langkah dipilih`}
                  </span>
                )}
                <span className="text-body dark:text-bodydark">
                  {isMultiCell || selectedStepIndices.length > 1
                    ? 'Seret blok untuk memindah, Ctrl+seret untuk menyalin.'
                    : 'Klik untuk memilih, klik lagi untuk parameter. Seret di kotak kosong, di nomor langkah, atau Shift+klik untuk memblok.'}
                </span>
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
                  onClick={handleCopy}
                  disabled={selectedStepIndices.length === 0 && !selectedCell}
                  title={`Salin ${cellRect ? 'fungsi' : 'langkah'} terpilih (Ctrl+C)`}
                  className="inline-flex items-center gap-1 rounded-lg border border-stroke dark:border-strokedark bg-white dark:bg-boxdark px-2.5 py-1 text-xs font-bold text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-meta-4 disabled:opacity-35 transition"
                >
                  <ClipboardCopy className="w-3.5 h-3.5" />
                  <span>Salin {cellRect ? 'fungsi' : 'langkah'}</span>
                </button>
                <button
                  type="button"
                  onClick={handlePaste}
                  disabled={clipSize(clipboard) === 0}
                  title={clipboard?.kind === 'cells' ? 'Tempel di langkah terpilih, pada slot yang sama (Ctrl+V)' : 'Tempel setelah langkah terpilih (Ctrl+V)'}
                  className="inline-flex items-center gap-1 rounded-lg border border-stroke dark:border-strokedark bg-white dark:bg-boxdark px-2.5 py-1 text-xs font-bold text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-meta-4 disabled:opacity-35 transition"
                >
                  <ClipboardPaste className="w-3.5 h-3.5" />
                  <span>Tempel{clipSize(clipboard) > 0 ? ` (${clipSize(clipboard)})` : ''}</span>
                </button>
                <button
                  type="button"
                  onClick={handleUndo}
                  disabled={!canUndo}
                  title="Urungkan (Ctrl+Z)"
                  aria-label="Urungkan"
                  className="p-1.5 rounded-lg border border-stroke dark:border-strokedark text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-meta-4 disabled:opacity-35"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                </button>
                {cellRect && (
                  <button
                    type="button"
                    onClick={handleClearCells}
                    title="Kosongkan fungsi terpilih (Delete)"
                    aria-label="Kosongkan fungsi terpilih"
                    className="p-1.5 rounded-lg border border-stroke dark:border-strokedark text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-meta-4"
                  >
                    <Eraser className="w-3.5 h-3.5" />
                  </button>
                )}
                {selectedCell && !isMultiCell && (
                  <>
                    <button
                      type="button"
                      onClick={() => handleMoveStep(-1)}
                      disabled={Math.min(...selectedStepIndices) <= 0}
                      title="Geser Langkah ke Kiri"
                      className="p-1.5 rounded-lg border border-stroke dark:border-strokedark text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-meta-4 disabled:opacity-35"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMoveStep(1)}
                      disabled={Math.max(...selectedStepIndices) >= steps.length - 1}
                      title="Geser Langkah ke Kanan"
                      className="p-1.5 rounded-lg border border-stroke dark:border-strokedark text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-meta-4 disabled:opacity-35"
                    >
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={handleDuplicateStep}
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
                            ? 'bg-blue-50/60 dark:bg-blue-950/20'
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
                              ? 'bg-blue-50 dark:bg-blue-950 border-t-2 border-t-primary/60 hover:bg-blue-100 dark:hover:bg-blue-900'
                              : 'bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800'
                          } ${isPaletteActive ? 'ring-2 ring-inset ring-primary' : ''}`}
                        >
                          <div className="flex items-center gap-2.5">
                            <row.icon
                              size={20}
                              weight="duotone"
                              className={`shrink-0 ${row.isMain ? 'text-primary' : 'text-slate-500 dark:text-slate-400'}`}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-1">
                                <span className="truncate text-xs font-medium text-black dark:text-white">{row.shortName}</span>
                                <span className="shrink-0 text-[10px] font-normal tabular-nums text-body dark:text-bodydark">S{row.id}</span>
                              </div>
                              <div className={`text-[10px] font-normal ${row.isMain ? 'text-primary dark:text-blue-300' : 'text-body dark:text-bodydark'}`}>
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
                            !cellRect && selectedStepIndices.length > 1 && selectedStepIndices.includes(stepIdx);
                          const isInCells = isMultiCell && inRect(stepIdx, row.id);
                          // Bayangan tujuan saat blok diseret
                          const isBlockPreview =
                            dragPayload?.source === 'block' &&
                            hoverTarget?.stepIdx != null &&
                            dragPayload.rect.slots.includes(row.id) &&
                            stepIdx - Math.max(0, dragPayload.rect.from + hoverTarget.stepIdx - dragPayload.grabIdx) >= 0 &&
                            stepIdx - Math.max(0, dragPayload.rect.from + hoverTarget.stepIdx - dragPayload.grabIdx) <=
                              dragPayload.rect.to - dragPayload.rect.from;
                          const isHovered =
                            dragPayload?.source !== 'block' &&
                            hoverTarget?.stepIdx === stepIdx &&
                            Number(hoverTarget.slotId) === row.id;

                          const fDef = fn ? machineFunctions?.[String(fn.function_id)] : null;
                          const meta = fn ? getFunctionIconMeta(fn.function_id, fDef) : null;
                          const paramBadge = fn
                            ? getCompactParamBadge(fn, fDef, machineParameters, machineTextChoices)
                            : '';

                          return (
                            <td
                              key={`${row.id}-${stepIdx}`}
                              data-step={stepIdx}
                              data-slot={row.id}
                              onMouseDown={(e) => {
                                if (e.button !== 0 || e.ctrlKey || e.metaKey) return;
                                const here = { stepIdx, slotId: row.id };
                                if (e.shiftKey) {
                                  e.preventDefault(); // jangan mulai menyeret kartu
                                  document.activeElement?.blur?.();
                                  const anchor = cellBlock?.a || selectedCell || here;
                                  selectCells(anchor, here);
                                  selectingRef.current = { kind: 'cells', anchor };
                                } else if (!e.target.closest('[draggable="true"]')) {
                                  selectingRef.current = { kind: 'cells', anchor: here };
                                }
                              }}
                              onMouseEnter={(e) => {
                                if (selectingRef.current?.kind === 'cells' && e.buttons === 1) {
                                  selectCells(selectingRef.current.anchor, { stepIdx, slotId: row.id });
                                }
                              }}
                              onDragOver={(e) => {
                                if (dragPayload?.source === 'steps') {
                                  overSteps(e, stepIdx);
                                } else if (isAllowedDragRow || dragPayload?.source === 'block') {
                                  e.preventDefault();
                                  e.dataTransfer.dropEffect = dragPayload.source === 'palette' || wantsCopy(e) ? 'copy' : 'move';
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
                                if (e.shiftKey) return;
                                if (e.ctrlKey || e.metaKey) {
                                  handleSelectStepFooter(stepIdx, e);
                                  return;
                                }
                                const openParams = fn && isSelected && !isMultiCell;
                                selectCells({ stepIdx, slotId: row.id });
                                // Palet fungsi di bawah menyesuaikan baris (slot) yang diklik
                                setPaletteSlotFilter(String(row.id));
                                if (openParams) {
                                  setIsParamModalOpen(true);
                                }
                              }}
                              className={`w-[104px] min-w-[104px] h-[72px] border border-stroke dark:border-strokedark p-1 align-middle text-center cursor-pointer select-none transition ${
                                row.isMain ? 'border-t-2 border-t-primary/60' : ''
                              } ${hoverTarget?.insertAt === stepIdx ? '!border-l-[3px] !border-l-primary' : ''} ${
                                isBlockPreview
                                  ? 'bg-blue-200 dark:bg-blue-900/60'
                                  : isInCells
                                  ? 'bg-blue-100 dark:bg-blue-900/40'
                                  : isSelected
                                  ? 'ring-2 ring-inset ring-primary bg-primary/5 dark:bg-primary/15'
                                  : isHovered
                                  ? 'ring-2 ring-inset ring-primary bg-blue-100 dark:bg-blue-900/50'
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
                                  onDragEnd={endDrag}
                                  title={`${meta.name} (ID ${fn.function_id}). Klik dua kali untuk parameter`}
                                  className="flex h-full w-full select-none flex-col justify-between rounded-lg border border-stroke bg-white p-1.5 text-left shadow-xs dark:border-strokedark dark:bg-slate-800"
                                >
                                  <div className="flex items-start justify-between gap-1">
                                    <FunctionIcon meta={meta} size={24} />
                                    <div className="min-w-0 text-right leading-tight">
                                      <div className="text-[9px] tabular-nums text-body dark:text-bodydark">{fn.function_id}</div>
                                      {paramBadge && (
                                        <div className={`truncate text-[10px] font-medium tabular-nums ${meta.text}`}>{paramBadge}</div>
                                      )}
                                    </div>
                                  </div>
                                  <div className="line-clamp-2 text-[10px] font-medium leading-[12px] text-black dark:text-white">
                                    {meta.name}
                                  </div>
                                </div>
                              ) : (
                                <div className="pointer-events-none flex h-full w-full items-center justify-center">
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
                            if (dragPayload?.source === 'steps') {
                              overSteps(e, null);
                            } else if (row.isMain && dragPayload?.source === 'palette' && dragPayload.allowedLines.includes(1)) {
                              e.preventDefault();
                              setHoverTarget('NEW_STEP');
                            }
                          }}
                          onDragLeave={() => {
                            if (hoverTarget === 'NEW_STEP') setHoverTarget(null);
                          }}
                          onDrop={(e) => {
                            if (dragPayload?.source === 'steps') dropSteps(e, null);
                            else if (row.isMain) handleDropNewStep(e);
                          }}
                          onClick={() => {
                            if (row.isMain) handleAddStep();
                          }}
                          className={`w-[88px] min-w-[88px] border border-dashed border-stroke dark:border-strokedark p-1 text-center align-middle transition ${
                            row.isMain
                              ? hoverTarget === 'NEW_STEP'
                                ? 'bg-blue-100 dark:bg-blue-900/50 border-primary cursor-pointer'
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
                        Seret atau Shift+klik: blok
                      </div>
                    </th>
                    {steps.map((step, stepIdx) => {
                      const isPrimaryCol = !isMultiCell && selectedCell?.stepIdx === stepIdx;
                      const isInBlock = isMultiCell
                        ? stepIdx >= cellRect.from && stepIdx <= cellRect.to
                        : selectedStepIndices.includes(stepIdx);
                      const canDrag = !cellRect && isInBlock && selectedStepIndices.some((i) => steps[i] && !isEdgeStep(steps[i]));
                      return (
                        <th
                          key={`step-footer-${stepIdx}`}
                          data-step-head={stepIdx}
                          draggable={canDrag}
                          onMouseDown={(e) => {
                            if (e.button === 0 && !canDrag && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
                              selectingRef.current = { kind: 'steps', anchor: stepIdx };
                            }
                          }}
                          onMouseEnter={(e) => {
                            if (selectingRef.current?.kind !== 'steps' || e.buttons !== 1) return;
                            const { anchor } = selectingRef.current;
                            const from = Math.min(anchor, stepIdx);
                            selectSteps(Array.from({ length: Math.abs(anchor - stepIdx) + 1 }, (_, i) => from + i));
                            selectionAnchorRef.current = anchor;
                          }}
                          onDragStart={(e) => startDrag(e, { source: 'steps', indices: selectedStepIndices, allowedLines: [] })}
                          onDragEnd={endDrag}
                          onDragOver={(e) => dragPayload?.source === 'steps' && overSteps(e, stepIdx)}
                          onDrop={(e) => dragPayload?.source === 'steps' && dropSteps(e, stepIdx)}
                          onClick={(e) => handleSelectStepFooter(stepIdx, e)}
                          title={
                            canDrag
                              ? 'Seret untuk memindah langkah, Ctrl+seret untuk menyalin'
                              : 'Klik: pilih langkah. Seret atau Shift+klik: pilih beberapa. Ctrl+klik: tambah atau lepas'
                          }
                          className={`border border-stroke dark:border-strokedark px-1.5 py-1.5 text-center select-none transition ${canDrag ? 'cursor-grab' : 'cursor-pointer'} ${
                            hoverTarget?.insertAt === stepIdx ? '!border-l-[3px] !border-l-primary' : ''
                          } ${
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
              <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-black dark:text-white">
                  Palet fungsi <span className="font-normal tabular-nums text-body dark:text-bodydark">{paletteFunctions.length}</span>
                </span>
                <Segmented
                  label="Saring palet menurut slot"
                  value={paletteSlotFilter}
                  onChange={setPaletteSlotFilter}
                  options={[
                    { value: 'ALL', label: 'Semua' },
                    ...[...resourceRows]
                      .sort((a, b) => a.id - b.id)
                      .map((r) => ({ value: String(r.id), label: r.shortName, title: `Slot ${r.id}` }))
                  ]}
                />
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
                    className="flex w-[112px] shrink-0 cursor-grab select-none flex-col gap-2 rounded-xl border border-stroke bg-white p-2 transition hover:border-primary/50 hover:shadow-md active:cursor-grabbing dark:border-strokedark dark:bg-slate-800"
                  >
                    <div className="flex items-start justify-between">
                      <FunctionIcon meta={meta} size={30} />
                      <div className="text-right text-[10px] leading-tight tabular-nums text-body dark:text-bodydark">
                        <div>{func.id}</div>
                        <div className="opacity-70">{slotLabel}</div>
                      </div>
                    </div>
                    <div className="line-clamp-2 min-h-[26px] text-[11px] font-medium leading-[13px] text-black dark:text-white">
                      {meta.name}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-body dark:text-bodydark">
              {Object.values(FUNCTION_GROUPS).map((g) => (
                <span key={g.label} className="inline-flex items-center gap-1.5">
                  <span className={`h-2 w-2 rounded-[3px] ${g.tile}`} />
                  {g.label}
                </span>
              ))}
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
