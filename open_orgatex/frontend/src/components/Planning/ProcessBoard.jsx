import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DragDropContext, Draggable, Droppable } from '@hello-pangea/dnd';
import { Check, Play, Plus, RefreshCw, Search, Undo2 } from 'lucide-react';
import { api, getApiErrorMessage } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import Segmented, { CONTROL } from '../UI/Segmented';
import ProcessPlanModal from './ProcessPlanModal';
import { BATCH_STATUS } from '../../utils/batchStatus';
import { formatSchedule, plannedStart, reminderOf } from '../../utils/schedule';
import LaneHeader from './LaneHeader';

const BACKLOG = 'PLANNING';
const CARD =
  'flex cursor-pointer select-none flex-col justify-between rounded-xl border p-2.5 text-xs shadow-xs transition-colors hover:border-primary/50';

/** order = nomor antrean di mesin; tanpa order = masih perencanaan. */
const PlanCard = ({ plan, order, onOpen, onStatus, children }) => {
  const running = plan.status === 'RUNNING';
  const start = plannedStart(plan);
  const status = BATCH_STATUS[plan.status];
  const specs = [
    plan.color_name,
    plan.fabric_weight_kg != null && `${plan.fabric_weight_kg} kg`,
    plan.fabric_length_m != null && `${plan.fabric_length_m} m`,
  ].filter(Boolean);

  return (
    <>
      <div>
        <div className="flex items-center gap-1.5">
          {order && (
            <span
              className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] tabular-nums ${
                order === 1 ? 'bg-primary text-white' : 'bg-gray-100 text-gray-600 dark:bg-meta-4 dark:text-gray-300'
              }`}
            >
              {order}
            </span>
          )}
          <button type="button" onClick={onOpen} title={plan.batch_no} className="min-w-0 flex-1 truncate text-left font-semibold text-black dark:text-white">
            {plan.batch_no}
          </button>
          {order && <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] ${status.badge}`}>{status.label}</span>}
        </div>
        <p className="mt-1 truncate text-body dark:text-bodydark" title={plan.article || ''}>
          {plan.article || plan.customer || '–'}
        </p>
        {specs.length > 0 && (
          <p className="flex items-center gap-1.5 text-[11px] text-body dark:text-bodydark">
            {plan.color_hex && (
              <span className="h-2.5 w-2.5 shrink-0 rounded-full border border-black/10" style={{ backgroundColor: plan.color_hex }} />
            )}
            <span className="truncate">{specs.join(' · ')}</span>
          </p>
        )}
        {start && !running && (
          <p className={`truncate text-[11px] ${reminderOf(plan) === 'LATE' ? 'text-danger' : 'text-primary dark:text-secondary'}`}>
            Jadwal {formatSchedule(start)}
          </p>
        )}
        {running && plan.started_at && (
          <p className="truncate text-[11px] text-primary dark:text-secondary">Mulai {formatSchedule(new Date(plan.started_at))}</p>
        )}
      </div>
      {children}
      {order === 1 && (
        <div className="mt-2 flex items-center gap-1">
          <button
            type="button"
            onClick={() => onStatus(plan, running ? 'DONE' : 'RUNNING')}
            className="inline-flex h-6 flex-1 items-center justify-center gap-1 rounded-md bg-primary/10 text-[11px] text-primary transition-colors hover:bg-primary/20 dark:text-secondary"
          >
            {running ? <Check className="h-3 w-3" /> : <Play className="h-3 w-3" />}
            {running ? 'Selesai' : 'Mulai'}
          </button>
          {running && (
            <button
              type="button"
              onClick={() => onStatus(plan, 'QUEUED')}
              title="Kembalikan ke antrean"
              aria-label="Kembalikan ke antrean"
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-body hover:bg-gray-100 dark:text-bodydark dark:hover:bg-meta-4"
            >
              <Undo2 className="h-3 w-3" />
            </button>
          )}
        </div>
      )}
    </>
  );
};

