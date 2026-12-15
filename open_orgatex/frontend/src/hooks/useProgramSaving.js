import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { useToast } from '../context/ToastContext';
import { errorText, isValidProgramNo, prgFile, programKey, reindexSteps } from '../utils/programs';

const snapshotOf = (p) =>
  JSON.stringify({ no: String(p.programNo), name: p.programName, machine: p.machineCode, steps: p.steps });

/**
 * Simpan, penanda perubahan, dan pengaman keluar untuk Grid maupun editor daftar langkah.
 * Panggil markLoaded(program) setelah membuka program tersimpan, markNew() untuk draf baru.
 */
export function useProgramSaving({ active = true, programNo, programName, machineCode, steps, invalidCount, fetchPrograms, onSaved }) {
  const { toast, confirm } = useToast();
  const [baseline, setBaseline] = useState('');
  const [originKey, setOriginKey] = useState(null);
  const [isSaving, setIsSaving] = useState(false);
  const [prgError, setPrgError] = useState(null);
  const navigate = useNavigate();

  const snapshot = useMemo(
    () => snapshotOf({ programNo, programName, machineCode, steps }),
    [programNo, programName, machineCode, steps]
  );
  const isDirty = active && snapshot !== baseline;

  const markLoaded = useCallback((p) => {
    setBaseline(snapshotOf(p));
    setOriginKey(programKey(p.machineCode, p.programNo));
    setPrgError(null);
  }, []);
  const markNew = useCallback(() => {
    setBaseline('');
    setOriginKey(null);
  }, []);

  // Menutup/memuat ulang tab hanya bisa dicegah dengan peringatan bawaan browser
  useEffect(() => {
    if (!isDirty) return undefined;
    const warn = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [isDirty]);

  /** 'ready' (tersimpan + .PRG siap), 'saved' (tersimpan, .PRG gagal), atau false. */
  const save = async () => {
    if (!isValidProgramNo(programNo)) {
      toast.error('Nomor program harus antara 1 sampai 9999.');
      return false;
    }
    if (!machineCode) {
      toast.error('Pilih mesin dulu.');
      return false;
    }
    if (invalidCount > 0) {
      toast.error(`${invalidCount} fungsi tidak ada di mesin ${machineCode}. Ganti atau hapus dulu.`);
      return false;
    }
    const no = Number(programNo);
    const key = programKey(machineCode, no);
    setIsSaving(true);
    try {
      if (key !== originKey) {
        const existing = (await fetchPrograms()).find((p) => programKey(p.machine_code, p.program_number) === key);
        if (existing) {
          const ok = await confirm(
            `Nomor ${no} di mesin ${machineCode} sudah dipakai "${existing.program_name}". Menyimpan akan mengganti isinya.`,
            { title: 'Timpa program lain?', confirmText: 'Timpa', danger: true }
          );
          if (!ok) return false;
        }
      }
      await axios.post('/api/programs/', {
        program_no: no,
        program_name: (programName || `PROGRAM ${no}`).trim().toUpperCase(),
        machine_code: machineCode,
        sub_programs: [],
        steps: reindexSteps(steps),
      });
      setBaseline(snapshot);
      setOriginKey(key);
      // Simpan tidak melaporkan bila .PRG gagal dibuat, padahal berkas itulah yang dikirim ke mesin
      const failure = await axios
        .post(`/api/programs/compile/${no}`, null, { params: { machine_code: machineCode } })
        .then(() => null, errorText);
      setPrgError(failure);
      if (failure) toast.warning(`Program tersimpan, tetapi ${prgFile(no)} gagal dibuat: ${failure}`);
      else toast.success(`${prgFile(no)} tersimpan untuk mesin ${machineCode}.`);
      onSaved?.({ programNo: no, machineCode });
      return failure ? 'saved' : 'ready';
    } catch (err) {
      toast.error(`Gagal menyimpan: ${errorText(err)}`);
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  /** Jalankan next() setelah perubahan disimpan atau sengaja dibuang; batal = tetap di editor. */
  const leave = async (next) => {
    if (isDirty) {
      const choice = await confirm(`Program ${programNo} (mesin ${machineCode}) punya perubahan yang belum disimpan.`, {
        title: 'Simpan perubahan?',
        confirmText: 'Simpan',
        discardText: 'Jangan simpan',
      });
      if (!choice) return;
      if (choice === true && !(await save())) return;
    }
    next();
  };

  // Menu samping dan tautan lain juga melewati popup simpan
  const leaveRef = useRef(leave);
  leaveRef.current = leave;
  useEffect(() => {
    if (!isDirty) return undefined;
    const onClick = (e) => {
      const link = e.target.closest?.('a[href]');
      if (!link || link.target || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (link.origin !== window.location.origin || link.hasAttribute('download')) return;
      e.preventDefault();
      e.stopPropagation();
      leaveRef.current(() => navigate(link.pathname + link.search));
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [isDirty, navigate]);

  /** Unduh dan kirim memakai versi tersimpan, jadi perubahan harus disimpan dulu. */
  const ensureSaved = async () => {
    if (!isDirty && prgError) {
      toast.error(`${prgFile(programNo)} belum berhasil dibuat: ${prgError}`);
      return false;
    }
    if (!isDirty) return true;
    const ok = await confirm('Yang diunduh atau dikirim adalah versi tersimpan. Simpan perubahan ini dulu?', {
      title: 'Simpan dulu?',
      confirmText: 'Simpan & lanjut',
    });
    return ok ? (await save()) === 'ready' : false;
  };

  return { isDirty, isSaving, save, leave, ensureSaved, markLoaded, markNew };
}
