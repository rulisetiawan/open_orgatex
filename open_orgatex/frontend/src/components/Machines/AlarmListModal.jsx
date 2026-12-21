import React from 'react';
import { AlertTriangle } from 'lucide-react';
import Dialog from '../UI/Dialog';

const fmt = (ts) => {
  if (!ts) return '–';
  const d = new Date(String(ts).replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? ts : d.toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};

/** Daftar alarm yang masih aktif di satu mesin. */
const AlarmListModal = ({ machine, source, onClose }) => {
  const alarms = machine.activeAlarms || [];
  return (
    <Dialog
      title={`Alarm aktif · Mesin ${machine.machine_no}`}
      subtitle={
        source === 'da'
          ? `${alarms.length} alarm belum clear menurut data DA${machine.liveBatch ? ` · batch ${machine.liveBatch}` : ''}.`
          : `${alarms.length} alarm dari batch berjalan dalam 30 menit terakhir. Data DA tidak terbaca, jadi status clear tidak diketahui.`
      }
      onClose={onClose}
    >
      {alarms.length === 0 ? (
        <p className="py-8 text-center text-xs text-body dark:text-bodydark">Tidak ada alarm aktif.</p>
      ) : (
        <ul className="divide-y divide-stroke dark:divide-strokedark">
          {alarms.map((a, i) => (
            <li key={a.id || i} className="flex gap-3 py-3">
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-danger/10 text-danger">
                <AlertTriangle className="h-3.5 w-3.5" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className="text-sm text-black dark:text-white">{a.alarm_title || `Kode ${a.alarm_code}`}</span>
                  <span className="text-[11px] tabular-nums text-body dark:text-bodydark">sejak {fmt(a.timestamp)}</span>
                </div>
                {a.alarm_detail && a.alarm_detail !== a.alarm_title && (
                  <p className="mt-0.5 text-xs text-body dark:text-bodydark">{a.alarm_detail}</p>
                )}
                <p className="mt-0.5 text-[11px] text-body dark:text-bodydark">
                  Kode {a.alarm_code}
                  {a.step_no ? ` · langkah ${a.step_no}` : ''}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
};

export default AlarmListModal;
