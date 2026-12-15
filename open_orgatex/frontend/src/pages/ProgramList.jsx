import React, { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { Copy, Download, LayoutGrid, List, Plus, RefreshCw, Search, Send, Upload } from 'lucide-react';
import { CONTROL } from '../components/UI/Segmented';
import MachineSelect from '../components/Machines/MachineSelect';
import { TOOL_BUTTON } from '../components/Programs/ProgramHeader';
import { useToast } from '../context/ToastContext';
import { usePrograms } from '../hooks/usePrograms';
import { useProgramTransfer } from '../hooks/useProgramTransfer';
import { cleanMachine, editorPath, errorText, programKey } from '../utils/programs';

const PAGE = 100;

const toBase64 = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

/** Daftar program semua mesin; membuka Grid atau editor daftar langkah. */
export default function ProgramList() {
  const navigate = useNavigate();
  const { toast, confirm } = useToast();
  const { programs, machines, loading, reload, machine, setMachine } = usePrograms();
  const { busy, download, send, sync } = useProgramTransfer(machines);
  const [showAll, setShowAll] = useState(false);
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef(null);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return programs.filter((p) => {
      if (!showAll && cleanMachine(p.machine_code) !== machine) return false;
      return !q || String(p.program_number).includes(q) || (p.program_name || '').toLowerCase().includes(q);
    });
  }, [programs, machine, showAll, search]);

  const handleMachine = (code) => {
    setLimit(PAGE);
    setShowAll(code === 'ALL');
    if (code !== 'ALL') setMachine(code);
  };

  const handleSync = async () => {
    const ok = await confirm(`Program di mesin ${machine} akan dibaca lalu disimpan ke aplikasi. Program bernomor sama di aplikasi bisa diperbarui.`, {
      title: `Ambil program dari mesin ${machine}?`,
      confirmText: 'Ambil',
    });
    if (!ok) return;
    await sync(machine);
    reload();
  };

  const handleUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const no = Number(/^M_0*(\d+)\.PRG$/i.exec(file.name)?.[1]);
    const existing = no && programs.find((p) => programKey(p.machine_code, p.program_number) === programKey(machine, no));
    if (existing) {
      const ok = await confirm(`Nomor ${no} di mesin ${machine} sudah dipakai "${existing.program_name}". Impor akan mengganti isinya.`, {
        title: 'Timpa program lain?',
        confirmText: 'Timpa',
        danger: true,
      });
      if (!ok) return;
    }
    setUploading(true);
    try {
      const res = await axios.post(`/api/programs/upload-prg?machine_code=${encodeURIComponent(machine)}`, {
        filename: file.name,
        base64: await toBase64(file),
        machine_code: machine,
      });
      toast.success(res.data?.message || `${file.name} diimpor untuk mesin ${machine}.`);
      reload();
    } catch (err) {
      toast.error(`Gagal mengimpor ${file.name}: ${errorText(err)}`);
    } finally {
      setUploading(false);
    }
  };

  const openNew = () => navigate(`/programs/new?machine=${encodeURIComponent(machine)}`);
  const pickFirst = showAll ? 'Pilih satu mesin dulu' : undefined;
  const iconButton = `${TOOL_BUTTON} w-8 !px-0`;

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-semibold tracking-tight text-black dark:text-white">Program</h2>
        <p className="mt-0.5 text-xs text-body dark:text-bodydark">
          Program celup per mesin. Buka sebagai grid atau daftar langkah.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <MachineSelect machines={machines} programs={programs} value={showAll ? 'ALL' : machine} onChange={handleMachine} allowAll className="w-44" />
        <label className="relative w-full sm:w-56">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-body dark:text-bodydark" />
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setLimit(PAGE);
            }}
            placeholder="Cari nomor atau nama"
            aria-label="Cari program"
            className={`${CONTROL} w-full pl-8 pr-3 outline-none focus:border-primary`}
          />
        </label>
        <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
          <button type="button" onClick={() => fileRef.current?.click()} disabled={showAll || !machine || uploading} title={pickFirst} className={TOOL_BUTTON}>
            <Upload className="h-3.5 w-3.5" />
            {uploading ? 'Mengimpor…' : 'Impor .PRG'}
          </button>
          <input ref={fileRef} type="file" accept=".prg,.PRG" onChange={handleUpload} className="hidden" />
          <button type="button" onClick={handleSync} disabled={showAll || !machine || busy === 'sync'} title={pickFirst} className={TOOL_BUTTON}>
            <RefreshCw className={`h-3.5 w-3.5 ${busy === 'sync' ? 'animate-spin' : ''}`} />
            {busy === 'sync' ? 'Mengambil…' : 'Ambil dari mesin'}
          </button>
          <button type="button" onClick={openNew} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-medium text-white transition-colors hover:bg-primary/90">
            <Plus className="h-3.5 w-3.5" />
            Program baru
          </button>
        </div>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-stroke bg-white dark:border-strokedark dark:bg-boxdark">
        <table className="w-full min-w-[640px] text-left text-xs">
          <thead>
            <tr className="border-b border-stroke text-body dark:border-strokedark dark:text-bodydark">
              <th className="w-20 px-4 py-2.5">Nomor</th>
              <th className="px-4 py-2.5">Nama</th>
              {showAll && <th className="w-20 px-4 py-2.5">Mesin</th>}
              <th className="w-24 px-4 py-2.5 text-right">Langkah</th>
              <th className="w-px px-4 py-2.5 text-right">Buka</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stroke dark:divide-strokedark">
            {rows.slice(0, limit).map((p) => {
              const code = cleanMachine(p.machine_code);
              const no = p.program_number;
              return (
                <tr key={programKey(code, no)} className="transition-colors hover:bg-gray-50 dark:hover:bg-meta-4/40">
                  <td className="px-4 py-2 tabular-nums text-body dark:text-bodydark">{String(no).padStart(4, '0')}</td>
                  <td className="px-4 py-2 font-medium text-black dark:text-white">{p.program_name || `PROGRAM ${no}`}</td>
                  {showAll && <td className="px-4 py-2">{code}</td>}
                  <td className="px-4 py-2 text-right tabular-nums text-body dark:text-bodydark">{p.total_steps || '–'}</td>
                  <td className="px-4 py-2">
                    <div className="flex items-center justify-end gap-1.5">
                      <button type="button" onClick={() => navigate(editorPath('grid', no, code))} className={`${TOOL_BUTTON} !text-primary`}>
                        <LayoutGrid className="h-3.5 w-3.5" />
                        Grid
                      </button>
                      <button type="button" onClick={() => navigate(editorPath('edit', no, code))} className={TOOL_BUTTON}>
                        <List className="h-3.5 w-3.5" />
                        Daftar langkah
                      </button>
                      <button type="button" onClick={() => navigate(`/programs/new?machine=${encodeURIComponent(code)}&from=${no}`)} title="Salin jadi program baru" aria-label={`Salin program ${no}`} className={iconButton}>
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                      <button type="button" onClick={() => download(no, code)} title="Unduh .PRG" aria-label={`Unduh program ${no}`} className={iconButton}>
                        <Download className="h-3.5 w-3.5" />
                      </button>
                      <button type="button" onClick={() => send(no, p.program_name, code)} disabled={busy === 'send'} title={`Kirim ke mesin ${code}`} aria-label={`Kirim program ${no} ke mesin ${code}`} className={iconButton}>
                        <Send className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && (
          <p className="px-4 py-12 text-center text-sm text-body dark:text-bodydark">
            {loading ? 'Memuat program…' : search ? 'Tidak ada program yang cocok.' : `Belum ada program${showAll ? '' : ` untuk mesin ${machine}`}.`}
          </p>
        )}
        {rows.length > limit && (
          <button type="button" onClick={() => setLimit((n) => n + PAGE)} className="w-full border-t border-stroke py-2.5 text-xs text-primary hover:bg-gray-50 dark:border-strokedark dark:hover:bg-meta-4/40">
            Tampilkan lagi ({rows.length - limit} program)
          </button>
        )}
      </div>
    </div>
  );
}
