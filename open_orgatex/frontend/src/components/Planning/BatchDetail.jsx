import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { LayoutGrid, X } from 'lucide-react';
import { getApiErrorMessage } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import { BATCH_STATUS, batchStatus } from '../../utils/batchStatus';
import { canSchedule, formatSchedule, plannedStart, reminderOf, saveSchedule, toInputValue } from '../../utils/schedule';
import { CONTROL } from '../UI/Segmented';
import BatchParameters from './BatchParameters';

export const NO_MACHINE = 'Belum ada mesin';

export const machineOf = (b) => {
  const no = String(b.machine_no || '').trim().toUpperCase();
  return !no || no === 'PLANNING' || no === 'UNASSIGNED' ? NO_MACHINE : no;
};

export const batchLabel = (b) => b.batch_no || b.reference_no || '-';

const has = (v) => v != null && v !== '' && v !== '-';

const detailRows = (b, order) => {
  const start = plannedStart(b);
  if (b.plan_id) {
    return [
      start && ['Jadwal mulai', formatSchedule(start)],
      b.started_at && ['Mulai', formatSchedule(new Date(b.started_at))],
      order && ['Urutan di mesin', order],
      ['Proses', b.process_label],
      ['Mesin', b.machine_name || NO_MACHINE],
      ['Customer', b.customer || '-'],
      ['Artikel', b.article || '-'],
      ['Warna', b.color_name || '-', b.color_hex],
      ['Berat', has(b.fabric_weight_kg) ? `${b.fabric_weight_kg} kg` : '-'],
      ['Panjang', has(b.fabric_length_m) ? `${b.fabric_length_m} m` : '-'],
      has(b.note) && ['Catatan', b.note],
    ].filter(Boolean);
  }
  return [
    start && ['Jadwal mulai', formatSchedule(start)],
    order && ['Urutan di mesin', order],
    ['Mesin', machineOf(b)],
    ['Program', b.program_no != null ? `M_${String(b.program_no).padStart(4, '0')}` : '-'],
    ['Referensi', b.reference_no || '-'],
    ['Customer', b.customer || '-'],
    ['Artikel', b.article || '-'],
    ['Warna', [b.color_name, b.color_code].filter(has).join(' · ') || '-', b.color_hex],
    ['Berat', has(b.fabric_weight_kg) ? `${b.fabric_weight_kg} kg` : '-'],
    ['Liquor ratio', has(b.liquor_ratio) ? `1 : ${b.liquor_ratio}${has(b.total_water_l) ? ` (${b.total_water_l} L)` : ''}` : '-'],
    Number(b.redye) > 0 && ['Redye', `Ke-${b.redye}`],
    has(b.note1) && ['Catatan', b.note1],
    ['Dibuat', b.created_at ? String(b.created_at).replace('T', ' ').slice(0, 16) : '-'],
  ].filter(Boolean);
};

