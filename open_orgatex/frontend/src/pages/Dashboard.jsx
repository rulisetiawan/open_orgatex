import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import IwReaderModal from '../components/Machines/IwReaderModal';
import MachineIpLink from '../components/Machines/MachineIpLink';
import { useVisibilityInterval } from '../hooks/useVisibilityInterval';
import { AlertTriangle, Gauge, LayoutGrid, List, RefreshCw, Search, Server, WifiOff, X } from 'lucide-react';
import AlarmListModal from '../components/Machines/AlarmListModal';
import FtpFailureLogModal, { ftpCategory } from '../components/Machines/FtpFailureLogModal';
import RunningBatchModal from '../components/Machines/RunningBatchModal';
import Segmented, { CONTROL } from '../components/UI/Segmented';
import FunctionIcon from '../components/Programs/FunctionIcon';
import { getFunctionIconMeta } from '../utils/typeconfIcons';
import { OTHER_LANE, compareByLane, machineLane } from '../utils/machineLane';

const API_BASE = '/api';

const STATUS = {
  RUNNING: { label: 'Jalan', dot: 'bg-primary', pill: 'bg-primary/10 text-primary dark:bg-primary/25 dark:text-blue-200' },
  ONLINE: { label: 'Online', dot: 'bg-emerald-500', pill: 'bg-black/5 text-body dark:bg-white/10 dark:text-bodydark' },
  PAUSED: { label: 'Jeda', dot: 'bg-[#4F7DAB]', pill: 'bg-[#4F7DAB]/15 text-[#4F7DAB] dark:text-blue-200' },
  OFFLINE: { label: 'Offline', dot: 'bg-slate-300 dark:bg-slate-600', pill: 'bg-black/5 text-body dark:bg-white/10 dark:text-bodydark' },
  FTP_UNREACHABLE: { label: 'FTP tidak bisa diakses', dot: 'bg-danger', pill: 'bg-danger/10 text-danger' },
};
const statusOf = (s) => STATUS[s] || { label: s || '–', dot: 'bg-slate-300 dark:bg-slate-600', pill: 'bg-black/5 text-body dark:bg-white/10 dark:text-bodydark' };

const CARD = 'rounded-2xl border border-stroke bg-white dark:border-strokedark dark:bg-boxdark';
const TH = 'px-4 py-2.5 text-[11px] font-normal text-body dark:text-bodydark';
const TD = 'px-4 py-3';

const has = (v) => v != null && String(v).trim() !== '' && String(v).trim() !== '-';

/** Satu bentuk data mesin untuk tabel dan kartu; nilai yang tidak diketahui = null. */
const toRow = (m, live) => ({
  ...m,
  lane: machineLane(m.machine_no).lane,
  liveStatus: (live && live.status) || m.status || 'ONLINE',
  liveBatch: (live && has(live.batch_no) && live.batch_no) || (has(m.current_batch) && m.current_batch) || null,
  liveProgram: live && has(live.program_code) ? `${live.program_code}${has(live.program_name) ? ` · ${live.program_name}` : ''}` : null,
  liveTemp: live && live.current_temp != null ? Math.round(Number(live.current_temp) * 10) / 10 : m.current_temp != null ? Number(m.current_temp) : null,
  stepNo: (live && live.current_step) || m.current_step || null,
  stepName: (live && live.current_step_name) || null,
  funcId: (live && live.current_func_id) || null,
  liveCustomer: (live && live.customer) || '',
  activeAlarms: (live && live.active_alarms) || [],
  hasAlarm: Boolean(live && live.is_alarm_active),
});

const StepCell = ({ m, size = 20 }) => {
  if (!m.stepNo) return <span className="text-body dark:text-bodydark">–</span>;
  if (!m.stepName) return <span className="tabular-nums text-black dark:text-white">Langkah {m.stepNo}</span>;
  const meta = getFunctionIconMeta(m.funcId || 0, { name: m.stepName });
  return (
    <span className="flex min-w-0 items-center gap-2" title={`Langkah ${m.stepNo} · ${m.stepName}`}>
      <FunctionIcon meta={meta} size={size} />
      <span className="min-w-0 truncate text-black dark:text-white">{m.stepName}</span>
      <span className="shrink-0 tabular-nums text-body dark:text-bodydark">#{m.stepNo}</span>
    </span>
  );
};

