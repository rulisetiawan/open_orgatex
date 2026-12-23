import React, { Suspense, useEffect, useState } from 'react';
import { AlertTriangle, ExternalLink, Loader2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import api, { getApiErrorMessage } from '../../services/api';
import Dialog from '../UI/Dialog';

// Grafik dan tabel langkah dimuat saat dibuka, supaya Process Picture tetap ringan
const BatchView = React.lazy(() => import('../../pages/Logs').then((mod) => ({ default: mod.BatchView })));

const Wait = ({ text }) => (
  <p className="flex items-center justify-center gap-2 py-16 text-xs text-body dark:text-bodydark">
    <Loader2 className="h-4 w-4 animate-spin text-primary" /> {text}
  </p>
);

/** Proses yang sedang jalan di satu mesin: tampilan sama dengan detail Riwayat Batch, sumber data DA. */
const RunningBatchModal = ({ machine, onClose }) => {
  const [runId, setRunId] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let off = false;
    setRunId(null);
    setError('');
    api
      .get(`/da-history/running/${encodeURIComponent(machine.machine_no)}`, { params: { batch_no: machine.liveBatch || undefined } })
      .then((r) => !off && setRunId(r.data.run_id))
      .catch((err) => !off && setError(getApiErrorMessage(err, `Proses mesin ${machine.machine_no} gagal dimuat dari DA.`)));
    return () => {
      off = true;
    };
  }, [machine.machine_no, machine.liveBatch]);

  return (
    <Dialog
      title={`Mesin ${machine.machine_no} · proses berjalan`}
      subtitle="Data dari dashboard DA. Setelah selesai, batch ini masuk ke Riwayat Batch."
      onClose={onClose}
      width="max-w-6xl"
      actions={
        <Link
          to={`/batch-history?mesin=${encodeURIComponent(machine.machine_no)}`}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-primary hover:bg-primary/10"
        >
          Riwayat mesin ini <ExternalLink className="h-3 w-3" />
        </Link>
      }
    >
      <div className="space-y-4">
        {error ? (
          <p className="flex items-center justify-center gap-2 py-16 text-xs text-body dark:text-bodydark">
            <AlertTriangle className="h-4 w-4 text-danger" /> {error}
          </p>
        ) : !runId ? (
          <Wait text={`Mencari proses yang sedang jalan di ${machine.machine_no}…`} />
        ) : (
          <Suspense fallback={<Wait text="Memuat…" />}>
            <BatchView id={runId} />
          </Suspense>
        )}
      </div>
    </Dialog>
  );
};

export default RunningBatchModal;
