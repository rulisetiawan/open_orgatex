import React, { useState, useEffect, useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, RefreshCw, Search } from 'lucide-react';
import { api, getApiErrorMessage } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import useVisibilityInterval from '../../hooks/useVisibilityInterval';
import Segmented, { CONTROL } from '../../components/UI/Segmented';
import { BatchDetailModal, BatchSummary, NO_MACHINE, batchLabel, machineOf } from '../../components/Planning/BatchDetail';
import { BATCH_STATUS, STATUS_ORDER, batchStatus } from '../../utils/batchStatus';
import { DYEING, groupKeyOf, groupRows, planToBatch, processOf } from '../../utils/processPlans';
import {
  addDays,
  canSchedule,
  dayKey,
  formatSchedule,
  formatTime,
  plannedStart,
  reminderOf,
  saveSchedule,
  startOfDay,
} from '../../utils/schedule';

const DAY_WIDTH = 168;
const TRAY_WIDTH = 176; // w-44
const DAYS_BACK = 7;
const DAYS_AHEAD = 28;
const MAX_DAYS_BACK = 60;
const DEFAULT_HOUR = 7;
const HOVER_WIDTH = 288;
const HOUR_WIDTH = 80;
const DAY_MINUTES = 24 * 60;
const SNAP_MINUTES = 15;
const CARD_WIDTH = 160; // lebar kartu di tampilan jam; bukan durasi, karena lama proses tidak tercatat
const CARD_STEP = 50;
const UNPLANNED = 'UNPLANNED';

const REMINDERS = [
  { value: 'LATE', label: 'Terlambat', tone: 'text-danger' },
  { value: 'TODAY', label: 'Hari ini', tone: 'text-primary dark:text-secondary' },
  { value: 'TOMORROW', label: 'Besok', tone: 'text-black dark:text-white' },
  { value: 'NONE', label: 'Belum dijadwalkan', tone: 'text-black dark:text-white' },
];

/** Satu baris kalender = satu mesin; batch tanpa mesin dikumpulkan per proses. */
const rowOf = (b) => `${processOf(b)}|${machineOf(b)}`;

/** Jam default saat batch dijatuhkan ke sebuah tanggal; jam lama dipertahankan bila masih di depan. */
const dropTime = (batch, day) => {
  const now = new Date();
  const previous = plannedStart(batch);
  const target = new Date(day);
  target.setHours(previous ? previous.getHours() : DEFAULT_HOUR, previous ? previous.getMinutes() : 0, 0, 0);
  if (target <= now) {
    target.setHours(now.getHours() + 1, 0, 0, 0);
    if (dayKey(target) !== dayKey(day)) return new Date(new Date(day).setHours(23, 59, 0, 0));
  }
  return target;
};

const minutesOf = (date) => date.getHours() * 60 + date.getMinutes();
const toX = (minutes) => (minutes / 60) * HOUR_WIDTH;

/** Waktu mulai nyata dari controller; diabaikan bila kosong atau di masa depan (jam controller salah). */
const runningSince = (batch, now) => {
  const value = batch.parameters?.started_at;
  const d = value ? new Date(value) : null;
  return d && !Number.isNaN(d.getTime()) && d <= now ? d : null;
};

/** Menyusun kartu satu mesin di garis waktu; yang bertumpuk dipindah ke tingkat di bawahnya. */
const layoutHours = (items) => {
  const ends = [];
  return items
    .sort((a, b) => a.left - b.left)
    .map((item) => {
      let level = ends.findIndex((end) => end <= item.left);
      if (level < 0) level = ends.length;
      ends[level] = item.left + item.width + 4;
      return { ...item, level };
    });
};

/** Kartu info di samping batch yang disorot; ditaruh di body agar tidak terpotong. */
const hasText = (v) => v != null && String(v).trim() !== '' && String(v).trim() !== '-';

/** Bulatan warna + nama · kode warna; tidak tampil bila batch belum punya data warna. */
const BatchColor = ({ batch, compact = false }) => {
  const name = hasText(batch.color_name) ? String(batch.color_name).trim() : '';
  const code = hasText(batch.color_code) ? String(batch.color_code).trim() : '';
  if (!name && !code && !batch.color_hex) return null;
  return (
    <span className={`flex min-w-0 items-center gap-1.5 text-[11px] ${compact ? 'shrink-0' : 'mt-0.5'}`} title={[name, code].filter(Boolean).join(' · ')}>
      {batch.color_hex && (
        // Garis putih + bayangan tipis: bulatan tetap terlihat di kartu biru maupun putih
        <span className="h-2.5 w-2.5 shrink-0 rounded-full border border-white shadow-[0_0_0_1px_rgba(0,0,0,0.18)]" style={{ backgroundColor: batch.color_hex }} />
      )}
      {/* Kode warna tidak dipotong; nama warna yang mengalah di kartu sempit */}
      {name && !(compact && code) && <span className="min-w-0 truncate opacity-90">{name}</span>}
      {name && code && !compact && <span className="shrink-0 opacity-60">·</span>}
      {code && <span className="shrink-0 tabular-nums opacity-90">{code}</span>}
    </span>
  );
};