const StatusPill = ({ m, onAlarm }) => {
  const st = statusOf(m.liveStatus);
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap">
      <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] ${st.pill}`}>
        <span className={`h-1.5 w-1.5 rounded-full ${st.dot}`} />
        {st.label}
      </span>
      {m.hasAlarm && (
        <button
          type="button"
          onClick={() => onAlarm(m)}
          title="Lihat alarm aktif"
          className="inline-flex items-center gap-1 rounded-full bg-danger px-2 py-0.5 text-[11px] text-white transition-opacity hover:opacity-85 focus:outline-none focus-visible:ring-2 focus-visible:ring-danger/40"
        >
          <AlertTriangle className="h-3 w-3" /> {m.activeAlarms.length > 1 ? `${m.activeAlarms.length} alarm` : 'Alarm'}
        </button>
      )}
    </span>
  );
};

const LaneBand = ({ lane, count, colSpan }) => {
  const content = (
    <span className="flex items-center gap-2.5 rounded-xl bg-primary/10 px-3 py-2 text-sm font-semibold text-primary dark:bg-primary/25 dark:text-blue-200">
      <span className="h-4 w-1 shrink-0 rounded-full bg-primary dark:bg-blue-300" />
      {lane === OTHER_LANE ? 'Lainnya' : `Lane ${lane}`}
      <span className="ml-auto text-[11px] font-normal tabular-nums">{count} mesin</span>
    </span>
  );
  return colSpan ? (
    <tr>
      <td colSpan={colSpan} className="px-2 pb-1 pt-3">{content}</td>
    </tr>
  ) : (
    <div className="col-span-full">{content}</div>
  );
};

const Dashboard = () => {
  const [iwMachine, setIwMachine] = useState(null);
  const closeIw = useCallback(() => setIwMachine(null), []);
  const [machines, setMachines] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [lastRefreshed, setLastRefreshed] = useState(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL'); // ALL | RUNNING | ALARM
  const [lane, setLane] = useState(() => localStorage.getItem('pp_lane') || 'ALL');
  const [viewMode, setViewMode] = useState('TABLE');
  const liveRef = useRef(new Map());
  const [alarmSource, setAlarmSource] = useState('da');
  const [alarmMachine, setAlarmMachine] = useState(null);
  const [ftpFailing, setFtpFailing] = useState(new Map());
  const [ftpLog, setFtpLog] = useState(null); // null = tertutup, string = saringan mesin
  const [runMachine, setRunMachine] = useState(null);
  // Klik di baris/kartu membuka proses yang sedang jalan; tombol dan link di dalamnya tetap bekerja sendiri
  const openRun = (e, m) => {
    if (!e.currentTarget.contains(e.target) || e.target.closest('a, button, input, select, [role="dialog"]')) return;
    setRunMachine(m);
  };

  useEffect(() => {
    localStorage.setItem('pp_lane', lane);
  }, [lane]);

  const fetchMachines = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}/machines/`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()).sort(compareByLane);
      setError('');
      // Tampilkan dulu dengan data live terakhir supaya tabel tidak kosong/berkedip
      setMachines(data.map((m) => toRow(m, liveRef.current.get(m.machine_no))));
      setLastRefreshed(new Date());

      // Satu permintaan untuk semua mesin (sebelumnya satu per mesin; mesin di urutan belakang sering kehabisan waktu)
      const [overview, ftp] = await Promise.all([
        fetch(`${API_BASE}/logs/live-overview`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch(`${API_BASE}/ftp/failure-log?days=1`).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]);
      if (overview?.machines) {
        Object.entries(overview.machines).forEach(([no, live]) => liveRef.current.set(no, live));
        setAlarmSource(overview.alarm_source || 'da');
      } else {
        setError('Data live mesin gagal dimuat; yang tampil data terakhir.');
      }
      if (ftp?.current) setFtpFailing(new Map(ftp.current.map((c) => [c.machine_no, c])));
      setMachines(data.map((m) => toRow(m, liveRef.current.get(m.machine_no))));
      setLastRefreshed(new Date());
    } catch (err) {
      setError(`Daftar mesin gagal dimuat (${err.message}).`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchMachines();
  }, [fetchMachines]);

  // Berhenti memperbarui saat tab browser tidak terlihat
  useVisibilityInterval(fetchMachines, 15000, true);

  const lanes = useMemo(() => {
    const counts = new Map();
    machines.forEach((m) => counts.set(m.lane, (counts.get(m.lane) || 0) + 1));
    return [...counts.entries()];
  }, [machines]);

  // Lane tersimpan yang sudah tidak ada (mis. mesin dihapus) kembali ke Semua
  const laneShown = lane === 'ALL' || machines.length === 0 || lanes.some(([l]) => l === lane) ? lane : 'ALL';
  const inLane = useMemo(() => (laneShown === 'ALL' ? machines : machines.filter((m) => m.lane === laneShown)), [machines, laneShown]);
  const runningCount = inLane.filter((m) => m.liveStatus === 'RUNNING').length;
  const alarmCount = inLane.filter((m) => m.hasAlarm).length;

  const filtered = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return inLane.filter((m) => {
      if (statusFilter === 'RUNNING' && m.liveStatus !== 'RUNNING') return false;
      if (statusFilter === 'ALARM' && !m.hasAlarm) return false;
      if (!term) return true;
      return [m.machine_no, m.display_name, m.liveBatch, m.liveProgram, m.ip_address, m.stepName, m.stepNo && `langkah ${m.stepNo}`].some((v) =>
        String(v || '').toLowerCase().includes(term)
      );
    });
  }, [inLane, statusFilter, searchTerm]);

  const groups = useMemo(() => {
    const g = new Map();
    filtered.forEach((m) => {
      if (!g.has(m.lane)) g.set(m.lane, []);
      g.get(m.lane).push(m);
    });
    return [...g.entries()];
  }, [filtered]);

  const resetFilters = () => {
    setSearchTerm('');
    setStatusFilter('ALL');
    setLane('ALL');
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-black dark:text-white">Process Picture</h2>
          <p className="mt-0.5 text-xs text-body dark:text-bodydark">Status, batch, dan langkah yang sedang jalan di setiap mesin celup, diperbarui tiap 15 detik.</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setFtpLog('')}
            className={`${CONTROL} inline-flex items-center gap-1.5 px-3 ${ftpFailing.size ? '!text-danger' : ''}`}
          >
            <WifiOff className="h-3.5 w-3.5" /> Log gagal FTP{ftpFailing.size ? ` · ${ftpFailing.size} mesin` : ''}
          </button>
          {lastRefreshed && (
            <span className="text-[11px] tabular-nums text-body dark:text-bodydark">
              {lastRefreshed.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
            </span>
          )}
          <button type="button" onClick={fetchMachines} disabled={loading} className={`${CONTROL} inline-flex items-center gap-1.5 px-3`}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Perbarui
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[
          ['Mesin', inLane.length, 'ALL'],
          ['Sedang jalan', runningCount, 'RUNNING'],
          ['Tidak jalan', inLane.length - runningCount, null],
          ['Alarm', alarmCount, 'ALARM'],
        ].map(([label, value, filter]) => {
          const active = filter && statusFilter === filter && filter !== 'ALL';
          const Tag = filter ? 'button' : 'div';
          return (
            <Tag
              key={label}
              {...(filter ? { type: 'button', 'aria-pressed': active, onClick: () => setStatusFilter(active || filter === 'ALL' ? 'ALL' : filter) } : {})}
              className={`${CARD} px-4 py-3 text-left transition-colors ${filter ? 'hover:border-primary/50' : ''} ${active ? '!border-primary ring-2 ring-primary/15' : ''}`}
            >
              <div className="text-[11px] text-body dark:text-bodydark">{label}</div>
              <div className={`mt-0.5 text-xl tabular-nums ${label === 'Alarm' && value > 0 ? 'text-danger' : label === 'Sedang jalan' ? 'text-primary' : 'text-black dark:text-white'}`}>{value}</div>
            </Tag>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label="Lane"
          value={laneShown}
          onChange={setLane}
          options={[
            { value: 'ALL', label: 'Semua', count: machines.length },
            ...lanes.map(([l, n]) => ({ value: l, label: l === OTHER_LANE ? 'Lainnya' : l, count: n, title: l === OTHER_LANE ? 'Mesin di luar pola lane' : `Lane ${l}` })),
          ]}
        />
        <Segmented
          label="Status"
          value={statusFilter}
          onChange={setStatusFilter}
          options={[
            { value: 'ALL', label: 'Semua' },
            { value: 'RUNNING', label: 'Jalan', count: runningCount },
            { value: 'ALARM', label: 'Alarm', count: alarmCount },
          ]}
        />
        <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-body dark:text-bodydark" />
          <input
            type="search"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Cari mesin, batch, program, langkah, IP"
            aria-label="Cari mesin"
            className={`${CONTROL} w-full pl-8 pr-7 outline-none focus:border-primary`}
          />
          {searchTerm && (
            <button type="button" onClick={() => setSearchTerm('')} aria-label="Hapus pencarian" className="absolute right-2 top-1/2 -translate-y-1/2 text-body hover:text-black dark:hover:text-white">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <div className="sm:ml-auto">
          <Segmented
            label="Tampilan"
            value={viewMode}
            onChange={setViewMode}
            options={[
              { value: 'TABLE', label: <List className="h-3.5 w-3.5" />, title: 'Tabel' },
              { value: 'GRID', label: <LayoutGrid className="h-3.5 w-3.5" />, title: 'Kartu' },
            ]}
          />
        </div>
      </div>

      {error && (
        <p className={`${CARD} flex items-center gap-2 p-4 text-xs text-danger`}>
          <AlertTriangle className="h-4 w-4" /> {error}
        </p>
      )}

      {loading && machines.length === 0 && (
        <div className={`${CARD} space-y-2 p-4`} role="status" aria-label="Memuat daftar mesin">
          {[1, 2, 3, 4, 5].map((r) => (
            <div key={r} className="h-10 animate-pulse rounded-lg bg-black/5 dark:bg-white/5" />
          ))}
        </div>
      )}

      {!loading && machines.length > 0 && filtered.length === 0 && (
        <div className={`${CARD} py-14 text-center`}>
          <Server className="mx-auto mb-2 h-8 w-8 text-body/40" />
          <p className="text-sm text-black dark:text-white">Tidak ada mesin yang cocok.</p>
          <button type="button" onClick={resetFilters} className={`${CONTROL} mt-3 px-3`}>
            Hapus filter
          </button>
        </div>
      )}

      {viewMode === 'TABLE' && filtered.length > 0 && (
        <div className={`${CARD} overflow-x-auto`}>
          <table className="w-full min-w-[900px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-stroke dark:border-strokedark">
                <th className={TH}>Mesin</th>
                <th className={TH}>Status</th>
                <th className={TH}>Batch</th>
                <th className={TH}>Program</th>
                <th className={TH}>Langkah</th>
                <th className={`${TH} text-right`}>Suhu</th>
                <th className={TH}>IP HMI</th>
                <th className="w-24" />
              </tr>
            </thead>
            <tbody>
              {groups.map(([l, items]) => (
                <React.Fragment key={l}>
                  <LaneBand lane={l} count={items.length} colSpan={8} />
                  {items.map((m) => (
                    <tr
                      key={m.machine_no}
                      tabIndex={0}
                      onClick={(e) => openRun(e, m)}
                      onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && setRunMachine(m)}
                      title="Klik untuk melihat proses yang sedang jalan"
                      className="cursor-pointer border-b border-stroke/70 transition-colors last:border-0 hover:bg-primary/5 focus:bg-primary/5 focus:outline-none dark:border-strokedark/70 dark:hover:bg-primary/10"
                    >
                      <td className={TD}>
                        <div className="flex items-center gap-2.5">
                          <span className={`h-2 w-2 shrink-0 rounded-full ${statusOf(m.liveStatus).dot}`} />
                          <div className="min-w-0">
                            <div className="text-[13px] font-medium text-black dark:text-white">{m.machine_no}</div>
                            <div className="truncate text-[11px] text-body dark:text-bodydark">
                              {has(m.display_name) && m.display_name !== m.machine_no ? m.display_name : m.controller_type || '–'}
                            </div>
                            {ftpFailing.has(m.machine_no) && (
                              <button
                                type="button"
                                onClick={() => setFtpLog(m.machine_no)}
                                title={ftpFailing.get(m.machine_no).detail || ''}
                                className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-danger hover:underline"
                              >
                                <WifiOff className="h-3 w-3" /> FTP: {ftpCategory(ftpFailing.get(m.machine_no).category)}
                              </button>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className={TD}><StatusPill m={m} onAlarm={setAlarmMachine} /></td>
                      <td className={`${TD} tabular-nums text-black dark:text-white`}>{m.liveBatch || '–'}</td>
                      <td className={TD}>
                        <span className="block max-w-[260px] truncate text-black dark:text-white" title={m.liveProgram || ''}>{m.liveProgram || '–'}</span>
                      </td>
                      <td className={`${TD} max-w-[260px]`}><StepCell m={m} /></td>
                      <td className={`${TD} text-right tabular-nums whitespace-nowrap text-black dark:text-white`}>{m.liveTemp != null ? `${m.liveTemp} °C` : '–'}</td>
                      <td className={`${TD} tabular-nums`}>
                        <MachineIpLink
                          ip={m.ip_address}
                          machineNo={m.machine_no}
                          displayName={m.display_name}
                          controllerType={m.controller_type}
                          customer={m.liveCustomer}
                          program={m.liveProgram || ''}
                          batchNo={m.liveBatch || ''}
                          className="text-xs"
                        />
                      </td>
                      <td className={`${TD} text-right`}>
                        <button
                          type="button"
                          onClick={() => setIwMachine(m.machine_no)}
                          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1 text-xs text-primary hover:bg-primary/10"
                        >
                          <Gauge className="h-3.5 w-3.5" /> Baca IW
                        </button>
                      </td>
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {viewMode === 'GRID' && filtered.length > 0 && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {groups.map(([l, items]) => (
            <React.Fragment key={l}>
              <LaneBand lane={l} count={items.length} />
              {items.map((m) => (
                <div
                  key={m.machine_no}
                  tabIndex={0}
                  onClick={(e) => openRun(e, m)}
                  onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && setRunMachine(m)}
                  className={`${CARD} cursor-pointer p-4 transition-shadow hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-base font-semibold text-black dark:text-white">{m.machine_no}</div>
                      <div className="truncate text-[11px] text-body dark:text-bodydark">{has(m.display_name) ? m.display_name : m.controller_type || '–'}</div>
                    </div>
                    <StatusPill m={m} onAlarm={setAlarmMachine} />
                  </div>
                  <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
                    <div>
                      <dt className="text-[11px] text-body dark:text-bodydark">Batch</dt>
                      <dd className="tabular-nums text-black dark:text-white">{m.liveBatch || '–'}</dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-body dark:text-bodydark">Suhu</dt>
                      <dd className="tabular-nums text-black dark:text-white">{m.liveTemp != null ? `${m.liveTemp} °C` : '–'}</dd>
                    </div>
                    <div className="col-span-2">
                      <dt className="text-[11px] text-body dark:text-bodydark">Program</dt>
                      <dd className="truncate text-black dark:text-white">{m.liveProgram || '–'}</dd>
                    </div>
                    <div className="col-span-2">
                      <dt className="mb-0.5 text-[11px] text-body dark:text-bodydark">Langkah</dt>
                      <dd><StepCell m={m} size={22} /></dd>
                    </div>
                  </dl>
                  <div className="mt-3 flex items-center justify-between border-t border-stroke pt-2 dark:border-strokedark">
                    <MachineIpLink
                          ip={m.ip_address}
                          machineNo={m.machine_no}
                          displayName={m.display_name}
                          controllerType={m.controller_type}
                          customer={m.liveCustomer}
                          program={m.liveProgram || ''}
                          batchNo={m.liveBatch || ''}
                          className="text-[11px]"
                        />
                    <button type="button" onClick={() => setIwMachine(m.machine_no)} className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-primary hover:bg-primary/10">
                      <Gauge className="h-3.5 w-3.5" /> Baca IW
                    </button>
                  </div>
                </div>
              ))}
            </React.Fragment>
          ))}
        </div>
      )}

      {iwMachine && <IwReaderModal machineNo={iwMachine} onClose={closeIw} />}
      {alarmMachine && <AlarmListModal machine={alarmMachine} source={alarmSource} onClose={() => setAlarmMachine(null)} />}
      {runMachine && <RunningBatchModal machine={runMachine} onClose={() => setRunMachine(null)} />}
      {ftpLog !== null && <FtpFailureLogModal initialMachine={ftpLog} onClose={() => setFtpLog(null)} />}
    </div>
  );
};

export default Dashboard;
