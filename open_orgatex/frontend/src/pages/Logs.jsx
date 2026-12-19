import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, ChevronDown, Loader2, RefreshCw, Search, X } from 'lucide-react';
import api, { getApiErrorMessage } from '../services/api';
import typeconfFallback from '../data/typeconf_da02_da03.json';
import Segmented, { CONTROL } from '../components/UI/Segmented';
import MachineSelect from '../components/Machines/MachineSelect';
import BatchTrendChart, { TREND_SERIES } from '../components/Charts/BatchTrendChart';
import StepTable from '../components/Programs/StepTable';
import FunctionIcon from '../components/Programs/FunctionIcon';
import { getFunctionIconMeta, getOrderedResourceRows } from '../utils/typeconfIcons';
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

// Data rekaman terakhir lebih baru dari ini = batch kemungkinan masih berjalan
const STILL_RECORDING_MS = 10 * 60 * 1000;

/** Riwayat batch dari datalog: daftar, lalu tren, langkah, dan alarm satu batch. */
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
      {selected ? (
        <BatchView id={selected} onBack={() => update({ batch: null })} />
      ) : (
        <HistoryList params={params} update={update} />
      )}
    </div>
  );
};

/* ------------------------------------------------------------------ Daftar */

const HistoryList = ({ params, update }) => {
  const machine = params.get('mesin') || 'ALL';
  const days = params.get('hari') || '30';
  const query = params.get('q') || '';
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
        const { data } = await api.get('/logs/batch-history', {
          params: { machine_no: machine === 'ALL' ? undefined : machine, search: query || undefined, days, limit: PAGE, offset },
        });
        if (id !== request.current) return;
        setRows((prev) => (offset ? [...prev, ...(data.batches || [])] : data.batches || []));
        setHasMore(Boolean(data.has_more));
        setState('ready');
      } catch (err) {
        if (id !== request.current) return;
        setError(getApiErrorMessage(err, 'Riwayat batch gagal dimuat.'));
        setState('error');
      }
    },
    [machine, days, query]
  );
  useEffect(() => {
    load(0);
  }, [load]);

  const periodLabel = PERIODS.find((p) => p.value === days)?.label;

  return (
    <>
      <div>
        <h2 className="text-xl font-semibold tracking-tight text-black dark:text-white">Riwayat Batch</h2>
        <p className="mt-0.5 text-xs text-body dark:text-bodydark">Batch yang tercatat di datalog mesin. Klik batch untuk melihat tren, langkah, dan alarmnya.</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Rentang waktu" options={PERIODS} value={days} onChange={(v) => update({ hari: v === '30' ? null : v })} />
        <MachineSelect machines={machines} value={machine} onChange={(v) => update({ mesin: v === 'ALL' ? null : v })} allowAll className="w-36" />
        <label className="relative min-w-[220px] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-body dark:text-bodydark" />
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Cari batch, program, customer, artikel"
            aria-label="Cari batch"
            className={`${CONTROL} w-full pl-8 pr-8 outline-none focus:border-primary`}
          />
          {text && (
            <button type="button" onClick={() => setText('')} aria-label="Hapus pencarian" className="absolute right-2 top-1/2 -translate-y-1/2 text-body hover:text-black dark:text-bodydark dark:hover:text-white">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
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
            Tidak ada batch {days !== '0' ? `dalam ${periodLabel} terakhir` : ''}{query ? ` yang cocok dengan "${query}"` : ''}.
            {days !== '0' && ' Coba rentang yang lebih panjang.'}
          </p>
        ) : (
          <div className={`overflow-x-auto ${state === 'loading' ? 'opacity-60' : ''}`}>
            <table className="w-full min-w-[860px] border-collapse text-left text-xs">
              <thead>
                <tr>
                  <th className={TH}>Batch</th>
                  <th className={TH}>Mesin</th>
                  <th className={TH}>Program</th>
                  <th className={TH}>Customer · artikel</th>
                  <th className={TH}>Mulai</th>
                  <th className={`${TH} text-right`}>Durasi</th>
                  <th className={`${TH} text-right`}>Suhu maks</th>
                  <th className={`${TH} text-right`}>Alarm</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((b) => {
                  const recording = Date.now() - parseTs(b.end_time) < STILL_RECORDING_MS;
                  return (
                    <tr
                      key={`${b.machine_no}:${b.batch_ref_no}`}
                      tabIndex={0}
                      onClick={() => update({ batch: `${b.machine_no}:${b.batch_ref_no}` })}
                      onKeyDown={(e) => e.key === 'Enter' && update({ batch: `${b.machine_no}:${b.batch_ref_no}` })}
                      className="cursor-pointer transition-colors hover:bg-primary/5 focus:bg-primary/5 focus:outline-none dark:hover:bg-primary/10"
                    >
                      <td className={TD}>
                        <div className="font-medium text-black dark:text-white">{b.batch_no}</div>
                        <div className="text-[11px] text-body dark:text-bodydark">
                          {b.batch_no !== b.batch_ref_no ? `Ref ${b.batch_ref_no}` : 'Tanpa data batch'}
                          {recording && <span className="ml-1.5 text-primary">· masih tercatat</span>}
                        </div>
                      </td>
                      <td className={`${TD} text-black dark:text-white`}>{b.machine_no}</td>
                      <td className={TD}>
                        <div className="text-black dark:text-white">{dash(b.program_code)}</div>
                        <div className="max-w-[200px] truncate text-[11px] text-body dark:text-bodydark" title={b.recipe_name || ''}>{dash(b.recipe_name)}</div>
                      </td>
                      <td className={TD}>
                        <div className="max-w-[200px] truncate text-black dark:text-white">{dash(b.customer)}</div>
                        <div className="max-w-[200px] truncate text-[11px] text-body dark:text-bodydark">{[b.article, b.color_name].filter((x) => x && x !== '-').join(' · ') || '–'}</div>
                      </td>
                      <td className={`${TD} whitespace-nowrap tabular-nums text-black dark:text-white`}>{formatDateTime(parseTs(b.start_time))}</td>
                      <td className={`${TD} text-right tabular-nums text-black dark:text-white`}>{formatDuration(b.duration_seconds)}</td>
                      <td className={`${TD} text-right tabular-nums text-black dark:text-white`}>{temp(b.max_temp)}</td>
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

const pickConfig = (data) => {
  const own = Object.keys(data?.functions || {}).length > 0;
  const pick = (key) => (own && Object.keys(data[key] || {}).length > 0 ? data[key] : typeconfFallback[key] || {});
  return { functions: pick('functions'), parameters: pick('parameters'), resources: pick('resources'), textChoices: pick('text_choices') };
};

/** Langkah dari API riwayat ke bentuk { functions } yang dipakai tabel program. */
const toProgramStep = (s) => ({
  step_no: s.no,
  label: s.comment,
  functions: (s.sub_steps || []).map((f) => ({
    function_id: f.func_id,
    column: f.line,
    params: f.values || (f.params || []).map((p) => p.value),
  })),
});

const BatchView = ({ id, onBack }) => {
  const [machineNo, ...rest] = id.split(':');
  const ref = rest.join(':');
  const [batch, setBatch] = useState(null);
  const [config, setConfig] = useState(() => pickConfig(null));
  const [error, setError] = useState('');
  const [stepNo, setStepNo] = useState(null);
  const [zoom, setZoom] = useState(true);
  const [visible, setVisible] = useState(['pv', 'sp']);
  const chartRef = useRef(null);

  useEffect(() => {
    let off = false;
    setBatch(null);
    setError('');
    api
      .get(`/logs/batch-detail/${encodeURIComponent(machineNo)}/${encodeURIComponent(ref)}`)
      .then((r) => !off && setBatch(r.data))
      .catch((err) => !off && setError(getApiErrorMessage(err, 'Detail batch gagal dimuat.')));
    api
      .get(`/programs/machine-workspace/${encodeURIComponent(machineNo)}/config`)
      .then((r) => !off && setConfig(pickConfig(r.data)))
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [machineNo, ref]);

  const steps = useMemo(() => batch?.steps || [], [batch]);
  const resourceRows = useMemo(() => getOrderedResourceRows(config.resources), [config.resources]);

  // Kurva sekali diolah: waktu jadi angka, setpoint hanya pada langkah yang memang mengatur suhu
  const trend = useMemo(() => {
    const curve = batch?.curve || [];
    const tempStep = new Map(steps.map((s) => [Number(s.no), Boolean(s.has_temp_target)]));
    const pv = curve.map((p) => p.temp_pv);
    const keep = decimateIndexes(pv);
    const at = keep ? (arr) => keep.map((i) => arr[i]) : (arr) => arr;
    const num = (v) => (v == null || Number(v) === 0 ? null : Number(v));
    const t = curve.map((p) => parseTs(p.timestamp));
    return {
      t: at(t),
      pv: at(pv),
      sp: at(curve.map((p) => (tempStep.get(Number(p.step_no)) ? num(p.temp_sp) : null))),
      t2: at(curve.map((p) => num(p.temp_pt100_t2))),
      pump: at(curve.map((p) => num(p.pump_speed_percent))),
      reel: at(curve.map((p) => num(p.reel_speed_mpm))),
      pressure: at(curve.map((p) => num(p.vessel_pressure_bar))),
      total: curve.length,
      stepAt: { t, no: curve.map((p) => Number(p.step_no)) },
    };
  }, [batch, steps]);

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

  const selectedStep = steps.find((s) => Number(s.no) === stepNo) || null;
  const stepRange = selectedStep?.start_time ? [parseTs(selectedStep.start_time), parseTs(selectedStep.end_time)] : null;
  const pad = stepRange ? Math.max(60000, (stepRange[1] - stepRange[0]) * 0.15) : 0;
  const chartRange = stepRange && zoom ? [stepRange[0] - pad, stepRange[1] + pad] : null;

  const alarms = (batch?.alarms || []).filter((a) => !a.is_intervention);
  const events = (batch?.alarms || []).filter((a) => a.is_intervention);
  const interventions = batch?.interventions || [];
  const alarmsByStep = useMemo(() => {
    const m = new Map();
    (batch?.alarms || []).forEach((a) => m.set(Number(a.step_no), (m.get(Number(a.step_no)) || 0) + 1));
    return m;
  }, [batch]);

  const choose = (no) => {
    setStepNo((cur) => (cur === no ? null : no));
    chartRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };

  const start = parseTs(batch?.start_time);
  const end = parseTs(batch?.end_time);
  const recording = Date.now() - end < STILL_RECORDING_MS;

  if (error) {
    return (
      <>
        <BackButton onBack={onBack} />
        <p className={`${CARD} flex items-center justify-center gap-2 p-10 text-xs text-danger`}>
          <AlertTriangle className="h-4 w-4" /> {error}
        </p>
      </>
    );
  }
  if (!batch) {
    return (
      <>
        <BackButton onBack={onBack} />
        <p className={`${CARD} flex items-center justify-center gap-2 p-16 text-xs text-body dark:text-bodydark`}>
          <Loader2 className="h-4 w-4 animate-spin text-primary" /> Memuat batch {ref}…
        </p>
      </>
    );
  }

  const facts = [
    ['Mesin', batch.machine_no],
    ['Program', [batch.program_code, batch.program_name].filter(Boolean).join(' · ') || '–'],
    ['Customer', dash(batch.customer)],
    ['Artikel', dash(batch.article)],
    ['Warna', [batch.color_name, batch.color_code].filter((x) => x && x !== '-').join(' · ') || '–', batch.color_hex],
    ['Berat', batch.fabric_weight_kg != null ? `${batch.fabric_weight_kg} kg` : '–'],
  ];
  const stats = [
    ['Durasi', formatDuration(batch.duration_seconds ?? (end - start) / 1000)],
    ['Suhu maks', temp(trend.pv.some((v) => v != null) ? Math.max(...trend.pv.filter((v) => v != null)) : null)],
    ['Langkah', steps.length || '–'],
    ['Alarm', alarms.length, alarms.length > 0],
    ['Intervensi', interventions.length + events.length],
  ];

  return (
    <>
      <div className="flex flex-wrap items-start gap-3">
        <BackButton onBack={onBack} />
        <div className="min-w-0 flex-1">
          <h2 className="text-xl font-semibold tracking-tight text-black dark:text-white">
            Batch {batch.batch_no}
            {batch.batch_no !== batch.batch_ref_no && <span className="ml-2 text-sm font-normal text-body dark:text-bodydark">Ref {batch.batch_ref_no}</span>}
          </h2>
          <p className="mt-0.5 text-xs text-body dark:text-bodydark">
            {formatDateTime(start)} sampai {formatDateTime(end)}
            {recording && <span className="text-primary"> · data masih masuk, batch kemungkinan belum selesai</span>}
          </p>
        </div>
      </div>

      {!batch.has_header && (
        <p className="px-1 text-xs text-body dark:text-bodydark">
          {batch.info_source === 'da'
            ? `Batch ini tidak tercatat di Orgatex; customer, artikel dan warna diambil dari data DA${batch.da_asset_id ? ` (${batch.da_asset_id})` : ''}.`
            : 'Data batch (program, customer, artikel) tidak ditemukan; yang tersedia hanya rekaman mesin.'}
        </p>
      )}

      <div className={`${CARD} grid grid-cols-2 gap-x-6 gap-y-3 p-4 sm:grid-cols-3 lg:grid-cols-6`}>
        {facts.map(([label, value, hex]) => (
          <div key={label} className="min-w-0">
            <div className="text-[11px] text-body dark:text-bodydark">{label}</div>
            <div className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-black dark:text-white" title={String(value)}>
              {hex && <span className="h-2.5 w-2.5 shrink-0 rounded-full border border-stroke dark:border-strokedark" style={{ background: hex }} />}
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
            <span className="ml-2 text-[11px] font-normal text-body dark:text-bodydark">
              {trend.total.toLocaleString('id-ID')} titik{trend.t.length < trend.total ? `, digambar ${trend.t.length.toLocaleString('id-ID')}` : ''}
            </span>
          </h3>
          {selectedStep && (
            <Segmented
              label="Tampilan tren"
              value={zoom ? 'step' : 'all'}
              onChange={(v) => setZoom(v === 'step')}
              options={[{ value: 'step', label: `Langkah ${selectedStep.no}` }, { value: 'all', label: 'Satu siklus' }]}
            />
          )}
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Seri tren">
          {TREND_SERIES.filter((s) => trend[s.key].some((v) => v != null)).map((s) => {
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
          <p className="py-16 text-center text-xs text-body dark:text-bodydark">Batch ini tidak punya titik rekaman.</p>
        ) : (
          <BatchTrendChart data={trend} visible={visible} stepOf={stepOf} range={chartRange} highlight={stepRange} />
        )}
      </section>

      <section className={`${CARD} overflow-hidden`}>
        <div className="flex flex-wrap items-baseline gap-2 px-4 pb-1 pt-3">
          <h3 className="text-sm font-medium text-black dark:text-white">Langkah</h3>
          <span className="text-[11px] text-body dark:text-bodydark">
            {batch.steps_source === 'da'
              ? 'Program tidak ada di database Orgatex; nama fungsi, setpoint dan target diambil dari data langkah DA. Klik langkah untuk memperbesar trennya.'
              : batch.recipe_found
                ? 'Klik langkah untuk melihat isinya dan memperbesar trennya.'
                : 'Program tidak ada di database Orgatex maupun DA, jadi langkah hanya diketahui dari nomor di rekaman mesin.'}
          </span>
        </div>
        <div className="max-h-[560px] overflow-auto">
          <table className="w-full min-w-[720px] border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 bg-white dark:bg-boxdark">
              <tr>
                <th className={`${TH} w-14`}>No</th>
                <th className={TH}>Fungsi utama</th>
                <th className={TH}>Mulai</th>
                <th className={`${TH} text-right`}>Durasi</th>
                <th className={`${TH} text-right`}>Suhu awal → akhir</th>
                <th className={`${TH} text-right`}>Alarm</th>
                <th className="w-8" />
              </tr>
            </thead>
            <tbody>
              {steps.map((s) => {
                const no = Number(s.no);
                const open = no === stepNo;
                const main = (s.sub_steps || []).find((f) => Number(f.line) === 1);
                const fid = main?.func_id ?? s.func_id;
                const def = fid ? config.functions?.[String(fid)] : null;
                const meta = fid ? getFunctionIconMeta(fid, def) : null;
                const tel = s.telemetry;
                const n = alarmsByStep.get(no) || 0;
                return (
                  <React.Fragment key={no}>
                    <tr
                      tabIndex={0}
                      onClick={() => choose(no)}
                      onKeyDown={(e) => e.key === 'Enter' && choose(no)}
                      aria-expanded={open}
                      className={`cursor-pointer transition-colors focus:outline-none ${open ? 'bg-primary/5 dark:bg-primary/15' : 'hover:bg-primary/5 focus:bg-primary/5 dark:hover:bg-primary/10'}`}
                    >
                      <td className={`${TD} tabular-nums text-body dark:text-bodydark`}>{no}</td>
                      <td className={TD}>
                        {meta ? (
                          <span className="flex items-center gap-2">
                            <FunctionIcon meta={meta} size={20} />
                            <span className="text-black dark:text-white">{def?.name || main?.func_name || s.name || meta.name}</span>
                            {s.program_sv != null && s.has_temp_target && <span className="tabular-nums text-body dark:text-bodydark">{s.program_sv} °C</span>}
                          </span>
                        ) : s.name ? (
                          <span className="text-black dark:text-white">{s.name}</span>
                        ) : (
                          <span className="text-body dark:text-bodydark">–</span>
                        )}
                      </td>
                      <td className={`${TD} tabular-nums text-black dark:text-white`}>{formatClock(parseTs(s.start_time))}</td>
                      <td className={`${TD} text-right tabular-nums text-black dark:text-white`}>
                        {s.duration_seconds != null ? formatDuration(s.duration_seconds) : '–'}
                        {s.set_time > 0 && <span className="ml-1 text-body dark:text-bodydark">/ {Math.round(s.set_time)} mnt</span>}
                      </td>
                      <td className={`${TD} text-right tabular-nums text-black dark:text-white`}>
                        {tel?.pv_start != null ? `${tel.pv_start} → ${tel.pv_end} °C` : '–'}
                      </td>
                      <td className={`${TD} text-right tabular-nums ${n ? 'text-danger' : 'text-body dark:text-bodydark'}`}>{n || '–'}</td>
                      <td className={`${TD} text-body dark:text-bodydark`}>
                        <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
                      </td>
                    </tr>
                    {open && (
                      <tr>
                        <td colSpan={7} className="border-t border-stroke bg-gray-50/70 p-3 dark:border-strokedark dark:bg-white/5">
                          <StepDetail step={s} config={config} resourceRows={resourceRows} alarms={(batch.alarms || []).filter((a) => Number(a.step_no) === no)} />
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
              {steps.length === 0 && (
                <tr>
                  <td colSpan={7} className={`${TD} py-8 text-center text-body dark:text-bodydark`}>Tidak ada langkah tercatat.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <EventTable title="Alarm" empty="Tidak ada alarm selama batch ini." rows={alarms} onStep={choose} />
      {(events.length > 0 || interventions.length > 0) && (
        <section className={`${CARD} overflow-hidden`}>
          <h3 className="px-4 pb-1 pt-3 text-sm font-medium text-black dark:text-white">Intervensi operator</h3>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] border-collapse text-left text-xs">
              <thead>
                <tr>
                  <th className={TH}>Waktu</th>
                  <th className={TH}>Langkah</th>
                  <th className={TH}>Perubahan</th>
                </tr>
              </thead>
              <tbody>
                {interventions.map((i) => (
                  <tr key={`i${i.id}`}>
                    <td className={`${TD} tabular-nums`}>{formatClock(parseTs(i.timestamp))}</td>
                    <td className={TD}><StepLink no={i.step_no} onStep={choose} /></td>
                    <td className={`${TD} text-black dark:text-white`}>
                      {i.parameter_name}: {i.value_before} → {i.value_after} {i.unit}
                      {i.notes && <span className="ml-2 text-body dark:text-bodydark">{i.notes}</span>}
                    </td>
                  </tr>
                ))}
                {events.map((a) => (
                  <tr key={`e${a.id}`}>
                    <td className={`${TD} tabular-nums`}>{formatClock(parseTs(a.timestamp))}</td>
                    <td className={TD}><StepLink no={a.step_no} onStep={choose} /></td>
                    <td className={`${TD} text-black dark:text-white`}>{a.alarm_title || a.alarm_text} <span className="text-body dark:text-bodydark">· kode {a.alarm_code}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {batch.consumption && (
        <div className={`${CARD} grid grid-cols-2 gap-4 p-4 sm:grid-cols-4`}>
          {[
            ['Air', batch.consumption.water_liters, 'L'],
            ['Listrik', batch.consumption.power_kwh, 'kWh'],
            ['Uap', batch.consumption.steam_kg, 'kg'],
            ['Waktu jalan', batch.consumption.runtime_minutes, 'mnt'],
          ].map(([label, v, unit]) => (
            <div key={label}>
              <div className="text-[11px] text-body dark:text-bodydark">{label}</div>
              <div className="mt-0.5 text-sm tabular-nums text-black dark:text-white">{v ? `${Number(v).toLocaleString('id-ID')} ${unit}` : '–'}</div>
            </div>
          ))}
        </div>
      )}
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

const StepDetail = ({ step, config, resourceRows, alarms }) => {
  const tel = step.telemetry;
  const facts = [
    ['Mulai', formatClock(parseTs(step.start_time))],
    ['Selesai', formatClock(parseTs(step.end_time))],
    ['Suhu min · rata · maks', tel?.pv_min != null ? `${tel.pv_min} · ${tel.pv_avg} · ${tel.pv_max} °C` : '–'],
    ['Setpoint', step.has_temp_target && (tel?.sp || step.program_sv != null) ? `${tel?.sp || step.program_sv} °C` : '–'],
    ['Pompa rata-rata', tel?.pump_avg ? `${tel.pump_avg} %` : '–'],
    ['Kain rata-rata', tel?.reel_avg ? `${tel.reel_avg} m/min` : '–'],
  ];
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 px-1 sm:grid-cols-3 lg:grid-cols-6">
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt className="text-[10px] text-body dark:text-bodydark">{k}</dt>
            <dd className="mt-0.5 tabular-nums text-black dark:text-white">{v}</dd>
          </div>
        ))}
      </dl>
      {(step.sub_steps || []).length > 0 && (
        <div className={`${CARD} overflow-hidden`}>
          <StepTable
            steps={[{ step: toProgramStep(step), stepIdx: Number(step.no) - 1 }]}
            resourceRows={resourceRows}
            functions={config.functions}
            parameters={config.parameters}
            textChoices={config.textChoices}
          />
        </div>
      )}
      {alarms.length > 0 && (
        <ul className="space-y-1 px-1 text-danger">
          {alarms.map((a) => (
            <li key={a.id}>
              {formatClock(parseTs(a.timestamp))} · {a.alarm_title || a.alarm_text} <span className="opacity-70">(kode {a.alarm_code})</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

const EventTable = ({ title, empty, rows, onStep }) => {
  const [all, setAll] = useState(false);
  const list = all ? rows : rows.slice(0, 50);
  return (
    <section className={`${CARD} overflow-hidden`}>
      <h3 className="px-4 pb-1 pt-3 text-sm font-medium text-black dark:text-white">
        {title} <span className="ml-1 text-[11px] font-normal text-body dark:text-bodydark">{rows.length}</span>
      </h3>
      {rows.length === 0 ? (
        <p className="px-4 pb-4 pt-1 text-xs text-body dark:text-bodydark">{empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] border-collapse text-left text-xs">
            <thead>
              <tr>
                <th className={TH}>Waktu</th>
                <th className={TH}>Langkah</th>
                <th className={TH}>Kode</th>
                <th className={TH}>Keterangan</th>
              </tr>
            </thead>
            <tbody>
              {list.map((a) => (
                <tr key={a.id}>
                  <td className={`${TD} whitespace-nowrap tabular-nums`}>{formatClock(parseTs(a.timestamp))}</td>
                  <td className={TD}><StepLink no={a.step_no} onStep={onStep} /></td>
                  <td className={`${TD} tabular-nums text-body dark:text-bodydark`}>{a.alarm_code}</td>
                  <td className={`${TD} text-black dark:text-white`}>
                    {a.alarm_title || a.alarm_text}
                    {a.alarm_detail && <div className="text-[11px] text-body dark:text-bodydark">{a.alarm_detail}</div>}
                  </td>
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
