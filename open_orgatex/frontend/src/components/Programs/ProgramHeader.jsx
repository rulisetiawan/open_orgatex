import React from 'react';
import { AlertTriangle, ArrowLeft, Check, Download, Save, Send } from 'lucide-react';
import { CONTROL } from '../UI/Segmented';
import MachineSelect from '../Machines/MachineSelect';
import { isValidProgramNo, prgFile } from '../../utils/programs';

export const TOOL_BUTTON = `${CONTROL} inline-flex shrink-0 items-center justify-center gap-1.5 px-3 disabled:opacity-50`;

/** Baris atas yang sama untuk Grid dan editor daftar langkah. */
const ProgramHeader = ({
  programNo, onProgramNo, programName, onProgramName,
  machines, machineCode, onMachine,
  invalid, loadingConfig, usesBaseline,
  onBack, backLabel = 'Kembali ke daftar program', onDownload, onSend, sending, onSave, isSaving, isDirty,
  children,
}) => {
  const badNo = !isValidProgramNo(programNo);
  return (
    <div className="rounded-2xl border border-stroke bg-white p-3 dark:border-strokedark dark:bg-boxdark">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={onBack} disabled={isSaving} title={backLabel} aria-label={backLabel} className={`${TOOL_BUTTON} w-8 !px-0`}>
          <ArrowLeft className="h-4 w-4" />
        </button>
        <input
          type="number"
          min={1}
          max={9999}
          value={programNo}
          onChange={(e) => onProgramNo(e.target.value)}
          aria-label="Nomor program"
          aria-invalid={badNo}
          title={badNo ? 'Nomor 1 sampai 9999' : prgFile(programNo)}
          className={`${CONTROL} w-20 px-3 tabular-nums outline-none focus:border-primary ${badNo ? '!border-danger' : ''}`}
        />
        <input
          type="text"
          value={programName}
          maxLength={20}
          onChange={(e) => onProgramName(e.target.value.toUpperCase())}
          aria-label="Nama program"
          placeholder="NAMA PROGRAM"
          className={`${CONTROL} min-w-[150px] max-w-[260px] flex-1 px-3 font-medium outline-none focus:border-primary`}
        />
        <MachineSelect machines={machines} value={machineCode} onChange={onMachine} className="w-28" />

        <div className="ml-auto flex flex-wrap items-center gap-2">
          {children}
          <button type="button" onClick={onDownload} title="Unduh .PRG" aria-label="Unduh .PRG" className={`${TOOL_BUTTON} w-8 !px-0`}>
            <Download className="h-3.5 w-3.5" />
          </button>
          <button type="button" onClick={onSend} disabled={sending} className={TOOL_BUTTON}>
            <Send className="h-3.5 w-3.5" />
            {sending ? 'Mengirim…' : `Kirim ke ${machineCode || 'mesin'}`}
          </button>
          <button
            type="button"
            onClick={onSave}
            disabled={isSaving || !isDirty}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-medium text-white transition-colors hover:bg-primary/90 disabled:opacity-40"
          >
            <Save className="h-3.5 w-3.5" />
            {isSaving ? 'Menyimpan…' : isDirty ? 'Simpan' : 'Tersimpan'}
          </button>
        </div>
      </div>

      <p className={`mt-2 flex items-start gap-1.5 px-1 text-[11px] ${invalid.length ? 'text-danger' : 'text-body dark:text-bodydark'}`}>
        {invalid.length ? <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" /> : <Check className="mt-px h-3.5 w-3.5 shrink-0" />}
        {loadingConfig
          ? `Memuat fungsi mesin ${machineCode}…`
          : invalid.length
            ? `${invalid.length} fungsi tidak ada di mesin ${machineCode}: ${invalid.slice(0, 5).map((i) => `langkah ${i.step_no} (F${i.function_id})`).join(', ')}${invalid.length > 5 ? ', …' : ''}. Ganti atau hapus sebelum menyimpan.`
            : usesBaseline
              ? `Mesin ${machineCode} belum punya berkas TYPECONF sendiri, jadi dipakai daftar fungsi acuan. Periksa sebelum mengirim.`
              : `Semua fungsi tersedia di mesin ${machineCode}.`}
      </p>
    </div>
  );
};

export default ProgramHeader;
