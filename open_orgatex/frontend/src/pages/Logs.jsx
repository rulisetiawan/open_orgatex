import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, ChevronDown, ExternalLink, Loader2, RefreshCw, Search, X } from 'lucide-react';
import api, { getApiErrorMessage } from '../services/api';
import Segmented, { CONTROL } from '../components/UI/Segmented';
import MachineSelect from '../components/Machines/MachineSelect';
import BatchTrendChart, { TREND_SERIES } from '../components/Charts/BatchTrendChart';
import FunctionIcon from '../components/Programs/FunctionIcon';
import { getFunctionIconMeta } from '../utils/typeconfIcons';
import { decimateIndexes, formatClock, formatDateTime, formatDuration, parseTs } from '../utils/batchTrend';

const PAGE = 100;
const PERIODS = [
  { value: '7', label: '7 hari' },
  { value: '30', label: '30 hari' },
  { value: '90', label: '90 hari' },
  { value: '0', label: 'Semua' },
];
const CARD = 'rounded-2xl border border-stroke bg-white dark:border-strokedark dark:bg-boxdark';
const TH = 'px-4 py-2 text-[11px] font-normal text-body dark:text-bodydark';
const TD = 'border-t border-stroke px-4 py-2.5 dark:border-strokedark';
const dash = (v) => (v == null || v === '' || v === '-' ? '–' : v);
const temp = (v) => (v == null ? '–' : `${Number(v).toFixed(1)} °C`);
const minutes = (m) => (m == null ? '–' : formatDuration(Number(m) * 60));
// Langkah dianggap lambat bila lewat 10% dan minimal 2 menit dari waktu programnya
const isSlow = (actual, target) => actual != null && target > 0 && actual > target * 1.1 && actual - target >= 2;

/** Riwayat batch dari dashboard DA: daftar, lalu tren, langkah, dan alarm satu batch. */
const Logs = () => {
  const [params, setParams] = useSearchParams();
  const selected = params.get('batch');
  const update = useCallback(
    (patch) =>
      setParams((prev) => {
        const next = new URLSearchParams(prev);
        Object.entries(patch).forEach(([k, v]) => (v == null || v === '' ? next.delete(k) : next.set(k, v)));
        return next;
      }),
    [setParams]
  );

  return (
    <div className="space-y-4">
      {selected ? <BatchView id={selected} onBack={() => update({ batch: null })} /> : <HistoryList params={params} update={update} />}
    </div>
  );
};

/* ------------------------------------------------------------------ Daftar */