/** Papan rencana untuk satu proses di luar celup. Tidak mengirim apa pun ke mesin. */
const ProcessBoard = ({ process, processes, tabs }) => {
  const { toast, confirm } = useToast();
  const [plans, setPlans] = useState([]);
  const [state, setState] = useState('loading'); // loading | ready | error
  const [show, setShow] = useState('ALL');
  const [search, setSearch] = useState('');
  const [modal, setModal] = useState(null); // { plan }; plan null = rencana baru
  const closeModal = useCallback(() => setModal(null), []);
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    requestRef.current += 1;
    const id = requestRef.current;
    try {
      const res = await api.get('/process-planning', { params: { process: process.key } });
      if (id !== requestRef.current) return;
      setPlans(res.data);
      setState('ready');
    } catch {
      if (id === requestRef.current) setState('error');
    }
  }, [process.key]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 15000);
    return () => {
      clearInterval(timer);
      requestRef.current += 1;
    };
  }, [load]);

  const lanes = useMemo(() => {
    const map = new Map();
    plans.forEach((p) => {
      const key = p.machine_no || BACKLOG;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(p);
    });
    map.forEach((list) => list.sort((a, b) => a.position - b.position));
    return map;
  }, [plans]);
  const laneOf = (no) => lanes.get(no) || [];

  const q = search.trim().toLowerCase();
  const matches = (p) => [p.batch_no, p.customer, p.article, p.color_name].some((v) => String(v || '').toLowerCase().includes(q));
  const areas = [...new Set(process.machines.map((m) => m.area))];
  const machines = process.machines.filter(
    (m) =>
      (show === 'ALL' || (show === 'QUEUE' ? laneOf(m.machine_no).length > 0 : m.area === show)) &&
      (!q || `${m.machine_no} ${m.name}`.toLowerCase().includes(q) || laneOf(m.machine_no).some(matches))
  );
  const backlog = laneOf(BACKLOG);
  const boardRef = useRef(null);

  // Antrean panjang: mulai dari sisi mesin supaya batch nomor 1 selalu terlihat
  const queueKey = machines.map((m) => `${m.machine_no}:${laneOf(m.machine_no).length}`).join('|');
  useEffect(() => {
    boardRef.current?.querySelectorAll('[data-rfd-droppable-id]').forEach((el) => {
      el.scrollLeft = el.scrollWidth;
    });
  }, [queueKey]);

  const machineName = (no) => process.machines.find((m) => m.machine_no === no)?.name;

  const save = async (action) => {
    requestRef.current += 1; // jawaban muat ulang yang lebih lama jangan menimpa perubahan ini
    try {
      await action();
    } catch (err) {
      toast.error(getApiErrorMessage(err));
    }
    load();
  };

  const move = (plan, machineNo, position) => {
    setPlans((prev) => {
      const target = prev
        .filter((p) => (p.machine_no || null) === machineNo && p.id !== plan.id)
        .sort((a, b) => a.position - b.position);
      target.splice(position - 1, 0, { ...plan, machine_no: machineNo, status: machineNo ? 'QUEUED' : 'PLANNING' });
      const renumbered = new Map(target.map((p, i) => [p.id, { ...p, position: i + 1 }]));
      return prev.map((p) => renumbered.get(p.id) || p);
    });
    save(() => api.put(`/process-planning/${plan.id}/move`, { machine_no: machineNo, position }));
  };

  const onDragEnd = ({ source, destination, draggableId }) => {
    if (!destination || (source.droppableId === destination.droppableId && source.index === destination.index)) return;
    const plan = plans.find((p) => String(p.id) === draggableId);
    if (!plan) return;
    if (destination.droppableId === BACKLOG) {
      move(plan, null, destination.index + 1);
      return;
    }
    // Antrean tampil terbalik: paling kanan (dekat mesin) adalah nomor 1
    const length = laneOf(destination.droppableId).length + (source.droppableId === destination.droppableId ? 0 : 1);
    move(plan, destination.droppableId, Math.max(1, length - destination.index));
  };

  const setStatus = async (plan, status) => {
    if (status === 'DONE') {
      const ok = await confirm(`Batch ${plan.batch_no} ditandai selesai dan hilang dari papan ${process.label}.`, {
        title: `Selesaikan ${plan.batch_no}?`,
        confirmText: 'Selesai',
      });
      if (!ok) return;
    }
    save(() => api.put(`/process-planning/${plan.id}/status`, { status }));
  };

  const renderCard = (plan, index, children, className = '') => (
    <Draggable key={plan.id} draggableId={String(plan.id)} index={index} isDragDisabled={plan.status === 'RUNNING'}>
      {(provided, snapshot) => (
        <div
          ref={provided.innerRef}
          {...provided.draggableProps}
          {...provided.dragHandleProps}
          onClick={(e) => {
            if (!e.target.closest('button, select')) setModal({ plan });
          }}
          className={`${CARD} ${className} ${q && !matches(plan) ? 'opacity-40' : ''} ${
            plan.status === 'RUNNING'
              ? 'border-primary/50 bg-blue-50 dark:bg-blue-950'
              : 'border-stroke bg-white dark:border-strokedark dark:bg-boxdark'
          } ${snapshot.isDragging ? 'shadow-xl ring-2 ring-primary' : ''}`}
        >
          {children}
        </div>
      )}
    </Draggable>
  );

  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-black dark:text-white">Planning Board</h2>
          <p className="mt-0.5 text-xs text-body dark:text-bodydark">
            {backlog.length} rencana · {plans.length - backlog.length} antrean dan jalan. Mulai dan selesai ditandai di sini, tidak dibaca dari mesin.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setModal({ plan: null })}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs text-white transition-colors hover:bg-primary/90"
        >
          <Plus className="h-3.5 w-3.5" />
          Batch
        </button>
      </div>

      {tabs}

      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label="Mesin yang ditampilkan"
          value={show}
          onChange={setShow}
          options={[
            { value: 'ALL', label: 'Semua', count: process.machines.length },
            { value: 'QUEUE', label: 'Ada antrean', count: process.machines.filter((m) => laneOf(m.machine_no).length > 0).length },
            ...(areas.length > 1 ? areas.map((a) => ({ value: a, label: a })) : []),
          ]}
        />
        <div className="relative min-w-[150px] flex-1 sm:w-52 sm:flex-none">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-gray-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari mesin atau batch"
            aria-label="Cari mesin atau batch"
            className={`${CONTROL} w-full pl-8 pr-3 outline-none focus:border-primary`}
          />
        </div>
        <button type="button" onClick={load} aria-label="Muat ulang" title="Muat ulang" className={`${CONTROL} ml-auto inline-flex w-8 items-center justify-center`}>
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
      </div>

      {state === 'error' && (
        <p className="rounded-xl border border-stroke bg-white p-3 text-danger dark:border-strokedark dark:bg-boxdark">
          Rencana gagal dimuat, isi papan mungkin belum terbaru. Coba muat ulang.
        </p>
      )}

      <DragDropContext onDragEnd={onDragEnd}>
        <div className="flex flex-col items-stretch gap-3 lg:flex-row lg:items-start">
          <div className="flex w-full shrink-0 flex-col rounded-2xl border border-stroke bg-white p-3 dark:border-strokedark dark:bg-boxdark lg:w-72 lg:sticky lg:top-[72px] lg:max-h-[calc(100dvh-84px)]">
            <div className="mb-2 flex items-baseline justify-between px-0.5">
              <span className="text-sm font-semibold text-black dark:text-white">Perencanaan</span>
              <span className="text-[11px] text-body dark:text-bodydark">{backlog.length} batch</span>
            </div>
            <Droppable droppableId={BACKLOG}>
              {(provided, snapshot) => (
                <div
                  ref={provided.innerRef}
                  {...provided.droppableProps}
                  className={`max-h-[820px] min-h-24 flex-1 space-y-2 lg:max-h-none overflow-y-auto rounded-lg p-1 ${snapshot.isDraggingOver ? 'bg-primary/5' : ''}`}
                >
                  {backlog.map((p, i) =>
                    renderCard(
                      p,
                      i,
                      <PlanCard plan={p} onOpen={() => setModal({ plan: p })}>
                        <select
                          value=""
                          onChange={(e) => move(p, e.target.value, laneOf(e.target.value).length + 1)}
                          aria-label={`Alokasikan ${p.batch_no} ke mesin`}
                          className={`${CONTROL} mt-2 w-full pl-2.5 pr-8 outline-none focus:border-primary`}
                        >
                          <option value="" disabled>Ke mesin…</option>
                          {process.machines.map((m) => (
                            <option key={m.machine_no} value={m.machine_no}>{m.name}</option>
                          ))}
                        </select>
                      </PlanCard>
                    )
                  )}
                  {provided.placeholder}
                  {backlog.length === 0 && !snapshot.isDraggingOver && state !== 'error' && (
                    <p className="p-4 text-center text-body dark:text-bodydark">
                      {state === 'loading' ? 'Memuat…' : 'Belum ada rencana. Tekan Batch untuk menambah.'}
                    </p>
                  )}
                </div>
              )}
            </Droppable>
          </div>

          <div ref={boardRef} className="min-w-0 flex-1 space-y-2.5">
            {machines.map((m, row) => {
              const items = laneOf(m.machine_no);
              return (
                <React.Fragment key={m.machine_no}>
                  {areas.length > 1 && m.area !== machines[row - 1]?.area && (
                    <LaneHeader
                      name={m.area}
                      machines={machines.filter((x) => x.area === m.area).length}
                      batches={machines.filter((x) => x.area === m.area).reduce((n, x) => n + laneOf(x.machine_no).length, 0)}
                    />
                  )}
                  <div className="flex min-h-[84px] items-stretch overflow-hidden rounded-2xl border border-stroke bg-white dark:border-strokedark dark:bg-boxdark">
                    <Droppable droppableId={m.machine_no} direction="horizontal">
                      {(provided, snapshot) => (
                        <div
                          ref={provided.innerRef}
                          {...provided.droppableProps}
                          className={`flex min-w-0 flex-1 items-stretch gap-2 overflow-x-auto p-2 transition-colors ${snapshot.isDraggingOver ? 'bg-primary/10' : ''}`}
                        >
                          {items.length > 0 && <div className="pointer-events-none ml-auto" />}
                          {items.length === 0 && !snapshot.isDraggingOver && (
                            <span className="m-auto text-gray-400">Kosong · tarik batch ke sini</span>
                          )}
                          {[...items].reverse().map((p, i) =>
                            renderCard(
                              p,
                              i,
                              <PlanCard plan={p} order={items.length - i} onOpen={() => setModal({ plan: p })} onStatus={setStatus} />,
                              'w-[185px] shrink-0'
                            )
                          )}
                          {provided.placeholder}
                        </div>
                      )}
                    </Droppable>
                    <div className="w-32 shrink-0 border-l border-stroke bg-gray-50 p-2.5 dark:border-strokedark dark:bg-white/5 sm:w-44">
                      <p className="text-sm font-semibold text-black dark:text-white">{m.name}</p>
                      <p className="text-[11px] text-body dark:text-bodydark">{m.machine_no}</p>
                      <p className="mt-1 text-[11px] text-body dark:text-bodydark">{items.length} batch</p>
                    </div>
                  </div>
                </React.Fragment>
              );
            })}
            {machines.length === 0 && (
              <p className="rounded-2xl border border-stroke bg-white p-6 text-center text-body dark:border-strokedark dark:bg-boxdark dark:text-bodydark">
                {show === 'QUEUE' && !q ? 'Belum ada mesin dengan antrean.' : 'Tidak ada mesin atau batch yang cocok.'}
              </p>
            )}
          </div>
        </div>
      </DragDropContext>

      {modal && (
        <ProcessPlanModal
          process={process}
          processes={processes}
          plan={modal.plan}
          machineName={machineName(modal.plan?.machine_no)}
          onClose={closeModal}
          onSaved={load}
        />
      )}
    </div>
  );
};

export default ProcessBoard;
