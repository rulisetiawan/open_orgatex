import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { X } from 'lucide-react';
import Segmented from '../UI/Segmented';
import ProgramPicker from './ProgramPicker';
import { useToast } from '../../context/ToastContext';
import { cleanMachine, errorText } from '../../utils/programs';

/** Ambil langkah dari program mana pun. onImport(steps, source, mode: 'REPLACE' | 'APPEND') */
const ImportProgramModal = ({ programs, machines, machineCode, excludeKey, onImport, onClose }) => {
  const { toast } = useToast();
  const [mode, setMode] = useState('REPLACE');
  const [source, setSource] = useState(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleImport = async () => {
    setLoading(true);
    try {
      // Mesin sumber wajib disertakan: nomor yang sama di mesin lain adalah program lain
      const res = await axios.get(`/api/programs/${source.program_number}`, {
        params: { machine_code: cleanMachine(source.machine_code) },
      });
      const steps = res.data?.steps || [];
      if (steps.length === 0) {
        toast.warning('Program ini tidak punya langkah.');
        return;
      }
      onImport(structuredClone(steps), source, mode);
      onClose();
    } catch (err) {
      toast.error(`Gagal mengambil program: ${errorText(err)}`);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/25 p-4 backdrop-blur-sm" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-title"
        onClick={(e) => e.stopPropagation()}
        className="max-h-full w-full max-w-lg overflow-y-auto rounded-2xl border border-stroke bg-white p-5 shadow-2xl dark:border-strokedark dark:bg-boxdark"
      >
        <div className="mb-4 flex items-center justify-between">
          <h3 id="import-title" className="text-base font-semibold tracking-tight text-black dark:text-white">Impor langkah</h3>
          <button type="button" onClick={onClose} aria-label="Tutup" className="rounded-lg p-1.5 text-body hover:bg-gray-100 dark:text-bodydark dark:hover:bg-meta-4">
            <X className="h-4 w-4" />
          </button>
        </div>

        <ProgramPicker
          programs={programs}
          machines={machines}
          value={source}
          onChange={setSource}
          initialMachine={machineCode}
          excludeKey={excludeKey}
        />

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <Segmented
            label="Cara impor"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'REPLACE', label: 'Ganti semua', title: 'Langkah di editor diganti seluruhnya' },
              { value: 'APPEND', label: 'Tambahkan', title: 'Disisipkan sebelum Program End' },
            ]}
          />
          <button
            type="button"
            onClick={handleImport}
            disabled={!source || loading}
            className="h-9 rounded-lg bg-primary px-4 text-sm font-medium text-white transition-colors hover:bg-primary/90 disabled:opacity-40"
          >
            {loading ? 'Mengambil…' : 'Impor'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default ImportProgramModal;
