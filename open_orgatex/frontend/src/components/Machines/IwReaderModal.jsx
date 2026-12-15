import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Search, X } from 'lucide-react';
import Segmented, { CONTROL } from '../UI/Segmented';

// Sensor yang tetap ditampilkan walau nilainya 0 (suhu, level, air, tekanan, pompa, winch)
const KEY_REGISTERS = [1, 2, 10, 11, 12, 13, 15, 16, 21, 22, 25, 27, 28, 30, 34];

/** Membaca register IW (objek 1025) langsung dari controller, hanya saat dibuka atau ditekan muat ulang. */
const IwReaderModal = ({ machineNo, onClose }) => {
  const [registers, setRegisters] = useState([]);
  const [readAt, setReadAt] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [scope, setScope] = useState('MAIN');
  const [search, setSearch] = useState('');
  const requestRef = useRef(null);

  const read = useCallback(async () => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/logs/iw/${encodeURIComponent(machineNo)}?all_objects=false`, {
        signal: controller.signal,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
      if (!data.online) throw new Error(data.error || 'controller tidak menjawab');
      setRegisters(data.decoded_registers || []);
      setReadAt(new Date().toLocaleTimeString('id-ID'));
    } catch (err) {
      if (err.name === 'AbortError') return;
      setError(err.message);
    } finally {
      if (requestRef.current === controller) setLoading(false);
    }
  }, [machineNo]);

  useEffect(() => {
    read();
    return () => requestRef.current?.abort();
  }, [read]);

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const main = useMemo(
    () => registers.filter((r) => KEY_REGISTERS.includes(r.index) || (r.raw_val !== 0 && r.name !== `IW ${r.index}`)),
    [registers]
  );

  const q = search.trim().toLowerCase();
  const rows = (scope === 'MAIN' ? main : registers).filter(
    (r) => !q || `iw ${r.index} ${r.name} ${r.formatted}`.toLowerCase().includes(q)
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Nilai IW Mesin ${machineNo}`}
      onClick={onClose}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 animate-in fade-in"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-stroke bg-white shadow-2xl dark:border-strokedark dark:bg-boxdark"
      >
        <div className="flex items-start justify-between gap-3 px-5 pt-5">
          <div>
            <h3 className="text-base font-semibold text-black dark:text-white">Nilai IW · Mesin {machineNo}</h3>
            <p className="mt-0.5 text-xs text-body dark:text-bodydark">
              {loading ? 'Membaca dari controller…' : readAt ? `Terakhir dibaca pukul ${readAt}` : 'Belum terbaca'}
            </p>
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

        <div className="flex flex-wrap items-center gap-2 px-5 py-4">
          <Segmented
            label="Register yang ditampilkan"
            value={scope}
            onChange={setScope}
            options={[
              { value: 'MAIN', label: 'Utama', count: main.length },
              { value: 'ALL', label: 'Semua', count: registers.length },
            ]}
          />
          <div className="relative min-w-[140px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-gray-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Cari register"
              placeholder="Cari nama atau nomor IW"
              className={`${CONTROL} w-full pl-8 pr-3 outline-none focus:border-primary`}
            />
          </div>
          <button
            type="button"
            onClick={read}
            disabled={loading}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs text-white transition-colors hover:bg-primary/90 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Baca ulang
          </button>
        </div>

        {error && (
          <p role="alert" className="mx-5 mb-4 break-words rounded-xl bg-danger/10 px-3.5 py-2.5 text-xs text-danger">
            Gagal membaca Mesin {machineNo}: {error}
            {registers.length > 0 && '. Nilai di bawah adalah hasil bacaan sebelumnya.'}
          </p>
        )}

        <div className="min-h-[160px] overflow-y-auto border-t border-stroke dark:border-strokedark">
          {rows.length > 0 ? (
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-white text-body dark:bg-boxdark dark:text-bodydark">
                <tr>
                  <th className="w-20 px-5 py-2.5 font-normal">Register</th>
                  <th className="px-3 py-2.5 font-normal">Nama</th>
                  <th className="px-3 py-2.5 text-right font-normal">Mentah</th>
                  <th className="px-5 py-2.5 text-right font-normal">Nilai</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stroke dark:divide-strokedark">
                {rows.map((r) => (
                  <tr key={r.index}>
                    <td className="whitespace-nowrap px-5 py-2 text-body dark:text-bodydark">IW {r.index}</td>
                    <td className="px-3 py-2 text-black dark:text-white">{r.name}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-body dark:text-bodydark">{r.raw_val}</td>
                    <td
                      className={`whitespace-nowrap px-5 py-2 text-right tabular-nums ${
                        r.raw_val !== 0 ? 'font-medium text-primary dark:text-secondary' : 'text-body dark:text-bodydark'
                      }`}
                    >
                      {r.formatted}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="py-14 text-center text-xs text-body dark:text-bodydark">
              {loading ? 'Membaca…' : q ? 'Tidak ada register yang cocok.' : 'Belum ada nilai.'}
            </p>
          )}
        </div>
      </div>
    </div>
  );
};

export default IwReaderModal;
