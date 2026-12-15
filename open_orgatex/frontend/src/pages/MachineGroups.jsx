import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Layers,
  Plus,
  Trash2,
  RefreshCw,
  Search,
  Cpu,
  Calculator,
  CheckCircle2,
  X,
} from 'lucide-react';
import api, { getApiErrorMessage } from '../services/api';
import { useToast } from '../context/ToastContext';

const COLOR_PRESETS = ['#3C50E0', '#10B981', '#F59E0B', '#EC4899', '#8B5CF6', '#06B6D4', '#EF4444'];

export default function MachineGroups() {
  const { toast, confirm } = useToast();
  const [groups, setGroups] = useState([]);
  const [allMachines, setAllMachines] = useState([]);
  const [loading, setLoading] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');

  // Modal Create/Edit Group
  const [modalOpen, setModalOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState(null);
  const [saving, setSaving] = useState(false);
  const [formName, setFormName] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formColor, setFormColor] = useState('#3C50E0');
  const [formMachineNos, setFormMachineNos] = useState([]);
  const [machineSearch, setMachineSearch] = useState('');

  const fetchAll = useCallback(async () => {
    setLoading(true);
    try {
      const [gRes, mRes] = await Promise.all([
        api.get('/machine-groups/'),
        api.get('/machines'),
      ]);
      setGroups(gRes.data?.groups || []);
      setAllMachines(Array.isArray(mRes.data) ? mRes.data : []);
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Gagal memuat data grup mesin.'));
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  const filteredGroups = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter(
      (g) =>
        g.name.toLowerCase().includes(q) ||
        (g.description || '').toLowerCase().includes(q) ||
        (g.machines || []).some((m) => m.machine_no.toLowerCase().includes(q))
    );
  }, [groups, searchTerm]);

  const filteredModalMachines = useMemo(() => {
    const q = machineSearch.trim().toLowerCase();
    if (!q) return allMachines;
    return allMachines.filter(
      (m) =>
        (m.machine_no || '').toLowerCase().includes(q) ||
        (m.display_name || '').toLowerCase().includes(q) ||
        (m.group_name || '').toLowerCase().includes(q)
    );
  }, [allMachines, machineSearch]);

  const openCreateModal = () => {
    setEditingGroup(null);
    setFormName('');
    setFormDesc('');
    setFormColor('#3C50E0');
    setFormMachineNos([]);
    setMachineSearch('');
    setModalOpen(true);
  };

  const openEditModal = (grp) => {
    setEditingGroup(grp);
    setFormName(grp.name || '');
    setFormDesc(grp.description || '');
    setFormColor(grp.color || '#3C50E0');
    setFormMachineNos((grp.machines || []).map((m) => m.machine_no));
    setMachineSearch('');
    setModalOpen(true);
  };

  const toggleMachineSelection = (machineNo) => {
    setFormMachineNos((prev) =>
      prev.includes(machineNo) ? prev.filter((x) => x !== machineNo) : [...prev, machineNo]
    );
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!formName.trim()) {
      toast.error('Nama grup mesin wajib diisi.');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        name: formName.trim(),
        description: formDesc.trim(),
        color: formColor,
        machine_nos: formMachineNos,
      };
      if (editingGroup) {
        await api.put(`/machine-groups/${editingGroup.id}`, payload);
        toast.success(`Grup "${payload.name}" berhasil diperbarui.`);
      } else {
        await api.post('/machine-groups/', payload);
        toast.success(`Grup "${payload.name}" berhasil dibuat.`);
      }
      setModalOpen(false);
      fetchAll();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Gagal menyimpan grup mesin.'));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (grp) => {
    const ok = await confirm(
      `Hapus grup "${grp.name}"? Mesin di dalamnya tidak akan dihapus dan akan dipindahkan ke grup default "Dyeing Section".`,
      { title: 'Hapus Grup Mesin', confirmText: 'Ya, Hapus', danger: true }
    );
    if (!ok) return;
    try {
      await api.delete(`/machine-groups/${grp.id}`);
      toast.success(`Grup "${grp.name}" berhasil dihapus.`);
      fetchAll();
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Gagal menghapus grup mesin.'));
    }
  };

  return (
    <div className="space-y-5">
      {/* HEADER */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-white dark:bg-boxdark p-4 rounded-xl border border-stroke dark:border-strokedark shadow-xs">
        <div>
          <h1 className="text-lg font-bold text-black dark:text-white flex items-center gap-2">
            <Layers className="h-5 w-5 text-primary" />
            Manajemen Grup Mesin
          </h1>
          <p className="text-xs text-body dark:text-bodydark mt-0.5">
            Kelompokkan mesin berdasarkan lini produksi, tipe kontroler, atau karakteristik MACHCONF untuk mempermudah target Formula.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={fetchAll}
            disabled={loading}
            className="px-3 py-2 text-xs font-semibold rounded-lg border border-stroke dark:border-strokedark text-black dark:text-white hover:bg-gray-100 dark:hover:bg-meta-4 flex items-center gap-1.5 transition"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="px-4 py-2 text-xs font-bold rounded-lg bg-primary text-white hover:bg-primary/90 flex items-center gap-1.5 shadow-sm transition"
          >
            <Plus className="h-4 w-4" />
            Tambah Grup Mesin
          </button>
        </div>
      </div>

      {/* SEARCH */}
      <div className="relative max-w-md">
        <Search className="h-4 w-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          placeholder="Cari nama grup atau kode mesin..."
          className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-stroke dark:border-strokedark bg-white dark:bg-boxdark text-black dark:text-white outline-none focus:border-primary"
        />
      </div>

      {/* GROUPS GRID */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {filteredGroups.map((grp) => (
          <div
            key={grp.id}
            onClick={() => openEditModal(grp)}
            className="group cursor-pointer bg-white dark:bg-boxdark rounded-xl border border-stroke dark:border-strokedark p-4 shadow-xs flex flex-col justify-between space-y-3 transition duration-150 hover:border-primary/40 hover:shadow-md has-[h3_button:focus-visible]:border-primary has-[h3_button:focus-visible]:ring-2 has-[h3_button:focus-visible]:ring-primary/30"
          >
            <div className="space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="h-3.5 w-3.5 rounded-full shrink-0"
                    style={{ backgroundColor: grp.color || '#3C50E0' }}
                  />
                  <h3 className="text-sm font-bold text-black dark:text-white truncate">
                    {/* Klik naik ke kartu; tombol ini agar kartu juga bisa dibuka lewat keyboard. */}
                    <button type="button" title="Buka grup & anggota mesin" className="max-w-full truncate text-left outline-none focus-visible:outline-none">
                      {grp.name}
                    </button>
                  </h3>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDelete(grp);
                    }}
                    className="p-1.5 rounded text-gray-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition"
                    title="Hapus Grup"
                    aria-label={`Hapus grup ${grp.name}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {grp.description && (
                <p className="text-[11px] text-gray-500 dark:text-gray-400">{grp.description}</p>
              )}

              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 font-semibold">
                  <Cpu className="h-3 w-3" /> {grp.machine_count} Mesin
                </span>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-semibold">
                  <CheckCircle2 className="h-3 w-3" /> {grp.machconf_count} MACHCONF
                </span>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 font-semibold">
                  <Calculator className="h-3 w-3" /> {grp.formula_count} Formula
                </span>
              </div>

              <div className="pt-1">
                <div className="text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-1.5">
                  Anggota Mesin:
                </div>
                {(grp.machines || []).length === 0 ? (
                  <span className="text-[11px] italic text-gray-400">Belum ada mesin di grup ini.</span>
                ) : (
                  <div className="flex flex-wrap gap-1 max-h-28 overflow-y-auto">
                    {grp.machines.map((m) => (
                      <span
                        key={m.machine_no}
                        title={`${m.display_name} (${m.capacity_kg}kg)`}
                        className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold border ${
                          m.has_machconf
                            ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                            : 'bg-gray-50 dark:bg-slate-900 border-stroke dark:border-gray-700 text-gray-700 dark:text-gray-300'
                        }`}
                      >
                        {m.machine_no}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>

      {!loading && filteredGroups.length === 0 && (
        <div className="text-center py-12 bg-white dark:bg-boxdark rounded-xl border border-stroke dark:border-strokedark text-xs text-gray-500">
          Tidak ada grup mesin yang cocok.
        </div>
      )}

      {/* MODAL CREATE / EDIT GROUP */}
      {modalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setModalOpen(false)}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-boxdark border border-stroke dark:border-strokedark rounded-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-5 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-stroke dark:border-strokedark pb-3">
              <h3 className="text-sm font-bold text-black dark:text-white flex items-center gap-2">
                <Layers className="h-4 w-4 text-primary" />
                {editingGroup ? `Edit Grup: ${editingGroup.name}` : 'Tambah Grup Mesin Baru'}
              </h3>
              <button type="button" onClick={() => setModalOpen(false)} className="text-gray-400 hover:text-black dark:hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSave} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1">Nama Grup Mesin:</label>
                  <input
                    type="text"
                    required
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder="misal Bagian DONPRO / Jet Dyeing 600kg"
                    className="w-full rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-3 py-2 text-black dark:text-white outline-none focus:border-primary"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1">Warna Badge:</label>
                  <div className="flex items-center gap-1.5 pt-1">
                    {COLOR_PRESETS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setFormColor(c)}
                        className={`h-6 w-6 rounded-full border-2 transition ${
                          formColor === c ? 'border-black dark:border-white scale-110' : 'border-transparent'
                        }`}
                        style={{ backgroundColor: c }}
                      />
                    ))}
                  </div>
                </div>
              </div>

              <div>
                <label className="block font-semibold text-gray-700 dark:text-gray-300 mb-1">Deskripsi (Opsional):</label>
                <input
                  type="text"
                  value={formDesc}
                  onChange={(e) => setFormDesc(e.target.value)}
                  placeholder="Catatan lini produksi / kapasitas / controller"
                  className="w-full rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-3 py-2 text-black dark:text-white outline-none focus:border-primary"
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="font-semibold text-gray-700 dark:text-gray-300">
                    Pilih Anggota Mesin ({formMachineNos.length} dipilih):
                  </label>
                  <input
                    type="text"
                    value={machineSearch}
                    onChange={(e) => setMachineSearch(e.target.value)}
                    placeholder="Cari kode / nama mesin..."
                    className="w-48 rounded border border-stroke dark:border-gray-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] text-black dark:text-white outline-none focus:border-primary"
                  />
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 max-h-56 overflow-y-auto p-2 rounded-lg border border-stroke dark:border-strokedark bg-gray-50/60 dark:bg-slate-900/40">
                  {filteredModalMachines.map((m) => {
                    const checked = formMachineNos.includes(m.machine_no);
                    return (
                      <button
                        key={m.machine_no}
                        type="button"
                        onClick={() => toggleMachineSelection(m.machine_no)}
                        className={`text-left px-2.5 py-1.5 rounded border text-[11px] transition flex items-center justify-between gap-1 ${
                          checked
                            ? 'bg-primary text-white border-primary font-bold'
                            : 'bg-white dark:bg-slate-900 text-gray-700 dark:text-gray-300 border-stroke dark:border-gray-700 hover:border-primary'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="font-mono truncate">{m.machine_no}</div>
                          <div className={`text-[9px] truncate ${checked ? 'text-white/80' : 'text-gray-400'}`}>
                            {m.group_name || '-'}
                          </div>
                        </div>
                        {m.has_machconf && (
                          <span className={`text-[9px] px-1 rounded ${checked ? 'bg-white/20' : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'}`}>
                            CNF
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-stroke dark:border-strokedark">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 rounded border border-stroke dark:border-strokedark text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-meta-4"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 rounded bg-primary text-white font-bold hover:bg-primary/90 disabled:opacity-50"
                >
                  {saving ? 'Menyimpan...' : 'Simpan Grup'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