const HoverCard = ({ hover }) => {
  const ref = useRef(null);
  const [top, setTop] = useState(null);

  useLayoutEffect(() => {
    setTop(Math.max(8, Math.min(hover.rect.top, window.innerHeight - ref.current.offsetHeight - 8)));
  }, [hover]);

  const fitsRight = hover.rect.right + 8 + HOVER_WIDTH < window.innerWidth;
  const left = fitsRight ? hover.rect.right + 8 : Math.max(8, hover.rect.left - HOVER_WIDTH - 8);

  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      id="batch-hover-card"
      style={{ left, top: top ?? 0, width: HOVER_WIDTH, visibility: top == null ? 'hidden' : 'visible' }}
      className="pointer-events-none fixed z-[70] rounded-2xl border border-stroke bg-white/95 p-4 shadow-xl backdrop-blur-xl dark:border-strokedark dark:bg-boxdark/95"
    >
      <BatchSummary batch={hover.batch} order={hover.order} />
    </div>,
    document.body
  );
};

const CalendarView = () => {
  const { toast } = useToast();
  const [batches, setBatches] = useState([]);
  const [processes, setProcesses] = useState([]);
  const [params, setParams] = useSearchParams();
  const requested = params.get('proses');
  const process = requested === 'semua' || processes.some((p) => p.key === requested) ? requested : DYEING;
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => new Date());
  const [selected, setSelected] = useState(null);
  const [hover, setHover] = useState(null);
  const [lane, setLane] = useState('ALL');
  const [reminder, setReminder] = useState(null);
  const [search, setSearch] = useState('');
  const [dragging, setDragging] = useState(null);
  const [dropCell, setDropCell] = useState(null);
  // null = tampilan tanggal; 'YYYY-MM-DD' = tampilan jam untuk hari itu
  const [zoomKey, setZoomKey] = useState(null);
  const [dropMinutes, setDropMinutes] = useState(null);
  const grabRef = useRef(0);
  const lastDayRef = useRef(null);
  const [daysAhead, setDaysAhead] = useState(DAYS_AHEAD);
  const [visibleMonth, setVisibleMonth] = useState('');
  const scrollRef = useRef(null);
  const panRef = useRef(null);
  const centeredRef = useRef(false);

  const fetchBatches = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const [dyeing, plans] = await Promise.all([
          api.get('/planning/'),
          // Papan celup tetap tampil walau rencana proses lain gagal dimuat
          api.get('/process-planning').catch((err) => {
            if (!silent) toast.error(`Rencana proses selain celup gagal dimuat: ${getApiErrorMessage(err)}`);
            return null;
          }),
        ]);
        setBatches((previous) => [
          ...(Array.isArray(dyeing.data) ? dyeing.data : []),
          ...(plans ? plans.data.map(planToBatch) : previous.filter((b) => b.plan_id)),
        ]);
        setNow(new Date());
      } catch (err) {
        if (!silent) toast.error(`Gagal memuat jadwal produksi: ${getApiErrorMessage(err)}`);
      } finally {
        setLoading(false);
      }
    },
    [toast]
  );

  useEffect(() => {
    fetchBatches();
  }, [fetchBatches]);
  useVisibilityInterval(() => fetchBatches(true), 60000);

  useEffect(() => {
    api
      .get('/process-planning/processes')
      .then((res) => setProcesses(res.data))
      .catch((err) => toast.error(`Daftar proses gagal dimuat: ${getApiErrorMessage(err)}`));
  }, []);

  useEffect(() => {
    const hide = () => setHover(null);
    window.addEventListener('scroll', hide, true);
    return () => window.removeEventListener('scroll', hide, true);
  }, []);

  const active = useMemo(
    () => batches.filter((b) => STATUS_ORDER.includes(batchStatus(b)) && (process === 'semua' || processOf(b) === process)),
    [batches, process]
  );

  // Urutan dihitung dari seluruh antrean mesin, sebelum difilter, supaya nomornya tetap benar.
  const orders = useMemo(() => {
    const perMachine = new Map();
    active.forEach((b) => {
      if (machineOf(b) === NO_MACHINE) return;
      const no = rowOf(b);
      if (!perMachine.has(no)) perMachine.set(no, []);
      perMachine.get(no).push(b);
    });
    const result = new Map();
    perMachine.forEach((list) => {
      [...list]
        .sort(
          (a, b) =>
            STATUS_ORDER.indexOf(batchStatus(a)) - STATUS_ORDER.indexOf(batchStatus(b)) ||
            (a.position || 0) - (b.position || 0)
        )
        .forEach((b, i) => result.set(b.id, { index: i, text: `${i + 1} dari ${list.length}` }));
    });
    return result;
  }, [active]);

  const today = startOfDay(now);
  const todayKey = dayKey(today);

  const days = useMemo(() => {
    const base = new Date(`${todayKey}T00:00:00`);
    // Mundur sampai jadwal terlambat yang paling lama agar tetap terlihat
    const oldest = active.filter(canSchedule).map(plannedStart).filter(Boolean).sort((a, b) => a - b)[0];
    const back = oldest ? Math.round((base - startOfDay(oldest)) / 86400000) : 0;
    const daysBack = Math.min(MAX_DAYS_BACK, Math.max(DAYS_BACK, back));
    return Array.from({ length: daysBack + daysAhead }, (_, i) => addDays(base, i - daysBack));
  }, [todayKey, active, daysAhead]);

  const laneOptions = useMemo(
    () => [
      { value: 'ALL', label: 'Semua' },
      ...groupRows(
        [...new Map(active.map((b) => [rowOf(b), { machine_no: machineOf(b), batch: b }])).values()],
        processes,
        false
      ).map((g) => ({ value: g.key, label: g.short, title: g.label })),
    ],
    [active, processes]
  );

  const inLaneAndSearch = useMemo(() => {
    const q = search.trim().toLowerCase();
    return active.filter((b) => {
      if (lane !== 'ALL' && groupKeyOf(b, machineOf(b)) !== lane) return false;
      if (!q) return true;
      return [machineOf(b), b.machine_name, b.batch_no, b.reference_no, b.recipe_name, b.customer, b.article, b.color_name].some((v) =>
        String(v || '').toLowerCase().includes(q)
      );
    });
  }, [active, lane, search]);

  const reminderCounts = useMemo(() => {
    const counts = {};
    inLaneAndSearch.forEach((b) => {
      const r = reminderOf(b, now);
      if (r) counts[r] = (counts[r] || 0) + 1;
    });
    return counts;
  }, [inLaneAndSearch, now]);

  const lanes = useMemo(() => {
    const perMachine = new Map();
    inLaneAndSearch
      .filter((b) => !reminder || reminderOf(b, now) === reminder)
      .forEach((b) => {
        const row = rowOf(b);
        if (!perMachine.has(row)) perMachine.set(row, { row, machine_no: machineOf(b), batch: b, cells: {} });
        const { cells } = perMachine.get(row);
        const start = plannedStart(b);
        // Batch yang sedang jalan selalu berada di hari ini
        const key = batchStatus(b) === 'RUNNING' ? todayKey : start ? dayKey(start) : UNPLANNED;
        (cells[key] = cells[key] || []).push(b);
      });
    perMachine.forEach(({ cells }) =>
      Object.values(cells).forEach((list) =>
        list.sort(
          (a, b) =>
            (batchStatus(b) === 'RUNNING') - (batchStatus(a) === 'RUNNING') ||
            (plannedStart(a) || 0) - (plannedStart(b) || 0) ||
            (orders.get(a.id)?.index ?? 0) - (orders.get(b.id)?.index ?? 0)
        )
      )
    );
    return groupRows([...perMachine.values()], processes, process === 'semua');
  }, [inLaneAndSearch, reminder, now, todayKey, orders, processes, process]);

  const scrollToDay = useCallback(
    (date, behavior = 'smooth') => {
      const index = days.findIndex((d) => dayKey(d) === dayKey(date));
      // Di layar sempit kolom "Belum dijadwalkan" ikut tergeser, jadi lebarnya dihitung
      const offset = window.matchMedia('(min-width: 640px)').matches ? 0 : TRAY_WIDTH;
      if (index >= 0) scrollRef.current?.scrollTo({ left: offset + index * DAY_WIDTH, behavior });
    },
    [days]
  );

  // Posisi awal: hari ini (tampilan tanggal), atau sekitar jam sekarang / jadwal pertama (tampilan jam)
  useLayoutEffect(() => {
    const view = zoomKey || 'DAYS';
    if (centeredRef.current === view || lanes.length === 0) return;
    centeredRef.current = view;
    if (!zoomKey) {
      scrollToDay(lastDayRef.current ? new Date(`${lastDayRef.current}T00:00:00`) : new Date(), 'auto');
      return;
    }
    lastDayRef.current = zoomKey;
    const current = new Date();
    const starts = active
      .filter(canSchedule)
      .map(plannedStart)
      .filter((d) => d && dayKey(d) === zoomKey)
      .map(minutesOf);
    const from = zoomKey === dayKey(current) ? minutesOf(current) - 210 : Math.min(DEFAULT_HOUR * 60, ...starts) - 30;
    const offset = window.matchMedia('(min-width: 640px)').matches ? 0 : TRAY_WIDTH;
    scrollRef.current?.scrollTo({ left: offset + Math.max(0, toX(from)), behavior: 'auto' });
  }, [lanes, scrollToDay, zoomKey, active]);

  const handleScroll = (e) => {
    if (zoomKey) return;
    const { scrollLeft, clientWidth, scrollWidth } = e.currentTarget;
    const first = days[Math.min(days.length - 1, Math.round(scrollLeft / DAY_WIDTH))];
    setVisibleMonth(first.toLocaleDateString('id-ID', { month: 'long', year: 'numeric' }));
    if (scrollLeft + clientWidth > scrollWidth - DAY_WIDTH * 2) setDaysAhead((n) => Math.min(n + 14, 366));
  };

  const zoomDate = zoomKey ? new Date(`${zoomKey}T00:00:00`) : null;

  const slide = (direction) => {
    if (zoomDate) {
      setZoomKey(dayKey(addDays(zoomDate, direction)));
      return;
    }
    const el = scrollRef.current;
    if (!el) return;
    const step = Math.max(1, Math.floor(el.clientWidth / DAY_WIDTH) - 2);
    el.scrollBy({ left: direction * step * DAY_WIDTH, behavior: 'smooth' });
  };

  const goToDay = (date) => {
    if (zoomKey) setZoomKey(dayKey(date));
    else scrollToDay(date);
  };

  const selectReminder = (value) => {
    const next = reminder === value ? null : value;
    setReminder(next);
    if (next === 'LATE') {
      const first = inLaneAndSearch
        .filter((b) => reminderOf(b, now) === 'LATE')
        .map(plannedStart)
        .sort((a, b) => a - b)[0];
      if (first) goToDay(first < days[0] ? days[0] : first);
    } else if (next === 'TODAY' || next === 'TOMORROW') {
      goToDay(next === 'TOMORROW' ? addDays(today, 1) : today);
    }
  };

  // Geser kalender dengan menarik area kosong (mouse); layar sentuh memakai geser bawaan
  const startPan = (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0 || e.target.closest('[data-batch],button')) return;
    // Klik pada scrollbar tidak dianggap menggeser
    const box = e.currentTarget.getBoundingClientRect();
    if (e.clientY - box.top > e.currentTarget.clientHeight || e.clientX - box.left > e.currentTarget.clientWidth) return;
    panRef.current = { x: e.clientX, left: scrollRef.current.scrollLeft };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const movePan = (e) => {
    if (panRef.current) scrollRef.current.scrollLeft = panRef.current.left - (e.clientX - panRef.current.x);
  };
  const endPan = () => {
    panRef.current = null;
  };

  const replaceBatch = (updated) => setBatches((list) => list.map((b) => (b.id === updated.id ? updated : b)));
  const closeDetail = useCallback(() => setSelected(null), []);

  const schedule = async (batch, start) => {
    replaceBatch({ ...batch, planned_start_time: start ? start.toISOString() : null });
    try {
      replaceBatch(await saveSchedule(batch, start));
      toast.success(start ? `${batchLabel(batch)} dijadwalkan ${formatSchedule(start)}` : `Jadwal ${batchLabel(batch)} dihapus`, {
        duration: 2000, // singkat agar tidak lama menutupi tombol geser
      });
    } catch (err) {
      replaceBatch(batch);
      toast.error(`Jadwal gagal disimpan: ${getApiErrorMessage(err)}`);
    }
  };

  /** Batch hanya boleh jatuh di baris mesinnya sendiri dan bukan di hari yang sudah lewat. */
  const canDrop = (row, key) =>
    Boolean(dragging) && rowOf(dragging) === row && (key === UNPLANNED || key >= todayKey);

  const dropProps = (row, key, day) => {
    if (!canDrop(row, key)) return {};
    const cell = `${row}|${key}`;
    return {
      onDragOver: (e) => {
        e.preventDefault();
        if (dropCell !== cell) setDropCell(cell);
      },
      onDrop: (e) => {
        e.preventDefault();
        const batch = dragging;
        setDragging(null);
        setDropCell(null);
        const current = plannedStart(batch);
        if (key === UNPLANNED) {
          if (current) schedule(batch, null);
        } else if (!current || dayKey(current) !== key) {
          schedule(batch, dropTime(batch, day));
        }
      },
    };
  };

  /** Tampilan jam: posisi kursor menentukan jam mulai, dibulatkan 15 menit dan tidak sebelum sekarang. */
  const hourDropProps = (row) => {
    if (!canDrop(row, zoomKey)) return {};
    const cell = `${row}|${zoomKey}`;
    const minutesAt = (e) => {
      const x = e.clientX - e.currentTarget.getBoundingClientRect().left - grabRef.current;
      const snapped = Math.round(((x / HOUR_WIDTH) * 60) / SNAP_MINUTES) * SNAP_MINUTES;
      const current = new Date();
      const earliest = zoomKey === dayKey(current) ? Math.ceil((minutesOf(current) + 1) / SNAP_MINUTES) * SNAP_MINUTES : 0;
      return Math.min(DAY_MINUTES - SNAP_MINUTES, Math.max(earliest, snapped));
    };
    return {
      onDragOver: (e) => {
        e.preventDefault();
        setDropCell(cell);
        setDropMinutes(minutesAt(e));
      },
      onDrop: (e) => {
        e.preventDefault();
        const minutes = minutesAt(e);
        const batch = dragging;
        setDragging(null);
        setDropCell(null);
        const start = new Date(`${zoomKey}T00:00:00`);
        start.setHours(0, minutes, 0, 0);
        if (plannedStart(batch)?.getTime() !== start.getTime()) schedule(batch, start);
      },
    };
  };

  /** Kartu di garis waktu untuk satu mesin, ditambah batch jalan yang jam mulainya tidak diketahui. */
  const hourItems = (cells) => {
    const items = (cells[zoomKey] || [])
      .filter((b) => batchStatus(b) !== 'RUNNING')
      .map((batch) => ({
        batch,
        // Kartu menjelang tengah malam digeser agar tetap utuh di dalam hari itu
        left: Math.min(toX(minutesOf(plannedStart(batch))), toX(DAY_MINUTES) - CARD_WIDTH),
        width: CARD_WIDTH,
      }));
    const unknown = [];
    (cells[todayKey] || [])
      .filter((b) => batchStatus(b) === 'RUNNING')
      .forEach((batch) => {
        const since = runningSince(batch, now);
        if (!since) {
          if (zoomKey === todayKey) unknown.push(batch);
          return;
        }
        if (zoomKey > todayKey || zoomKey < dayKey(since)) return;
        const left = dayKey(since) === zoomKey ? toX(minutesOf(since)) : 0;
        const right = zoomKey === todayKey ? toX(minutesOf(now)) : toX(DAY_MINUTES);
        const width = Math.max(CARD_WIDTH, right - left);
        items.push({ batch, left: Math.min(left, toX(DAY_MINUTES) - width), width });
      });
    return { items: layoutHours(items), unknown };
  };

  const cellTone = (row, key) => {
    if (dropCell === `${row}|${key}`) return 'bg-primary/20';
    if (canDrop(row, key)) return 'bg-primary/5';
    return key === todayKey ? 'bg-primary/[0.04] dark:bg-primary/10' : '';
  };

  const renderBatch = (batch, style) => {
    const status = batchStatus(batch);
    const start = plannedStart(batch);
    const late = reminderOf(batch, now) === 'LATE';
    const order = orders.get(batch.id)?.text;
    const movable = canSchedule(batch);
    const since = status === 'RUNNING' && style ? runningSince(batch, now) : null;
    // Kartu yang sangat lebar: info ditaruh di dekat kursor, bukan di ujung kartu
    const show = (e) => {
      if (dragging) return;
      const { top, left, right } = e.currentTarget.getBoundingClientRect();
      const x = e.clientX || left;
      setHover({ batch, order, rect: right - left > 220 ? { top: top + CARD_STEP, left: x, right: x } : { top, left, right } });
    };
    const open = () => {
      setHover(null);
      setSelected({ batch, order });
    };
    return (
      <div
        key={batch.id}
        data-batch={batch.id}
        role="button"
        tabIndex={0}
        draggable={movable}
        style={style}
        aria-describedby={hover?.batch.id === batch.id ? 'batch-hover-card' : undefined}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', batch.id);
          grabRef.current = e.clientX - e.currentTarget.getBoundingClientRect().left;
          setHover(null);
          // Ditunda: mengubah DOM di dalam dragstart membatalkan drag di Chrome
          setTimeout(() => setDragging(batch), 0);
        }}
        onDragEnd={() => {
          setDragging(null);
          setDropCell(null);
        }}
        onMouseEnter={show}
        onMouseLeave={() => setHover(null)}
        onFocus={show}
        onBlur={() => setHover(null)}
        onClick={open}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          open();
        }}
        className={`${style ? 'absolute overflow-clip' : ''} select-none rounded-lg border px-2.5 py-1.5 text-left transition-colors ${
          movable ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
        } ${BATCH_STATUS[status].block} ${late ? '!border-danger/60' : ''} ${dragging?.id === batch.id ? 'opacity-40' : ''}`}
      >
        {/* Batang batch jalan bisa panjang: tulisannya ikut terlihat saat digeser */}
        <span className={since ? 'sticky left-[74px] block w-fit max-w-full sm:left-[266px]' : 'block'}>
        <span className="flex items-center justify-between gap-2 text-xs">
          <span className="truncate font-semibold">{batchLabel(batch)}</span>
          <span className={`shrink-0 text-[11px] tabular-nums ${late ? 'text-danger' : 'opacity-80'}`}>
            {since ? `Jalan sejak ${dayKey(since) === zoomKey ? formatTime(since) : formatSchedule(since)}` : status === 'RUNNING' ? 'Jalan' : start ? formatTime(start) : BATCH_STATUS[status].label}
          </span>
        </span>
        {style ? (
          // Tampilan jam: tinggi kartu tetap dua baris, warna ikut di baris resep
          <span className="flex items-center gap-1.5 text-[11px]">
            <span className="min-w-0 flex-1 truncate opacity-80">{batch.recipe_name || 'Tanpa nama resep'}</span>
            <BatchColor batch={batch} compact />
          </span>
        ) : (
          <>
            <span className="block truncate text-[11px] opacity-80">{batch.recipe_name || 'Tanpa nama resep'}</span>
            <BatchColor batch={batch} />
          </>
        )}
        </span>
      </div>
    );
  };

  const filtersActive = lane !== 'ALL' || reminder || search.trim() !== '';
  const line = 'border-stroke dark:border-strokedark';
  const machineCell = 'sticky left-0 z-10 w-16 shrink-0 bg-white dark:bg-boxdark sm:w-20';
  const trayCell = 'w-44 shrink-0 bg-gray-50 dark:bg-[#222224] sm:sticky sm:left-20 sm:z-10';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-black dark:text-white">Kalender Produksi</h2>
          <p className="mt-0.5 text-xs text-body dark:text-bodydark">
            {zoomKey
              ? 'Tarik batch ke jam mulainya. Lebar kartu bukan lama proses, kecuali batch yang sedang jalan.'
              : 'Tarik batch ke tanggal untuk menjadwalkan. Klik tanggal untuk melihat jamnya.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 text-sm text-black dark:text-white">
            {zoomDate
              ? zoomDate.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
              : visibleMonth || now.toLocaleDateString('id-ID', { month: 'long', year: 'numeric' })}
          </span>
          <button
            type="button"
            onClick={() => slide(-1)}
            aria-label="Geser ke hari sebelumnya"
            className={`${CONTROL} inline-flex w-8 items-center justify-center`}
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button type="button" onClick={() => goToDay(new Date())} className={`${CONTROL} px-3`}>
            Hari ini
          </button>
          <button
            type="button"
            onClick={() => slide(1)}
            aria-label="Geser ke hari berikutnya"
            className={`${CONTROL} inline-flex w-8 items-center justify-center`}
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          <Segmented
            label="Skala waktu"
            value={zoomKey ? 'HOURS' : 'DAYS'}
            onChange={(v) => setZoomKey(v === 'HOURS' ? zoomKey || todayKey : null)}
            options={[
              { value: 'DAYS', label: 'Tanggal' },
              { value: 'HOURS', label: 'Jam' },
            ]}
          />
        </div>
      </div>

      <Segmented
        label="Proses"
        value={process}
        onChange={(key) => {
          setParams(key === DYEING ? {} : { proses: key });
          setLane('ALL');
        }}
        options={[
          { value: 'semua', label: 'Semua proses' },
          { value: DYEING, label: 'Celup' },
          ...processes.map((p) => ({ value: p.key, label: p.label })),
        ]}
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {REMINDERS.map(({ value, label, tone }) => {
          const count = reminderCounts[value] || 0;
          return (
            <button
              key={value}
              type="button"
              data-reminder={value}
              aria-pressed={reminder === value}
              onClick={() => selectReminder(value)}
              className={`flex items-baseline justify-between rounded-2xl border px-4 py-3 text-left transition-colors ${
                reminder === value
                  ? 'border-primary bg-primary/5 dark:bg-primary/15'
                  : 'border-stroke bg-white hover:border-primary/40 dark:border-strokedark dark:bg-boxdark'
              }`}
            >
              <span className="text-xs text-body dark:text-bodydark">{label}</span>
              <span className={`text-xl tabular-nums ${count > 0 ? tone : 'text-gray-400'}`}>{count}</span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {process !== 'semua' && laneOptions.length > 2 && (
          <Segmented label={process === DYEING ? 'Filter lane' : 'Filter area'} options={laneOptions} value={lane} onChange={setLane} />
        )}
        <div className="relative min-w-[150px] flex-1 sm:w-52 sm:flex-none">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-gray-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Cari batch"
            placeholder="Cari batch atau mesin"
            className={`${CONTROL} w-full pl-8 pr-3 outline-none focus:border-primary`}
          />
        </div>
        {filtersActive && (
          <button
            type="button"
            onClick={() => {
              setLane('ALL');
              setReminder(null);
              setSearch('');
            }}
            className="h-8 px-2 text-xs text-primary hover:underline"
          >
            Reset
          </button>
        )}
        <div className="ml-auto flex items-center gap-3 text-[11px] text-body dark:text-bodydark">
          {STATUS_ORDER.map((s) => (
            <span key={s} className="inline-flex items-center gap-1.5">
              <span className={`h-2 w-2 rounded-full ${BATCH_STATUS[s].dot}`} />
              {BATCH_STATUS[s].label}
            </span>
          ))}
          <button
            type="button"
            onClick={() => fetchBatches()}
            disabled={loading}
            aria-label="Muat ulang"
            title="Muat ulang"
            className={`${CONTROL} inline-flex w-8 items-center justify-center`}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {lanes.length > 0 ? (
        <div
          ref={scrollRef}
          role="region"
          aria-label="Jadwal per mesin"
          onScroll={handleScroll}
          onPointerDown={startPan}
          onPointerMove={movePan}
          onPointerUp={endPan}
          onPointerCancel={endPan}
          className="max-h-[calc(100vh-190px)] min-h-[320px] overflow-auto rounded-2xl border border-stroke bg-white shadow-xs dark:border-strokedark dark:bg-boxdark"
        >
          <div className="w-max min-w-full">
            <div className={`sticky top-0 z-20 flex border-b bg-white text-xs dark:bg-boxdark ${line}`}>
              <div className={`${machineCell} flex items-center px-3 py-2 text-body dark:text-bodydark`}>Mesin</div>
              <div className={`${trayCell} flex items-center px-3 py-2 text-body dark:text-bodydark`}>Belum dijadwalkan</div>
              {zoomKey && (
                <div className={`relative h-11 shrink-0 ${line}`} style={{ width: toX(DAY_MINUTES) }}>
                  {Array.from({ length: 24 }, (_, h) => (
                    <span
                      key={h}
                      style={{ left: toX(h * 60), width: HOUR_WIDTH }}
                      className={`absolute inset-y-0 flex items-start border-l px-2 pt-1.5 tabular-nums text-body dark:text-bodydark ${line}`}
                    >
                      {String(h).padStart(2, '0')}.00
                    </span>
                  ))}
                  {zoomKey === todayKey && (
                    <span
                      style={{ left: toX(minutesOf(now)) }}
                      className="absolute bottom-1 -translate-x-1/2 rounded-full bg-danger px-1.5 py-0.5 text-[10px] leading-none tabular-nums text-white"
                    >
                      {formatTime(now)}
                    </span>
                  )}
                </div>
              )}
              {!zoomKey && days.map((d) => {
                const key = dayKey(d);
                const isToday = key === todayKey;
                return (
                  <button
                    type="button"
                    title="Lihat jamnya"
                    onClick={() => setZoomKey(key)}
                    key={key}
                    style={{ width: DAY_WIDTH }}
                    aria-current={isToday ? 'date' : undefined}
                    className={`flex shrink-0 items-center gap-2 border-l px-2.5 py-2 text-left hover:bg-primary/10 ${line} ${
                      isToday ? 'bg-primary/[0.04] dark:bg-primary/10' : ''
                    } ${key < todayKey ? 'opacity-50' : ''}`}
                  >
                    <span
                      className={`inline-flex h-7 min-w-[28px] items-center justify-center rounded-full text-sm tabular-nums ${
                        isToday
                          ? 'bg-primary font-semibold text-white'
                          : d.getDay() === 0
                            ? 'text-danger'
                            : 'text-black dark:text-white'
                      }`}
                    >
                      {d.getDate()}
                    </span>
                    <span className="text-[11px] text-body dark:text-bodydark">
                      {isToday ? 'Hari ini' : d.toLocaleDateString('id-ID', { weekday: 'long' })}
                      {d.getDate() === 1 && ` · ${d.toLocaleDateString('id-ID', { month: 'short' })}`}
                    </span>
                  </button>
                );
              })}
            </div>

            {lanes.map(({ key: groupKey, label: groupLabel, items: machines }) => (
              <section key={groupKey} aria-label={groupLabel}>
                <h3 className={`border-b bg-gray-50 py-1.5 text-[11px] text-body dark:bg-white/5 dark:text-bodydark ${line}`}>
                  <span className="sticky left-3">{groupLabel}</span>
                </h3>
                {machines.map(({ row, machine_no, batch, label, cells }) => {
                  const hours = zoomKey ? hourItems(cells) : null;
                  return (
                  <div key={row} data-machine={machine_no} className={`flex border-b ${line}`}>
                    <div className={`${machineCell} px-2 py-2.5 text-xs font-semibold text-black dark:text-white sm:px-3`} title={batch.machine_name || machine_no}>
                      {label}
                    </div>
                    <div className={trayCell} data-day={UNPLANNED} {...dropProps(row, UNPLANNED)}>
                      <div
                        className={`h-full max-h-[200px] min-h-[58px] space-y-1 overflow-y-auto p-1.5 ${cellTone(row, UNPLANNED)}`}
                      >
                        {(hours?.unknown || []).map((b) => renderBatch(b))}
                        {(cells[UNPLANNED] || []).map((b) => renderBatch(b))}
                      </div>
                    </div>
                    {hours && (
                      <div
                        data-day={zoomKey}
                        style={{
                          width: toX(DAY_MINUTES),
                          minHeight: Math.max(58, Math.max(0, ...hours.items.map((i) => i.level + 1)) * CARD_STEP + 10),
                          backgroundImage: `repeating-linear-gradient(to right, var(--tail-card-border) 0 1px, transparent 1px ${HOUR_WIDTH}px)`,
                        }}
                        className={`relative shrink-0 transition-colors ${canDrop(row, zoomKey) ? 'bg-primary/5' : ''}`}
                        {...hourDropProps(row)}
                      >
                        {hours.items.map((i) =>
                          renderBatch(i.batch, { left: i.left + 2, top: 6 + i.level * CARD_STEP, width: i.width - 2 })
                        )}
                        {zoomKey === todayKey && (
                          <span
                            aria-hidden="true"
                            style={{ left: toX(minutesOf(now)) }}
                            className="pointer-events-none absolute inset-y-0 w-px bg-danger"
                          />
                        )}
                        {dropCell === `${row}|${zoomKey}` && dropMinutes != null && (
                          <span
                            aria-hidden="true"
                            style={{ left: toX(dropMinutes) }}
                            className="pointer-events-none absolute inset-y-0 z-[5] border-l-2 border-primary"
                          >
                            <span className="absolute left-0 top-0 rounded-r-md bg-primary px-1.5 py-0.5 text-[11px] tabular-nums text-white">
                              {formatTime(new Date(2000, 0, 1, 0, dropMinutes))}
                            </span>
                          </span>
                        )}
                      </div>
                    )}
                    {!zoomKey && days.map((d) => {
                      const key = dayKey(d);
                      return (
                        <div
                          key={key}
                          data-day={key}
                          style={{ width: DAY_WIDTH }}
                          className={`min-h-[58px] shrink-0 space-y-1 border-l p-1.5 transition-colors ${line} ${cellTone(row, key)}`}
                          {...dropProps(row, key, d)}
                        >
                          {(cells[key] || []).map((b) => renderBatch(b))}
                        </div>
                      );
                    })}
                  </div>
                  );
                })}
              </section>
            ))}
          </div>
        </div>
      ) : (
        <div className="rounded-2xl border border-stroke bg-white py-14 text-center text-xs text-body dark:border-strokedark dark:bg-boxdark dark:text-bodydark">
          {loading ? 'Memuat…' : filtersActive ? 'Tidak ada batch yang cocok dengan filter.' : process === DYEING ? 'Belum ada batch.' : 'Belum ada rencana. Tambahkan lewat Planning Board.'}
        </div>
      )}

      {hover && !selected && !dragging && <HoverCard hover={hover} />}

      {selected && (
        <BatchDetailModal batch={selected.batch} order={selected.order} onClose={closeDetail} onSaved={replaceBatch} />
      )}
    </div>
  );
};

export default CalendarView;
