import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Loader2, Search } from 'lucide-react';
import Dialog from '../UI/Dialog';
import Segmented, { CONTROL } from '../UI/Segmented';
import { compareByLane } from '../../utils/machineLane';

export const FTP_CATEGORY = {
  FTP_LOGIN_FAILED: 'Login ditolak',
  FTP_421_TOO_MANY_CONN: 'Koneksi penuh (421)',
  FTP_TIMEOUT: 'Tidak merespons',
  FTP_CONNECTION_REFUSED: 'Koneksi ditolak',
  FTP_UNREACHABLE: 'Tidak terjangkau',
  STATUS_ACT_MISSING: 'STATUS.ACT tidak ada',
  NO_WORKER_DATA: 'Belum ada laporan worker',
};
export const ftpCategory = (c) => FTP_CATEGORY[c] || String(c || 'Tidak diketahui').replace(/_/g, ' ').toLowerCase();

const toDate = (s) => (s ? new Date(s) : null);
const fmt = (s) => {
  const d = toDate(s);
  return d && !Number.isNaN(d.getTime())
    ? d.toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    : '–';
};
const dur = (sec) => {
  if (sec == null) return '–';
  if (sec < 60) return `${sec} dtk`;
  if (sec < 3600) return `${Math.round(sec / 60)} mnt`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} j ${Math.round((sec % 3600) / 60)} m`;
  return `${Math.floor(sec / 86400)} hr ${Math.floor((sec % 86400) / 3600)} j`;
};
const since = (s) => (s ? dur(Math.max(0, Math.round((Date.now() - new Date(s).getTime()) / 1000))) : null);

const TH = 'px-3 py-2 text-[11px] font-normal text-body dark:text-bodydark';
const TD = 'px-3 py-2.5 align-top';

/** Mesin yang sedang gagal dibaca lewat FTP dan riwayat kapan saja gagal. */
const FtpFailureLogModal = ({ initialMachine = '', onClose }) => {
  const [days, setDays] = useState('7');
  const [q, setQ] = useState(initialMachine);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let off = false;
    setError('');
    fetch(`/api/ftp/failure-log?days=${days}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d) => !off && setData(d))
      .catch((e) => !off && setError(`Log FTP gagal dimuat (${e.message}).`));
    return () => {
      off = true;
    };
  }, [days]);

  const term = q.trim().toUpperCase();
  const match = (m) => !term || String(m || '').toUpperCase().includes(term);
  const current = useMemo(() => (data?.current || []).filter((c) => match(c.machine_no)).sort(compareByLane), [data, term]); // eslint-disable-line react-hooks/exhaustive-deps
  const episodes = useMemo(() => (data?.episodes || []).filter((e) => match(e.machine_no)), [data, term]); // eslint-disable-line react-hooks/exhaustive-deps
  const perMachine = useMemo(() => {
    const m = new Map();
    episodes.forEach((e) => m.set(e.machine_no, (m.get(e.machine_no) || 0) + 1));
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [episodes]);

  return (
    <Dialog
      title="Log gagal baca FTP"
      subtitle={
        data?.recording_since
          ? `Riwayat dicatat aplikasi ini sejak ${fmt(data.recording_since)}, diperiksa tiap 60 detik.`
          : 'Riwayat mulai dicatat saat aplikasi berjalan; status terkini dibaca dari laporan da-batch-worker.'
      }
      width="max-w-4xl"
      onClose={onClose}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label="Rentang"
          value={days}
          onChange={setDays}
          options={[
            { value: '1', label: '24 jam' },
            { value: '7', label: '7 hari' },
            { value: '30', label: '30 hari' },
            { value: '0', label: 'Semua' },
          ]}
        />
        <div className="relative w-40">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-body" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Mesin" aria-label="Saring mesin" className={`${CONTROL} w-full pl-8 pr-2 outline-none focus:border-primary`} />
        </div>
      </div>

      {error && (
        <p className="mt-4 flex items-center gap-2 text-xs text-danger">
          <AlertTriangle className="h-4 w-4" /> {error}
        </p>
      )}
      {!data && !error && (
        <p className="flex items-center justify-center gap-2 py-12 text-xs text-body dark:text-bodydark">
          <Loader2 className="h-4 w-4 animate-spin text-primary" /> Memuat…
        </p>
      )}

      {data && (
        <>
          <h4 className="mt-5 text-sm font-medium text-black dark:text-white">
            Sedang gagal <span className="text-xs font-normal text-body dark:text-bodydark">{current.length} mesin</span>
          </h4>
          <div className="mt-2 overflow-x-auto rounded-xl border border-stroke dark:border-strokedark">
            <table className="w-full min-w-[640px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-stroke dark:border-strokedark">
                  <th className={TH}>Mesin</th>
                  <th className={TH}>Penyebab</th>
                  <th className={TH}>Terakhir berhasil</th>
                  <th className={TH}>Terakhir dicoba</th>
                </tr>
              </thead>
              <tbody>
                {current.map((c) => (
                  <tr key={c.machine_no} className="border-b border-stroke/70 last:border-0 dark:border-strokedark/70">
                    <td className={`${TD} text-black dark:text-white`}>
                      {c.machine_no}
                      <div className="text-[11px] tabular-nums text-body dark:text-bodydark">{c.ip_address || ''}</div>
                    </td>
                    <td className={TD}>
                      <span className="text-danger">{ftpCategory(c.category)}</span>
                      {c.detail && <div className="max-w-[280px] truncate text-[11px] text-body dark:text-bodydark" title={c.detail}>{c.detail}</div>}
                    </td>
                    <td className={`${TD} tabular-nums text-black dark:text-white`}>
                      {c.last_success_at ? (
                        <>
                          {fmt(c.last_success_at)}
                          <div className="text-[11px] text-body dark:text-bodydark">{since(c.last_success_at)} lalu</div>
                        </>
                      ) : (
                        <span className="text-body dark:text-bodydark">Belum pernah berhasil</span>
                      )}
                    </td>
                    <td className={`${TD} tabular-nums text-body dark:text-bodydark`}>{fmt(c.last_checked_at)}</td>
                  </tr>
                ))}
                {current.length === 0 && (
                  <tr>
                    <td colSpan={4} className={`${TD} py-6 text-center text-body dark:text-bodydark`}>Semua mesin terbaca.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="mt-6 flex flex-wrap items-baseline gap-2">
            <h4 className="text-sm font-medium text-black dark:text-white">Riwayat</h4>
            <span className="text-xs text-body dark:text-bodydark">{episodes.length} kejadian</span>
            {perMachine.length > 0 && (
              <span className="text-[11px] text-body dark:text-bodydark">
                · paling sering: {perMachine.slice(0, 5).map(([m, n]) => `${m} (${n}×)`).join(', ')}
              </span>
            )}
          </div>
          <div className="mt-2 overflow-x-auto rounded-xl border border-stroke dark:border-strokedark">
            <table className="w-full min-w-[640px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-stroke dark:border-strokedark">
                  <th className={TH}>Mesin</th>
                  <th className={TH}>Mulai gagal</th>
                  <th className={TH}>Pulih</th>
                  <th className={`${TH} text-right`}>Lama</th>
                  <th className={TH}>Penyebab</th>
                </tr>
              </thead>
              <tbody>
                {episodes.map((e, i) => (
                  <tr key={`${e.machine_no}-${e.started_at}-${i}`} className="border-b border-stroke/70 last:border-0 dark:border-strokedark/70">
                    <td className={`${TD} text-black dark:text-white`}>{e.machine_no}</td>
                    <td className={`${TD} tabular-nums text-black dark:text-white`}>
                      {e.start_known ? fmt(e.started_at) : <span title="Mesin sudah gagal saat pencatatan dimulai">sebelum {fmt(e.started_at)}</span>}
                    </td>
                    <td className={`${TD} tabular-nums`}>{e.ongoing ? <span className="text-danger">Masih gagal</span> : <span className="text-black dark:text-white">{fmt(e.ended_at)}</span>}</td>
                    <td className={`${TD} text-right tabular-nums text-black dark:text-white`}>
                      {e.start_known ? dur(e.duration_seconds) : `> ${dur(e.duration_seconds)}`}
                    </td>
                    <td className={TD}>{(e.categories || []).map(ftpCategory).join(', ')}</td>
                  </tr>
                ))}
                {episodes.length === 0 && (
                  <tr>
                    <td colSpan={5} className={`${TD} py-6 text-center text-body dark:text-bodydark`}>
                      {data.recording_since ? 'Tidak ada kegagalan tercatat di rentang ini.' : 'Belum ada catatan. Riwayat terisi setelah aplikasi berjalan beberapa menit.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Dialog>
  );
};

export default FtpFailureLogModal;
