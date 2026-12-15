import { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { useToast } from '../context/ToastContext';
import { cleanMachine, errorText, WORKSPACE_MACHINES } from '../utils/programs';

const MACHINE_KEY = 'selected_dyeing_machine';

/** Daftar program, mesin terdaftar, dan mesin yang terakhir dipilih. */
export function usePrograms() {
  const { toast } = useToast();
  const [programs, setPrograms] = useState([]);
  const [machines, setMachines] = useState([]);
  const [loading, setLoading] = useState(true);
  const [storedMachine, setStoredMachine] = useState(() => cleanMachine(localStorage.getItem(MACHINE_KEY)));

  const fetchPrograms = useCallback(async () => {
    const res = await axios.get('/api/programs/');
    const list = Array.isArray(res.data) ? res.data : res.data?.programs || [];
    setPrograms(list);
    return list;
  }, []);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      await fetchPrograms();
    } catch (err) {
      toast.error(`Daftar program gagal dimuat: ${errorText(err)}`);
    } finally {
      setLoading(false);
    }
  }, [fetchPrograms, toast]);

  useEffect(() => {
    reload();
    axios
      .get('/api/machines/')
      .then((res) => setMachines(Array.isArray(res.data) ? res.data : []))
      .catch((err) => toast.error(`Daftar mesin gagal dimuat: ${errorText(err)}`));
  }, [reload, toast]);

  // Sebelum daftar mesin datang, pilihan tersimpan dipakai apa adanya
  const machine = useMemo(() => {
    const known = [...WORKSPACE_MACHINES, ...machines.map((m) => m.machine_no), ...programs.map((p) => p.machine_code)].map(cleanMachine);
    if (storedMachine && (machines.length === 0 || known.includes(storedMachine))) return storedMachine;
    return cleanMachine(machines[0]?.machine_no) || storedMachine;
  }, [machines, programs, storedMachine]);

  const setMachine = useCallback((code) => {
    const clean = cleanMachine(code);
    setStoredMachine(clean);
    localStorage.setItem(MACHINE_KEY, clean);
  }, []);

  return { programs, machines, loading, reload, fetchPrograms, machine, setMachine };
}
