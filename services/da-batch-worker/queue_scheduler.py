"""
3-Lane Priority Work Queue Scheduler for da-batch-worker.

Priority Lanes:
- P0 (0): BATCH_TRANSITION / FINALIZE_BATCH (highest priority, never starved)
- P1 (1): FAST_STATUS_POLL (lightweight STATUS.ACT every ~15s, fair-ordered)
- P2 (2): HEAVY_LOGS_SYNC  (PR<batch>.LOG / ALARMS.LOG / EVENTS.LOG with FTP SIZE check every ~60s)

Guarantees:
- At most 1 in-flight task per machine_no at any time (eliminates host socket contention).
- Deduplication prevents piling duplicate tasks for the same (lane, machine_no).
- Fair scheduling inside the same priority via monotonic sequence / due time.
"""

import heapq
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Dict, Optional, Set, Tuple

PRIORITY_FINALIZE = 0
PRIORITY_FAST = 1
PRIORITY_HEAVY = 2


@dataclass(order=True)
class ScheduledTask:
    priority: int
    due_at: float
    seq: int
    lane: str = field(compare=False)
    machine_no: str = field(compare=False)
    payload: Dict[str, Any] = field(compare=False, default_factory=dict)


class PriorityMachineQueue:
    """Thread-safe 3-lane priority queue with per-machine active guard and deduplication."""

    def __init__(self):
        self._mu = threading.Lock()
        self._cv = threading.Condition(self._mu)
        self._heap: list = []
        self._seq = 0
        self._queued_keys: Set[Tuple[str, str]] = set()
        self._in_flight_machines: Set[str] = set()
        self._deferred: list = []

    def enqueue(
        self,
        priority: int,
        lane: str,
        machine_no: str,
        payload: Optional[Dict[str, Any]] = None,
        due_at: Optional[float] = None,
    ) -> bool:
        m_key = (machine_no or "").strip().upper()
        if not m_key:
            return False
        dedup_key = (lane, m_key)
        # Allow multiple P0 finalize jobs for different batches on same machine
        if lane == "FINALIZE":
            job_id = str((payload or {}).get("id") or (payload or {}).get("batch_ref") or (payload or {}).get("batch_no") or "")
            dedup_key = (lane, f"{m_key}:{job_id}")

        with self._cv:
            if dedup_key in self._queued_keys:
                return False
            self._seq += 1
            task = ScheduledTask(
                priority=int(priority),
                due_at=time.monotonic() if due_at is None else float(due_at),
                seq=self._seq,
                lane=lane,
                machine_no=m_key,
                payload=dict(payload or {}),
            )
            self._queued_keys.add(dedup_key)
            heapq.heappush(self._heap, task)
            self._cv.notify()
            return True

    def pop_ready(self, timeout: float = 0.5) -> Optional[ScheduledTask]:
        """Returns highest-priority due task whose machine is not currently in-flight."""
        deadline = time.monotonic() + max(0.0, timeout)
        with self._cv:
            while True:
                now = time.monotonic()
                skipped = []
                chosen: Optional[ScheduledTask] = None
                next_due: Optional[float] = None

                while self._heap:
                    t = heapq.heappop(self._heap)
                    if t.due_at > now:
                        skipped.append(t)
                        if next_due is None or t.due_at < next_due:
                            next_due = t.due_at
                        continue
                    if t.machine_no in self._in_flight_machines:
                        skipped.append(t)
                        continue
                    chosen = t
                    break

                for s in skipped:
                    heapq.heappush(self._heap, s)

                if chosen is not None:
                    self._in_flight_machines.add(chosen.machine_no)
                    return chosen

                remain = deadline - time.monotonic()
                if remain <= 0:
                    return None
                wait_for = remain
                if next_due is not None:
                    wait_for = min(wait_for, max(0.05, next_due - time.monotonic()))
                self._cv.wait(timeout=wait_for)

    def complete(self, task: ScheduledTask) -> None:
        """Marks machine idle so queued lower-priority or follow-up tasks can proceed."""
        m_key = task.machine_no
        if task.lane == "FINALIZE":
            job_id = str(task.payload.get("id") or task.payload.get("batch_ref") or task.payload.get("batch_no") or "")
            dedup_key = (task.lane, f"{m_key}:{job_id}")
        else:
            dedup_key = (task.lane, m_key)

        with self._cv:
            self._in_flight_machines.discard(m_key)
            self._queued_keys.discard(dedup_key)
            self._cv.notify_all()

    def stats(self) -> Dict[str, int]:
        with self._mu:
            p0 = sum(1 for t in self._heap if t.priority == PRIORITY_FINALIZE)
            p1 = sum(1 for t in self._heap if t.priority == PRIORITY_FAST)
            p2 = sum(1 for t in self._heap if t.priority == PRIORITY_HEAVY)
            return {
                "p0_finalize": p0,
                "p1_fast": p1,
                "p2_heavy": p2,
                "in_flight": len(self._in_flight_machines),
                "total_queued": len(self._heap),
            }