export const BatchSummary = ({ batch, order, onOpenProgram }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const meta = BATCH_STATUS[batchStatus(batch)] || BATCH_STATUS.PLANNING;
  const late = reminderOf(batch) === 'LATE';
  const hasProgram = batch?.program_no != null && Number(batch.program_no) > 0;
  const batchKey = batch?.id ?? batch?.reference_no ?? batch?.batch_no;
  const handleOpenProgram = () => {
    if (onOpenProgram) {
      onOpenProgram();
      return;
    }
    if (batchKey != null) {
      navigate(`/planning/batch/${encodeURIComponent(String(batchKey))}/program`, {
        state: { batch, from: location.pathname },
      });
    }
  };
  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="break-words text-sm font-semibold text-black dark:text-white">{batchLabel(batch)}</p>
          <p className="mt-0.5 break-words text-xs text-body dark:text-bodydark">{batch.recipe_name || 'Tanpa nama resep'}</p>
        </div>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] ${meta.badge}`}>{meta.label}</span>
      </div>
      <dl className="mt-3 space-y-1.5 border-t border-stroke pt-3 text-xs dark:border-strokedark">
        {detailRows(batch, order).map(([name, value, hex]) => (
          <div key={name} className="flex justify-between gap-4">
            <dt className="shrink-0 text-body dark:text-bodydark">{name}</dt>
            <dd
              className={`flex min-w-0 items-center gap-1.5 text-right ${
                name === 'Jadwal mulai' && late ? 'text-danger' : 'text-black dark:text-white'
              }`}
            >
              {hex && <span className="h-3 w-3 shrink-0 rounded-full border border-black/10" style={{ backgroundColor: hex }} />}
              {name === 'Program' && hasProgram ? (
                <button
                  type="button"
                  onClick={handleOpenProgram}
                  title="Klik untuk melihat detail program (Grid / Step)"
                  className="inline-flex items-center gap-1 font-mono font-semibold text-primary hover:underline"
                >
                  <LayoutGrid className="h-3.5 w-3.5 shrink-0" />
                  <span>{value}</span>
                </button>
              ) : (
                <span className="min-w-0 break-words">
                  {value}
                  {name === 'Jadwal mulai' && late && ' · terlambat'}
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </>
  );
};

/** Pop-up detail batch. onSaved menerima batch terbaru setelah jadwalnya diubah. */
export const BatchDetailModal = ({ batch, order, onClose, onSaved }) => {
  const { toast } = useToast();
  const start = plannedStart(batch);
  const [value, setValue] = useState(start ? toInputValue(start) : '');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const save = async (next) => {
    setSaving(true);
    try {
      const updated = await saveSchedule(batch, next);
      toast.success(next ? `${batchLabel(batch)} dijadwalkan ${formatSchedule(next)}` : `Jadwal ${batchLabel(batch)} dihapus`);
      onSaved?.(updated);
      onClose();
    } catch (err) {
      toast.error(`Jadwal gagal disimpan: ${getApiErrorMessage(err)}`);
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Detail batch ${batchLabel(batch)}`}
      onClick={onClose}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 animate-in fade-in"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="max-h-[88vh] w-full max-w-md overflow-y-auto rounded-2xl border border-stroke bg-white p-5 shadow-2xl dark:border-strokedark dark:bg-boxdark"
      >
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-xs text-body dark:text-bodydark">Detail batch</h3>
          <button
            type="button"
            autoFocus
            onClick={onClose}
            aria-label="Tutup detail batch"
            className="rounded-full p-1 text-gray-400 hover:bg-gray-100 hover:text-black dark:hover:bg-meta-4 dark:hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <BatchSummary batch={batch} order={order} />
        {!batch.plan_id && <BatchParameters batch={batch} />}

        {canSchedule(batch) && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (value) save(new Date(value));
            }}
            className="mt-4 border-t border-stroke pt-4 dark:border-strokedark"
          >
            <label htmlFor="batch-schedule" className="text-xs text-body dark:text-bodydark">
              {start ? 'Ubah jadwal mulai' : 'Jadwalkan mulai'}
            </label>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <input
                id="batch-schedule"
                type="datetime-local"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                className={`${CONTROL} min-w-[180px] flex-1 px-3 outline-none focus:border-primary`}
              />
              <button
                type="submit"
                disabled={saving || !value || (start && value === toInputValue(start))}
                className="h-8 rounded-lg bg-primary px-4 text-xs text-white transition-colors hover:bg-primary/90 disabled:opacity-40"
              >
                Simpan
              </button>
              {start && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => save(null)}
                  className="h-8 px-2 text-xs text-danger hover:underline disabled:opacity-40"
                >
                  Hapus jadwal
                </button>
              )}
            </div>
            <p className="mt-2 text-[11px] text-body dark:text-bodydark">
              Jadwal hanya pengingat. Urutan antrean dan mesin tidak berubah.
            </p>
          </form>
        )}
      </div>
    </div>
  );
};