const HistoryList = ({ params, update }) => {
  const machine = params.get('mesin') || 'ALL';
  const days = params.get('hari') || '30';
  const query = params.get('q') || '';
  const cleaning = params.get('cuci') === '1';
  const [text, setText] = useState(query);
  const [machines, setMachines] = useState([]);
  const [rows, setRows] = useState([]);
  const [hasMore, setHasMore] = useState(false);
  const [state, setState] = useState('loading');
  const [error, setError] = useState('');
  const request = useRef(0);

  useEffect(() => {
    api.get('/machines/').then((r) => setMachines(Array.isArray(r.data) ? r.data : []), () => setMachines([]));
  }, []);

  // Ketikan dikirim setelah berhenti sebentar, bukan setiap huruf
  useEffect(() => {
    const t = setTimeout(() => text !== query && update({ q: text.trim() || null }), 350);
    return () => clearTimeout(t);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(
    async (offset = 0) => {
      const id = ++request.current;
      setState(offset ? 'more' : 'loading');
      try {
        const { data } = await api.get('/da-history/batches', {
          params: {
            machine_no: machine === 'ALL' ? undefined : machine,
            search: query || undefined,
            days,
            include_cleaning: cleaning || undefined,
            status: 'finished',
            limit: PAGE,
            offset,
          },
        });
        if (id !== request.current) return;
        setRows((prev) => (offset ? [...prev, ...(data.batches || [])] : data.batches || []));
        setHasMore(Boolean(data.has_more));
        setState('ready');
      } catch (err) {
        if (id !== request.current) return;
        setError(getApiErrorMessage(err, 'Riwayat batch dari DA gagal dimuat.'));
        setState('error');
      }
    },
    [machine, days, query, cleaning]
  );
  useEffect(() => {
    load(0);
  }, [load]);

  const periodLabel = PERIODS.find((p) => p.value === days)?.label;

  return (
    <>
      <div>
        <h2 className="text-xl font-semibold tracking-tight text-black dark:text-white">Riwayat Batch</h2>
        <p className="mt-0.5 text-xs text-body dark:text-bodydark">Batch yang sudah selesai, dari dashboard DA. Batch yang sedang jalan ada di Process Picture; klik mesinnya.</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Rentang waktu" options={PERIODS} value={days} onChange={(v) => update({ hari: v === '30' ? null : v })} />
        <MachineSelect machines={machines} value={machine} onChange={(v) => update({ mesin: v === 'ALL' ? null : v })} allowAll className="w-36" />
        <label className="relative min-w-[220px] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-body dark:text-bodydark" />
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Cari batch, program, customer, kain"
            aria-label="Cari batch"
            className={`${CONTROL} w-full pl-8 pr-8 outline-none focus:border-primary`}
          />
          {text && (
            <button type="button" onClick={() => setText('')} aria-label="Hapus pencarian" className="absolute right-2 top-1/2 -translate-y-1/2 text-body hover:text-black dark:text-bodydark dark:hover:text-white">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </label>
        <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-body dark:text-bodydark">
          <input type="checkbox" checked={cleaning} onChange={(e) => update({ cuci: e.target.checked ? '1' : null })} className="h-3.5 w-3.5 accent-primary" />
          Termasuk cuci mesin
        </label>
        <button type="button" onClick={() => load(0)} title="Muat ulang" aria-label="Muat ulang" className={`${CONTROL} inline-flex w-8 items-center justify-center sm:ml-auto`}>
          <RefreshCw className={`h-3.5 w-3.5 ${state === 'loading' ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <div className={`${CARD} overflow-hidden`}>
        {state === 'error' ? (
          <p className="flex items-center justify-center gap-2 p-10 text-xs text-danger">
            <AlertTriangle className="h-4 w-4" /> {error}
          </p>
        ) : state === 'loading' && rows.length === 0 ? (
          <p className="p-10 text-center text-xs text-body dark:text-bodydark">Memuat riwayat…</p>
        ) : rows.length === 0 ? (
          <p className="p-10 text-center text-xs text-body dark:text-bodydark">
            Tidak ada batch {days !== '0' ? `dalam ${periodLabel} terakhir` : ''}
            {query ? ` yang cocok dengan "${query}"` : ''}.{days !== '0' && ' Coba rentang yang lebih panjang.'}
          </p>
        ) : (
          <div className={`overflow-x-auto ${state === 'loading' ? 'opacity-60' : ''}`}>
            <table className="w-full min-w-[820px] border-collapse text-left text-xs">
              <thead>
                <tr>
                  <th className={TH}>Batch</th>
                  <th className={TH}>Mesin</th>
                  <th className={TH}>Program</th>
                  <th className={TH}>Customer · kain · warna</th>
                  <th className={TH}>Mulai</th>
                  <th className={`${TH} text-right`}>Durasi / target</th>
                  <th className={`${TH} text-right`}>Alarm</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((b) => {
                  const actualMin = b.duration_seconds != null ? b.duration_seconds / 60 : null;
                  const slow = !b.running && isSlow(actualMin, b.target_minutes);
                  return (
                    <tr
                      key={b.run_id}
                      tabIndex={0}
                      onClick={() => update({ batch: b.run_id })}
                      onKeyDown={(e) => e.key === 'Enter' && update({ batch: b.run_id })}
                      className="cursor-pointer transition-colors hover:bg-primary/5 focus:bg-primary/5 focus:outline-none dark:hover:bg-primary/10"
                    >
                      <td className={TD}>
                        <div className="font-medium text-black dark:text-white">{dash(b.batch_no)}</div>
                        {b.running && <div className="text-[11px] text-primary">sedang jalan</div>}
                      </td>
                      <td className={`${TD} text-black dark:text-white`}>{b.machine_no}</td>
                      <td className={TD}>
                        <div className="max-w-[220px] truncate text-black dark:text-white" title={b.program_name || ''}>{dash(b.program_name)}</div>
                      </td>
                      <td className={TD}>
                        <div className="max-w-[220px] truncate text-black dark:text-white" title={b.customer || ''}>{dash(b.customer)}</div>
                        <div className="max-w-[220px] truncate text-[11px] text-body dark:text-bodydark">
                          {[b.fabric_type, b.color_name].filter((x) => x && x !== '-').join(' · ') || '–'}
                        </div>
                      </td>
                      <td className={`${TD} whitespace-nowrap tabular-nums text-black dark:text-white`}>{formatDateTime(parseTs(b.started_at))}</td>
                      <td className={`${TD} whitespace-nowrap text-right tabular-nums`}>
                        <span className={slow ? 'text-danger' : 'text-black dark:text-white'}>{formatDuration(b.duration_seconds)}</span>
                        <span className="text-body dark:text-bodydark"> / {minutes(b.target_minutes)}</span>
                      </td>
                      <td className={`${TD} text-right tabular-nums ${b.alarm_count ? 'text-danger' : 'text-body dark:text-bodydark'}`}>{b.alarm_count || '–'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {hasMore && state !== 'error' && (
          <div className="border-t border-stroke p-2 text-center dark:border-strokedark">
            <button type="button" onClick={() => load(rows.length)} disabled={state === 'more'} className={`${CONTROL} px-4`}>
              {state === 'more' ? 'Memuat…' : 'Tampilkan lagi'}
            </button>
          </div>
        )}
      </div>
    </>
  );
};

/* ------------------------------------------------------------------ Detail */

const stepMeta = (s) => (s.func_id || s.name ? getFunctionIconMeta(s.func_id, s.name ? { name: s.name } : null) : null);

/** Detail satu batch DA. Dipakai juga di Process Picture untuk batch yang sedang jalan. */
export const BatchView = ({ id, onBack }) => {
  const [batch, setBatch] = useState(null);
  const [error, setError] = useState('');
  const [stepNo, setStepNo] = useState(null);
  const [zoom, setZoom] = useState(true);
  const [visible, setVisible] = useState(['pv', 'sp']);
  const [showSkipped, setShowSkipped] = useState(false);
  const chartRef = useRef(null);

  useEffect(() => {
    let off = false;
    setBatch(null);
    setError('');
    setStepNo(null);
    api
      .get(`/da-history/batches/${encodeURIComponent(id)}`)
      .then((r) => !off && setBatch(r.data))
      .catch((err) => !off && setError(getApiErrorMessage(err, 'Detail batch dari DA gagal dimuat.')));
    return () => {
      off = true;
    };
  }, [id]);

  // Batch yang masih jalan diperbarui tiap menit tanpa mengosongkan tampilan
  const running = Boolean(batch?.running);
  useEffect(() => {
    if (!running) return undefined;
    const t = setInterval(() => {
      if (document.hidden) return;
      api.get(`/da-history/batches/${encodeURIComponent(id)}`).then((r) => setBatch(r.data), () => {});
    }, 60000);
    return () => clearInterval(t);
  }, [id, running]);

  const steps = useMemo(
    () =>
      (batch?.steps || []).map((s) => {
        const meta = stepMeta(s);
        return {
          ...s,
          no: Number(s.no),
          meta,
          ran: Boolean(s.started_at) || s.actual_minutes > 0,
          isTemp: meta?.group === 'Suhu' && Number(s.sv) > 0,
          start: parseTs(s.started_at),
          end: parseTs(s.ended_at),
        };
      }),
    [batch]
  );
  const ranCount = steps.filter((s) => s.ran).length;
  const shownSteps = showSkipped ? steps : steps.filter((s) => s.ran);

  // Nomor langkah per waktu: dari tag langkah DA, kalau kosong dari jam mulai langkah
  const stepByTime = useMemo(() => steps.filter((s) => Number.isFinite(s.start)).sort((a, b) => a.start - b.start), [steps]);
  const stepAtTime = useCallback(
    (ms) => {
      let found = null;
      for (const s of stepByTime) {
        if (s.start <= ms) found = s;
        else break;
      }
      return found;
    },
    [stepByTime]
  );

  const trend = useMemo(() => {
    const rows = batch?.trend || [];
    const num = (v) => (v == null ? null : Number(v));
    const t = rows.map((p) => parseTs(p.timestamp));
    const stepNos = rows.map((p, i) => (p.step != null && Number(p.step) > 0 ? Number(p.step) : stepAtTime(t[i])?.no ?? null));
    const byNo = new Map(steps.map((s) => [s.no, s]));
    const pv = rows.map((p) => num(p.pv));
    const keep = decimateIndexes(pv.map((v) => v ?? 0));
    const at = keep ? (arr) => keep.map((i) => arr[i]) : (arr) => arr;
    return {
      t: at(t),
      pv: at(pv),
      // Setpoint hanya ditampilkan pada langkah pengatur suhu, diambil dari SV program
      sp: at(stepNos.map((no) => (byNo.get(no)?.isTemp ? Number(byNo.get(no).sv) : null))),
      pump: at(rows.map((p) => num(p.pump))),
      level: at(rows.map((p) => num(p.level))),
      t2: [],
      reel: [],
      pressure: [],
      total: rows.length,
      stepAt: { t, no: stepNos },
    };
  }, [batch, steps, stepAtTime]);

  const stepOf = useCallback(
    (ms) => {
      const { t, no } = trend.stepAt;
      let lo = 0;
      let hi = t.length - 1;
      if (hi < 0) return null;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (t[mid] <= ms) lo = mid;
        else hi = mid - 1;
      }
      return no[lo];
    },
    [trend]
  );

  // Nama langkah untuk tooltip tren, dan garis tegak di awal tiap langkah pengatur suhu
  const stepName = useCallback((no) => steps.find((s) => s.no === Number(no))?.name || null, [steps]);
  const tempMarks = useMemo(
    () => steps.filter((s) => s.isTemp && s.ran && Number.isFinite(s.start)).map((s) => ({ x: s.start, label: `#${s.no} · ${Number(s.sv)}°` })),
    [steps]
  );

  const alarms = batch?.alarms || [];
  const alarmsByStep = useMemo(() => {
    const m = new Map();
    alarms.forEach((a) => a.step_no != null && m.set(Number(a.step_no), (m.get(Number(a.step_no)) || 0) + 1));
    return m;
  }, [alarms]);

  const selectedStep = steps.find((s) => s.no === stepNo) || null;
  const stepEnd = selectedStep && (Number.isFinite(selectedStep.end) ? selectedStep.end : trend.t[trend.t.length - 1]);
  const stepRange = selectedStep && Number.isFinite(selectedStep.start) && Number.isFinite(stepEnd) ? [selectedStep.start, stepEnd] : null;
  const pad = stepRange ? Math.max(60000, (stepRange[1] - stepRange[0]) * 0.15) : 0;
  const chartRange = stepRange && zoom ? [stepRange[0] - pad, stepRange[1] + pad] : null;

  const choose = (no) => {
    setStepNo((cur) => (cur === no ? null : no));
    const s = steps.find((x) => x.no === no);
    if (s && !s.ran) setShowSkipped(true);
    chartRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };

  if (error) {
    return (
      <>
        {onBack && <BackButton onBack={onBack} />}
        <p className={`${CARD} flex items-center justify-center gap-2 p-10 text-xs text-danger`}>
          <AlertTriangle className="h-4 w-4" /> {error}
        </p>
      </>
    );
  }
  if (!batch) {
    return (
      <>
        {onBack && <BackButton onBack={onBack} />}
        <p className={`${CARD} flex items-center justify-center gap-2 p-16 text-xs text-body dark:text-bodydark`}>
          <Loader2 className="h-4 w-4 animate-spin text-primary" /> Memuat batch…
        </p>
      </>
    );
  }

  const start = parseTs(batch.started_at);
  const end = parseTs(batch.ended_at);
  const pvValues = trend.pv.filter((v) => v != null);
  const actualMin = batch.duration_seconds != null ? batch.duration_seconds / 60 : null;
  const facts = [
    ['Mesin', batch.machine_no],
    ['Program', [batch.program_name, batch.program_file].filter(Boolean).join(' · ') || '–'],
    ['Customer', dash(batch.customer)],
    ['Kain', dash(batch.fabric_type)],
    ['Warna', dash(batch.color_name)],
    ['Order · berat', [batch.order_no, batch.fabric_kg != null ? `${batch.fabric_kg} kg` : null].filter((x) => x && x !== '-').join(' · ') || '–'],
  ];
  const stats = [
    ['Durasi', formatDuration(batch.duration_seconds), !batch.running && isSlow(actualMin, batch.target_minutes)],
    ['Target program', minutes(batch.target_minutes)],
    ['Langkah dijalankan', steps.length ? `${ranCount} / ${steps.length}` : '–'],
    ['Suhu maks', temp(pvValues.length ? Math.max(...pvValues) : null)],
    ['Alarm', alarms.length, alarms.length > 0],
  ];

  return (
    <>
      <div className="flex flex-wrap items-start gap-3">
        {onBack && <BackButton onBack={onBack} />}
        <div className="min-w-0 flex-1">
          <h2 className="flex flex-wrap items-baseline gap-x-3 text-xl font-semibold tracking-tight text-black dark:text-white">
            Batch {dash(batch.batch_no)}
            {batch.da_url && (
              <a
                href={batch.da_url}
                target="_blank"
                rel="noopener noreferrer"
                title="Buka batch yang sama di dashboard DA (tab baru)"
                className="inline-flex items-center gap-1 text-xs font-normal tracking-normal text-primary hover:underline"
              >
                Lihat detail di dashboard DA <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </h2>
          <p className="mt-0.5 text-xs text-body dark:text-bodydark">
            {formatDateTime(start)} sampai {batch.running ? <span className="text-primary">sekarang, masih berjalan · diperbarui tiap menit</span> : formatDateTime(end)}
          </p>
        </div>
      </div>

      <div className={`${CARD} grid grid-cols-2 gap-x-6 gap-y-3 p-4 sm:grid-cols-3 lg:grid-cols-6`}>
        {facts.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <div className="text-[11px] text-body dark:text-bodydark">{label}</div>
            <div className="mt-0.5 truncate text-xs text-black dark:text-white" title={String(value)}>
              {value}
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {stats.map(([label, value, bad]) => (
          <div key={label} className={`${CARD} px-4 py-3`}>
            <div className="text-[11px] text-body dark:text-bodydark">{label}</div>
            <div className={`mt-0.5 text-lg tabular-nums ${bad ? 'text-danger' : 'text-black dark:text-white'}`}>{value}</div>
          </div>
        ))}
      </div>

      <section ref={chartRef} className={`${CARD} scroll-mt-20 p-4`}>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="mr-auto text-sm font-medium text-black dark:text-white">
            Tren {selectedStep ? `· langkah ${selectedStep.no}` : 'satu siklus'}
            <span className="ml-2 text-[11px] font-normal text-body dark:text-bodydark">rata-rata per menit</span>
          </h3>
          {selectedStep && stepRange && (
            <Segmented
              label="Tampilan tren"
              value={zoom ? 'step' : 'all'}
              onChange={(v) => setZoom(v === 'step')}
              options={[
                { value: 'step', label: `Langkah ${selectedStep.no}` },
                { value: 'all', label: 'Satu siklus' },
              ]}
            />
          )}
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Seri tren">
          {TREND_SERIES.filter((s) => trend[s.key]?.some((v) => v != null)).map((s) => {
            const on = visible.includes(s.key);
            return (
              <button
                key={s.key}
                type="button"
                aria-pressed={on}
                onClick={() => setVisible((v) => (on ? v.filter((k) => k !== s.key) : [...v, s.key]))}
                className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] transition-colors ${
                  on ? 'border-stroke bg-white text-black dark:border-strokedark dark:bg-boxdark dark:text-white' : 'border-transparent bg-black/5 text-body dark:bg-white/10 dark:text-bodydark'
                }`}
              >
                <span className="h-2 w-2 rounded-full" style={{ background: on ? s.color : 'currentColor', opacity: on ? 1 : 0.4 }} />
                {s.label} <span className="text-body dark:text-bodydark">{s.unit}</span>
              </button>
            );
          })}
        </div>
        {trend.t.length === 0 ? (
          <p className="py-16 text-center text-xs text-body dark:text-bodydark">DA tidak punya rekaman tren untuk batch ini.</p>
        ) : (
          <BatchTrendChart data={trend} visible={visible} stepOf={stepOf} stepName={stepName} marks={tempMarks} range={chartRange} highlight={stepRange} />
        )}
      </section>

      <section className={`${CARD} overflow-hidden`}>
        <div className="flex flex-wrap items-center gap-2 px-4 pb-1 pt-3">
          <h3 className="text-sm font-medium text-black dark:text-white">Langkah</h3>
          <span className="mr-auto text-[11px] text-body dark:text-bodydark">Klik langkah untuk melihat isinya dan memperbesar trennya.</span>
          {steps.length > ranCount && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-body dark:text-bodydark">
              <input type="checkbox" checked={showSkipped} onChange={(e) => setShowSkipped(e.target.checked)} className="h-3.5 w-3.5 accent-primary" />
              Tampilkan yang tidak dijalankan ({steps.length - ranCount})
            </label>
          )}
        </div>
        <div className="max-h-[560px] overflow-auto">
          <table className="w-full min-w-[640px] border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 bg-white dark:bg-boxdark">
              <tr>
                <th className={`${TH} w-14`}>No</th>
                <th className={TH}>Fungsi</th>
                <th className={TH}>Mulai</th>
                <th className={`${TH} text-right`}>Durasi / target</th>
                <th className={`${TH} text-right`}>Alarm</th>
                <th className="w-8" />
              </tr>
            </thead>
            <tbody>
              {shownSteps.map((s) => {
                const open = s.no === stepNo;
                const n = alarmsByStep.get(s.no) || 0;
                const slow = isSlow(s.actual_minutes, s.target_minutes);
                return (
                  <React.Fragment key={s.no}>
                    <tr
                      tabIndex={0}
                      onClick={() => choose(s.no)}
                      onKeyDown={(e) => e.key === 'Enter' && choose(s.no)}
                      aria-expanded={open}
                      className={`cursor-pointer transition-colors focus:outline-none ${s.ran ? '' : 'opacity-50'} ${
                        open ? 'bg-primary/5 dark:bg-primary/15' : 'hover:bg-primary/5 focus:bg-primary/5 dark:hover:bg-primary/10'
                      }`}
                    >
                      <td className={`${TD} tabular-nums text-body dark:text-bodydark`}>{s.no}</td>
                      <td className={TD}>
                        {s.meta ? (
                          <span className="flex items-center gap-2">
                            <FunctionIcon meta={s.meta} size={20} />
                            <span className="text-black dark:text-white">{s.name || s.meta.name}</span>
                            {s.isTemp && <span className="tabular-nums text-body dark:text-bodydark">{Number(s.sv)} °C</span>}
                          </span>
                        ) : (
                          <span className="text-body dark:text-bodydark">–</span>
                        )}
                      </td>
                      <td className={`${TD} tabular-nums text-black dark:text-white`}>
                        {s.ran ? formatClock(s.start) : <span className="text-body dark:text-bodydark">tidak dijalankan</span>}
                      </td>
                      <td className={`${TD} whitespace-nowrap text-right tabular-nums`}>
                        <span className={slow ? 'text-danger' : 'text-black dark:text-white'}>{s.ran ? minutes(s.actual_minutes) : '–'}</span>
                        <span className="text-body dark:text-bodydark"> / {s.target_minutes > 0 ? minutes(s.target_minutes) : '–'}</span>
                      </td>
                      <td className={`${TD} text-right tabular-nums ${n ? 'text-danger' : 'text-body dark:text-bodydark'}`}>{n || '–'}</td>
                      <td className={`${TD} text-body dark:text-bodydark`}>
                        <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
                      </td>
                    </tr>
                    {open && (
                      <tr>
                        <td colSpan={6} className="border-t border-stroke bg-gray-50/70 p-3 dark:border-strokedark dark:bg-white/5">
                          <StepDetail step={s} alarms={alarms.filter((a) => Number(a.step_no) === s.no)} />
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
              {shownSteps.length === 0 && (
                <tr>
                  <td colSpan={6} className={`${TD} py-8 text-center text-body dark:text-bodydark`}>
                    {steps.length ? 'Belum ada langkah yang dijalankan.' : 'DA tidak menyimpan langkah untuk batch ini.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <AlarmTable rows={alarms} onStep={choose} />
    </>
  );
};

const BackButton = ({ onBack }) => (
  <button type="button" onClick={onBack} className={`${CONTROL} inline-flex shrink-0 items-center gap-1.5 px-2.5`}>
    <ArrowLeft className="h-3.5 w-3.5" /> Riwayat
  </button>
);

const StepLink = ({ no, onStep }) =>
  no ? (
    <button type="button" onClick={() => onStep(Number(no))} className="tabular-nums text-primary hover:underline">
      {no}
    </button>
  ) : (
    '–'
  );

const StepDetail = ({ step, alarms }) => {
  const slots = step.slots || [];
  const facts = [
    ['Mulai', step.ran ? formatClock(step.start) : '–'],
    ['Selesai', Number.isFinite(step.end) ? formatClock(step.end) : step.ran ? 'masih berjalan' : '–'],
    ['Durasi aktual', step.ran ? minutes(step.actual_minutes) : '–'],
    ['Waktu program', step.target_minutes > 0 ? minutes(step.target_minutes) : '–'],
    ['Setpoint', step.isTemp ? `${Number(step.sv)} °C` : '–'],
  ];
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 px-1 sm:grid-cols-5">
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt className="text-[10px] text-body dark:text-bodydark">{k}</dt>
            <dd className="mt-0.5 tabular-nums text-black dark:text-white">{v}</dd>
          </div>
        ))}
      </dl>
      {step.comment && <p className="px-1 text-body dark:text-bodydark">{step.comment}</p>}
      {slots.length > 0 && (
        <div className={`${CARD} overflow-x-auto`}>
          <table className="w-full min-w-[480px] border-collapse text-left text-xs">
            <thead>
              <tr>
                <th className={TH}>Bagian mesin</th>
                <th className={TH}>Fungsi</th>
                <th className={TH}>Parameter</th>
              </tr>
            </thead>
            <tbody>
              {slots.map((sl, i) => {
                const params = (sl.params || []).filter((p) => p.name && p.value != null && p.value !== '');
                return (
                  <tr key={`${sl.slot}-${i}`}>
                    <td className={`${TD} text-body dark:text-bodydark`}>{dash(sl.resource)}</td>
                    <td className={`${TD} text-black dark:text-white`}>
                      {dash(sl.function)}
                      {sl.main && <span className="ml-1.5 text-[11px] text-primary">utama</span>}
                    </td>
                    <td className={`${TD} text-black dark:text-white`}>
                      {params.length
                        ? params.map((p) => (
                            <span key={p.name} className="mr-3 inline-block whitespace-nowrap">
                              <span className="text-body dark:text-bodydark">{p.name}:</span> <span className="tabular-nums">{String(p.value)}</span>
                            </span>
                          ))
                        : '–'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {alarms.length > 0 && (
        <ul className="space-y-1 px-1 text-danger">
          {alarms.map((a) => (
            <li key={a.id}>
              {formatClock(parseTs(a.timestamp))} · {a.alarm_title || `Alarm ${a.alarm_code}`} <span className="opacity-70">(kode {a.alarm_code})</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

const AlarmTable = ({ rows, onStep }) => {
  const [all, setAll] = useState(false);
  const list = all ? rows : rows.slice(0, 50);
  return (
    <section className={`${CARD} overflow-hidden`}>
      <h3 className="px-4 pb-1 pt-3 text-sm font-medium text-black dark:text-white">
        Alarm <span className="ml-1 text-[11px] font-normal text-body dark:text-bodydark">{rows.length}</span>
      </h3>
      {rows.length === 0 ? (
        <p className="px-4 pb-4 pt-1 text-xs text-body dark:text-bodydark">Tidak ada alarm selama batch ini.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[620px] border-collapse text-left text-xs">
            <thead>
              <tr>
                <th className={TH}>Waktu</th>
                <th className={TH}>Langkah</th>
                <th className={TH}>Kode</th>
                <th className={TH}>Keterangan</th>
                <th className={TH}>Selesai</th>
              </tr>
            </thead>
            <tbody>
              {list.map((a) => (
                <tr key={a.id}>
                  <td className={`${TD} whitespace-nowrap tabular-nums`}>{formatClock(parseTs(a.timestamp))}</td>
                  <td className={TD}>
                    <StepLink no={a.step_no} onStep={onStep} />
                  </td>
                  <td className={`${TD} tabular-nums text-body dark:text-bodydark`}>{dash(a.alarm_code)}</td>
                  <td className={`${TD} text-black dark:text-white`}>
                    {a.alarm_title || '–'}
                    {a.alarm_detail && a.alarm_detail !== a.alarm_title && <div className="text-[11px] text-body dark:text-bodydark">{a.alarm_detail}</div>}
                  </td>
                  <td className={`${TD} whitespace-nowrap tabular-nums text-body dark:text-bodydark`}>{a.cleared_at ? formatClock(parseTs(a.cleared_at)) : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > list.length && (
            <div className="border-t border-stroke p-2 text-center dark:border-strokedark">
              <button type="button" onClick={() => setAll(true)} className={`${CONTROL} px-4`}>
                Tampilkan semua ({rows.length})
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
};

export default Logs;
