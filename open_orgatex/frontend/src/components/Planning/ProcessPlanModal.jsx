import React, { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { api, getApiErrorMessage } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import { CONTROL } from '../UI/Segmented';
import { SCHEDULE_CHANGED, formatSchedule, toInputValue } from '../../utils/schedule';

const INPUT = `${CONTROL} mt-1 w-full px-3 outline-none focus:border-primary`;
const text = (v) => (v && v !== '-' ? v : '');

const toForm = (p) => ({
  batch_no: p?.batch_no || '',
  customer: text(p?.customer),
  article: text(p?.article),
  color_name: text(p?.color_name),
  color_hex: p?.color_hex || null,
  fabric_weight_kg: p?.fabric_weight_kg ?? '',
  fabric_length_m: p?.fabric_length_m ?? '',
  planned_start_time: p?.planned_start_time ? toInputValue(new Date(p.planned_start_time)) : '',
  note: p?.note || '',
});

const toPayload = (form) => ({
  ...form,
  fabric_weight_kg: form.fabric_weight_kg === '' ? null : Number(form.fabric_weight_kg),
  fabric_length_m: form.fabric_length_m === '' ? null : Number(form.fabric_length_m),
  planned_start_time: form.planned_start_time ? new Date(form.planned_start_time).toISOString() : null,
});

/** Buat atau ubah rencana. plan kosong = rencana baru; data lot bisa diambil dari batch celup. */
const ProcessPlanModal = ({ process, processes, machineName, plan, onClose, onSaved }) => {
  const { toast, confirm } = useToast();
  const [form, setForm] = useState(() => toForm(plan));
  const [dyeing, setDyeing] = useState([]);
  const [saving, setSaving] = useState(false);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    if (plan) return;
    // Hanya saran; nomor batch tetap bisa diketik sendiri
    api.get('/planning/').then((res) => setDyeing(res.data)).catch(() => {});
  }, [plan]);

  const byNo = useMemo(() => new Map(dyeing.map((b) => [b.batch_no, b])), [dyeing]);
  const source = plan ? null : byNo.get(form.batch_no.trim());

  const onBatchNo = (e) => {
    const no = e.target.value;
    const batch = byNo.get(no.trim());
    // Panjang tidak ikut: di data celup nilainya sering bawaan, bukan hasil ukur
    setForm((f) =>
      batch
        ? { ...toForm({ ...batch, fabric_length_m: null, planned_start_time: null, note: '' }), batch_no: no }
        : { ...f, batch_no: no }
    );
  };

  const run = async (action, message) => {
    setSaving(true);
    try {
      await action();
      toast.success(message);
      window.dispatchEvent(new Event(SCHEDULE_CHANGED));
      onSaved();
      onClose();
    } catch (err) {
      toast.error(getApiErrorMessage(err));
      setSaving(false);
    }
  };

  const submit = (e) => {
    e.preventDefault();
    const body = toPayload(form);
    if (plan) run(() => api.put(`/process-planning/${plan.id}`, body), `Batch ${form.batch_no} disimpan.`);
    else run(() => api.post('/process-planning', { ...body, process: process.key }), `Batch ${form.batch_no} masuk perencanaan ${process.label}.`);
  };

  const remove = async () => {
    const ok = await confirm(`Batch ${plan.batch_no} dihapus dari papan ${process.label}. Proses lain tidak berubah.`, {
      title: 'Hapus rencana ini?',
      confirmText: 'Hapus',
      danger: true,
    });
    if (ok) run(() => api.delete(`/process-planning/${plan.id}`), `Rencana ${plan.batch_no} dihapus.`);
  };

  const forward = (key) => {
    const next = processes.find((p) => p.key === key);
    // Pakai data tersimpan, bukan isian yang belum disimpan
    run(
      () => api.post('/process-planning', { ...toPayload(toForm(plan)), planned_start_time: null, process: key }),
      `Batch ${plan.batch_no} juga masuk perencanaan ${next.label}.`
    );
  };

  const title = plan ? `Batch ${plan.batch_no}` : `Rencana ${process.label} baru`;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 animate-in fade-in"
    >
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        className="max-h-[88vh] w-full max-w-md space-y-3 overflow-y-auto rounded-2xl border border-stroke bg-white p-5 shadow-2xl dark:border-strokedark dark:bg-boxdark"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="truncate text-base font-semibold tracking-tight text-black dark:text-white">{title}</h3>
            {plan && (
              <p className="mt-0.5 text-xs text-body dark:text-bodydark">
                {machineName || 'Belum dialokasikan ke mesin'}
                {plan.started_at && ` · mulai ${formatSchedule(new Date(plan.started_at))}`}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup"
            className="rounded-full p-1 text-gray-400 hover:bg-gray-100 hover:text-black dark:hover:bg-meta-4 dark:hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <label className="block text-xs text-body dark:text-bodydark">
          Nomor batch
          <input required autoFocus={!plan} list="dyeing-batches" value={form.batch_no} onChange={onBatchNo} className={INPUT} />
          <datalist id="dyeing-batches">
            {dyeing.map((b) => (
              <option key={b.id} value={b.batch_no}>
                {[b.machine_no, text(b.article), text(b.color_name)].filter(Boolean).join(' · ')}
              </option>
            ))}
          </datalist>
          {!plan && (
            <span className="mt-1 block text-[11px]">
              {source
                ? `Data diambil dari batch celup mesin ${source.machine_no}.`
                : 'Pilih batch celup agar datanya terisi, atau ketik nomor lain.'}
            </span>
          )}
        </label>

        <div className="grid grid-cols-2 gap-3 text-xs text-body dark:text-bodydark">
          <label>
            Pelanggan
            <input value={form.customer} onChange={set('customer')} className={INPUT} />
          </label>
          <label>
            Warna
            <input
              value={form.color_name}
              onChange={(e) => setForm((f) => ({ ...f, color_name: e.target.value, color_hex: null }))}
              className={INPUT}
            />
          </label>
          <label className="col-span-2">
            Artikel
            <input value={form.article} onChange={set('article')} className={INPUT} />
          </label>
          <label>
            Berat (kg)
            <input type="number" min="0" step="any" value={form.fabric_weight_kg} onChange={set('fabric_weight_kg')} className={INPUT} />
          </label>
          <label>
            Panjang (m)
            <input type="number" min="0" step="any" value={form.fabric_length_m} onChange={set('fabric_length_m')} className={INPUT} />
          </label>
          <label className="col-span-2">
            Rencana mulai
            <input type="datetime-local" value={form.planned_start_time} onChange={set('planned_start_time')} className={INPUT} />
          </label>
          <label className="col-span-2">
            Catatan
            <input value={form.note} onChange={set('note')} className={INPUT} />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-stroke pt-4 dark:border-strokedark">
          {plan && (
            <select
              value=""
              disabled={saving}
              onChange={(e) => forward(e.target.value)}
              aria-label="Rencanakan juga di proses lain"
              className={`${CONTROL} pl-3 pr-8 outline-none focus:border-primary`}
            >
              <option value="" disabled>Rencanakan juga di…</option>
              {processes
                .filter((p) => p.key !== process.key)
                .map((p) => (
                  <option key={p.key} value={p.key}>{p.label}</option>
                ))}
            </select>
          )}
          {plan && plan.status !== 'RUNNING' && (
            <button type="button" disabled={saving} onClick={remove} className="h-8 px-2 text-xs text-danger hover:underline disabled:opacity-40">
              Hapus
            </button>
          )}
          <button
            type="submit"
            disabled={saving}
            className="ml-auto h-8 rounded-lg bg-primary px-4 text-xs text-white transition-colors hover:bg-primary/90 disabled:opacity-40"
          >
            {plan ? 'Simpan' : 'Tambahkan'}
          </button>
        </div>
      </form>
    </div>
  );
};

export default ProcessPlanModal;
