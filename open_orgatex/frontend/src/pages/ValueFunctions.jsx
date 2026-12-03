import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  FileCode,
  Plus,
  Search,
  RefreshCw,
  Edit3,
  Trash2,
  Copy,
  CheckCircle2,
  XCircle,
} from 'lucide-react';
import api, { getApiErrorMessage } from '../services/api';
import { useToast } from '../context/ToastContext';
import FormulaEditorModal from '../components/Formulas/FormulaEditorModal';
import { summarizeFormulaIndonesian } from '../utils/formulaEval';

const TYPE_BADGE = {
  MATH: { label: 'Rumus Matematika', cls: 'bg-blue-100 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300' },
  IF_ELSE: { label: 'Kondisi (If/Else)', cls: 'bg-purple-100 text-purple-700 dark:bg-purple-950/60 dark:text-purple-300' },
  RANGE_TABLE: { label: 'Tabel Rentang', cls: 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300' },
  LOOKUP_TABLE: { label: 'Tabel Pencocokan', cls: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300' },
};

export const isValueFunctionRecord = (f) => {
  if (!f) return false;
  const code = String(f.code || '').toUpperCase();
  return code.startsWith('FN-');
};

export default function ValueFunctions() {
  const { toast } = useToast();
  const [formulas, setFormulas] = useState([]);
  const [machineGroups, setMachineGroups] = useState([]);
  const [loading, setLoading] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterGroup, setFilterGroup] = useState('ALL');

  const [editorOpen, setEditorOpen] = useState(false);
  const [editorInitial, setEditorInitial] = useState(null);
  const [editorIsEdit, setEditorIsEdit] = useState(false);

  const fetchAll = useCallback(async () => {
    setLoading(true);
    try {
      const [fRes, gRes] = await Promise.all([
        api.get('/formulas/'),
        api.get('/formulas/machine-groups'),
      ]);
      setFormulas(fRes.data?.formulas || []);
      setMachineGroups(gRes.data?.groups || []);
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Gagal memuat data Menu Fungsi.'));
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  const valueFunctions = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return formulas.filter((f) => {
      if (!isValueFunctionRecord(f)) return false;
      if (filterGroup !== 'ALL') {
        if (!f.apply_all_groups && !(f.machine_groups || []).includes(filterGroup)) return false;
      }
      if (q) {
        const hay = `${f.code || ''} ${f.name || ''} ${f.description || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [formulas, searchTerm, filterGroup]);

  const handleCreateNew = () => {
    setEditorInitial(null);
    setEditorIsEdit(false);
    setEditorOpen(true);
  };

  const handleEdit = (f) => {
    setEditorInitial(f);
    setEditorIsEdit(true);
    setEditorOpen(true);
  };

  const handleDuplicate = (f) => {
    setEditorInitial({
      ...f,
      id: undefined,
      code: '',
      name: `${f.name} (Salinan)`,
    });
    setEditorIsEdit(false);
    setEditorOpen(true);
  };

  const handleDelete = async (f) => {
    if (!window.confirm(`Hapus fungsi "${f.name}" (${f.code})?`)) return;
    try {
      await api.delete(`/formulas/${f.id}`);
      toast.success(`Fungsi "${f.name}" dihapus.`);
      fetchAll();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Gagal menghapus fungsi.'));
    }
  };

  const handleToggleActive = async (f) => {
    try {
      await api.patch(`/formulas/${f.id}/toggle`);
      fetchAll();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Gagal mengubah status fungsi.'));
    }
  };

  return (
    <div className="space-y-5">
      {/* HEADER */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-black dark:text-white flex items-center gap-2">
            <FileCode className="h-6 w-6 text-emerald-600" />
            Menu Fungsi Parameter
          </h1>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
            Fungsi penghitung nilai tanpa me-replace parameter mesin secara langsung — dipetakan manual di Program.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={fetchAll}
            disabled={loading}
            className="p-2 rounded-lg border border-stroke dark:border-strokedark bg-white dark:bg-boxdark text-gray-600 dark:text-gray-300 hover:text-primary transition"
            title="Muat ulang"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={handleCreateNew}
            className="flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 shadow-sm transition"
          >
            <Plus className="h-4 w-4" />
            <span>Buat Fungsi Baru</span>
          </button>
        </div>
      </div>

      {/* FILTER BAR */}
      <div className="flex flex-wrap items-center gap-2.5 p-3 rounded-xl bg-white dark:bg-boxdark border border-stroke dark:border-strokedark">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="h-4 w-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Cari nama atau kode fungsi (mis. OverflowCelup, FN-...)..."
            className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg border border-stroke dark:border-gray-700 bg-transparent text-black dark:text-white outline-none focus:border-primary"
          />
        </div>
        <select
          value={filterGroup}
          onChange={(e) => setFilterGroup(e.target.value)}
          className="text-xs font-semibold rounded-lg border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-black dark:text-white"
        >
          <option value="ALL">Semua Grup Mesin</option>
          {machineGroups.map((g) => (
            <option key={g.group_name} value={g.group_name}>
              {g.group_name} ({g.machine_count})
            </option>
          ))}
        </select>
        <span className="text-[11px] font-semibold text-gray-500 ml-auto">
          {valueFunctions.length} Fungsi
        </span>
      </div>

      {/* LIST */}
      {valueFunctions.length === 0 ? (
        <div className="p-10 rounded-xl border border-dashed border-stroke dark:border-strokedark text-center space-y-2.5 bg-white dark:bg-boxdark">
          <p className="text-sm font-bold text-black dark:text-white">Belum ada Fungsi Parameter</p>
          <p className="text-xs text-gray-500 max-w-md mx-auto">
            Buat fungsi terpisah di sini (seperti OverflowCelup, Air_AwalSulfur, DosingTime) yang hanya mengembalikan nilai untuk dipetakan manual di Program.
          </p>
          <button
            type="button"
            onClick={handleCreateNew}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 transition"
          >
            <Plus className="h-4 w-4" /> Buat Fungsi Baru
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {valueFunctions.map((f) => {
            const tb = TYPE_BADGE[f.formula_type] || TYPE_BADGE.MATH;
            return (
              <div
                key={f.id}
                className={`rounded-xl border bg-white dark:bg-boxdark p-4 space-y-2.5 transition ${f.is_active
                  ? 'border-stroke dark:border-strokedark hover:border-emerald-500/60'
                  : 'border-stroke/50 dark:border-strokedark/50 opacity-60'
                  }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200">
                        {f.code}
                      </span>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${tb.cls}`}>
                        {tb.label}
                      </span>
                      {f.unit && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300">
                          {f.unit}
                        </span>
                      )}
                    </div>
                    <h3 className="text-sm font-bold text-black dark:text-white mt-1.5 truncate">{f.name}</h3>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleToggleActive(f)}
                      className={`p-1.5 rounded-lg transition ${f.is_active ? 'text-emerald-600 hover:bg-emerald-50' : 'text-gray-400 hover:bg-gray-100'
                        }`}
                      title={f.is_active ? 'Aktif (klik untuk nonaktifkan)' : 'Nonaktif (klik untuk aktifkan)'}
                    >
                      {f.is_active ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleEdit(f)}
                      className="p-1.5 rounded-lg text-gray-600 dark:text-gray-300 hover:text-primary hover:bg-gray-100 dark:hover:bg-meta-4"
                      title="Edit Fungsi"
                    >
                      <Edit3 className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDuplicate(f)}
                      className="p-1.5 rounded-lg text-gray-600 dark:text-gray-300 hover:text-primary hover:bg-gray-100 dark:hover:bg-meta-4"
                      title="Duplikat Fungsi"
                    >
                      <Copy className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(f)}
                      className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                      title="Hapus Fungsi"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                <p className="text-[11px] text-gray-600 dark:text-gray-300 bg-gray-50 dark:bg-meta-4/30 rounded-lg px-2.5 py-1.5 border border-stroke/60 dark:border-strokedark">
                  {summarizeFormulaIndonesian(f)}
                </p>

                <div className="flex flex-wrap items-center gap-1 text-[10px] text-gray-500">
                  {f.apply_all_groups ? (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-semibold">
                      Semua Mesin
                    </span>
                  ) : (
                    <>
                      {(f.machine_groups || []).map((g) => (
                        <span key={g} className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 font-semibold">
                          {g}
                        </span>
                      ))}
                      {(f.machine_nos || []).map((m) => (
                        <span key={m} className="px-1.5 py-0.5 rounded bg-cyan-50 dark:bg-cyan-950/40 text-cyan-700 dark:text-cyan-300 font-mono font-semibold">
                          {m}
                        </span>
                      ))}
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* MODAL EDITOR KHUSUS FUNGSI (_VALUE) */}
      <FormulaEditorModal
        isOpen={editorOpen}
        onClose={() => setEditorOpen(false)}
        initialFormula={editorInitial}
        isEdit={editorIsEdit}
        isTemplateSeed={!editorIsEdit && Boolean(editorInitial)}
        functionOnly={true}
        machineGroups={machineGroups}
        onSaved={fetchAll}
      />
    </div>
  );
}
