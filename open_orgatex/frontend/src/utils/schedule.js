import { api } from '../services/api';
import { batchStatus } from './batchStatus';
import { planToBatch } from './processPlans';

export const SCHEDULE_CHANGED = 'orgatex:schedule-changed';

export const startOfDay = (date) => {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
};

export const addDays = (date, n) => {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
};

const pad = (n) => String(n).padStart(2, '0');

/** YYYY-MM-DD menurut jam lokal */
export const dayKey = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** Nilai untuk <input type="datetime-local"> */
export const toInputValue = (date) => `${dayKey(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}`;

export const plannedStart = (batch) => {
  if (!batch?.planned_start_time) return null;
  const d = new Date(batch.planned_start_time);
  return Number.isNaN(d.getTime()) ? null : d;
};

export const formatTime = (d) => `${pad(d.getHours())}.${pad(d.getMinutes())}`;

export const formatSchedule = (d) =>
  `${d.toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short' })}, ${formatTime(d)}`;

export const canSchedule = (batch) => ['PLANNING', 'QUEUED'].includes(batchStatus(batch));

/** 'LATE' | 'TODAY' | 'TOMORROW' | 'LATER' | 'NONE'; batch yang sudah jalan tidak perlu diingatkan (null) */
export const reminderOf = (batch, now = new Date()) => {
  if (!canSchedule(batch)) return null;
  const start = plannedStart(batch);
  if (!start) return 'NONE';
  if (start < now) return 'LATE';
  const days = Math.round((startOfDay(start) - startOfDay(now)) / 86400000);
  return days === 0 ? 'TODAY' : days === 1 ? 'TOMORROW' : 'LATER';
};

/** start: Date, atau null untuk menghapus jadwal. Mengembalikan batch terbaru. */
export const saveSchedule = async (batch, start) => {
  const url = batch.plan_id
    ? `/process-planning/${batch.plan_id}/schedule`
    : `/planning/${encodeURIComponent(batch.id)}/schedule`;
  const res = await api.put(url, { planned_start_time: start ? start.toISOString() : null });
  window.dispatchEvent(new Event(SCHEDULE_CHANGED));
  return batch.plan_id ? planToBatch(res.data) : res.data.batch;
};
