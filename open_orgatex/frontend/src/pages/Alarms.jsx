import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useLocation } from 'react-router-dom';
import { RefreshCw, ArrowUp, ArrowDown, Search } from 'lucide-react';
import Segmented, { CONTROL } from '../components/UI/Segmented';
import { OTHER_LANE, groupByLane } from '../utils/machineLane';

const ROW_LIMIT = 500;

// Tanggal lokal (toISOString memakai UTC, jadi salah hari sebelum pukul 07.00 WIB)
const localDate = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const SEVERITY = {
  CRITICAL: { label: 'Kritis', className: 'text-danger', dot: 'bg-danger' },
  WARNING: { label: 'Peringatan', className: 'text-black dark:text-white', dot: 'bg-blue-400' },
  INFO: { label: 'Info', className: 'text-body dark:text-bodydark', dot: 'bg-gray-300 dark:bg-gray-500' },
};

const API_BASE = '/api';

const isInterventionItem = (al) =>
  Boolean(al.is_intervention || ['0', '20', '256', '5899'].includes(String(al.alarm_code)));

const Alarms = () => {
  const location = useLocation();
  const initialMachineFromUrl = new URLSearchParams(location.search).get('machine');

  const [machines, setMachines] = useState([]);
  const [selectedMachine, setSelectedMachine] = useState(initialMachineFromUrl || '1A');
  const [alarms, setAlarms] = useState([]);
  const [availableDates, setAvailableDates] = useState([]);
  const [selectedDate, setSelectedDate] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [sortOrder, setSortOrder] = useState('desc');
  const [searchTerm, setSearchTerm] = useState('');
  const [loading, setLoading] = useState(false);
  const [counts, setCounts] = useState(null);
  const [lastUpdated, setLastUpdated] = useState('');

  // Ambil daftar mesin sekali saat halaman dibuka (tanpa polling realtime)
  useEffect(() => {
    fetch(`${API_BASE}/machines/`)
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data) && data.length > 0) {
          const sorted = [...data].sort((a, b) =>
            (a.machine_no || '').localeCompare(b.machine_no || '', undefined, {
              numeric: true,
              sensitivity: 'base',
            })
          );
          setMachines(sorted);
          const urlMach = new URLSearchParams(window.location.search).get('machine');
          const machNos = sorted.map((m) => m.machine_no);
          if (urlMach && machNos.includes(urlMach)) {
            setSelectedMachine(urlMach);
          } else if (!machNos.includes(selectedMachine)) {
            setSelectedMachine(sorted[0].machine_no);
          }
        }
      })
      .catch((err) => console.error('Gagal memuat daftar mesin:', err));
  }, []);

  // Ambil data alarm secara manual / saat filter berubah (TIDAK REALTIME / tanpa interval)
  const fetchAlarms = useCallback(
    async (
      mach = selectedMachine,
      dateFilter = selectedDate,
      cat = categoryFilter,
      sortOrd = sortOrder
    ) => {
      if (!mach) return;
      setLoading(true);
      try {
        const q = new URLSearchParams();
        if (dateFilter) q.append('date', dateFilter);
        if (cat && cat !== 'ALL') q.append('category', cat);
        q.append('order_by', 'datetime');
        q.append('order', sortOrd);
        q.append('limit', String(ROW_LIMIT));

        const res = await fetch(`${API_BASE}/logs/alarms/${mach}?${q.toString()}`);
        if (res.ok) {
          const data = await res.json();
          const rows = Array.isArray(data.alarms) ? data.alarms : [];
          setAlarms(rows);
          // Server hanya mengirim tipe yang dipilih, jadi jumlah per tipe dihitung saat "Semua" dimuat
          if (cat === 'ALL') {
            const interventions = rows.filter(isInterventionItem).length;
            setCounts({ ALL: rows.length, ALARM: rows.length - interventions, INTERVENTION: interventions });
          }
          if (Array.isArray(data.available_dates)) {
            setAvailableDates(data.available_dates);
          }
          setLastUpdated(new Date().toLocaleTimeString('id-ID'));
        }
      } catch (err) {
        console.error('Gagal mengambil data alarm:', err);
      } finally {
        setLoading(false);
      }
    },
    [selectedMachine, selectedDate, categoryFilter, sortOrder]
  );

  useEffect(() => {
    fetchAlarms(selectedMachine, selectedDate, categoryFilter, sortOrder);
  }, [selectedMachine, selectedDate, categoryFilter, sortOrder, fetchAlarms]);

  const filteredAlarms = useMemo(() => {
    let list = [...alarms];

    if (selectedDate) {
      list = list.filter((ev) => {
        const evDate = ev.date || (ev.timestamp || ev.alarm_timestamp || '').slice(0, 10);
        return !evDate || evDate === selectedDate;
      });
    }

    if (categoryFilter === 'ALARM') {
      list = list.filter((ev) => !isInterventionItem(ev));
    } else if (categoryFilter === 'INTERVENTION') {
      list = list.filter((ev) => isInterventionItem(ev));
    }

    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase();
      list = list.filter((al) => {
        const hay = `${al.alarm_code || ''} ${al.alarm_title || ''} ${al.alarm_text || ''} ${al.alarm_detail || ''} ${al.description || ''} ${al.batch_no || ''} ${al.step_no || ''}`.toLowerCase();
        return hay.includes(q);
      });
    }

    list.sort((a, b) => {
      const rawA = a.timestamp || a.alarm_timestamp || '';
      const rawB = b.timestamp || b.alarm_timestamp || '';
      const tA = rawA ? new Date(rawA.replace(' ', 'T')).getTime() : 0;
      const tB = rawB ? new Date(rawB.replace(' ', 'T')).getTime() : 0;
      return sortOrder === 'asc' ? tA - tB : tB - tA;
    });

    return list;
  }, [alarms, selectedDate, categoryFilter, searchTerm, sortOrder]);

  const selectedMachineInfo = useMemo(
    () => machines.find((m) => m.machine_no === selectedMachine),
    [machines, selectedMachine]
  );

  const todayStr = localDate();
  const dateOptions = [...new Set([selectedDate, todayStr, ...availableDates].filter(Boolean))].sort().reverse();
  const formatDate = (iso) =>
    new Date(`${iso}T00:00:00`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });

  const changeMachine = (no) => {
    setSelectedMachine(no);
    setSelectedDate('');
    setCounts(null);
  };
  const changeDate = (date) => {
    setSelectedDate(date);
    setCounts(null);
  };
  const toggleSort = () => setSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'));
  const SortIcon = sortOrder === 'desc' ? ArrowDown : ArrowUp;
  const atLimit = alarms.length >= ROW_LIMIT;

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-semibold tracking-tight text-black dark:text-white">Alarm Monitor</h2>
        <p className="mt-0.5 text-xs text-body dark:text-bodydark">
          {[
            `Mesin ${selectedMachine}`,
            selectedMachineInfo?.group_name,
            selectedMachineInfo?.ip_address,
            lastUpdated && `dimuat pukul ${lastUpdated}`,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <select
          value={selectedMachine}
          onChange={(e) => changeMachine(e.target.value)}
          aria-label="Mesin"
          className={`${CONTROL} pl-3 pr-8 outline-none focus:border-primary`}
        >
          {machines.length === 0 && <option value={selectedMachine}>Mesin {selectedMachine}</option>}
          {groupByLane(machines).map(({ lane, items }) => (
            <optgroup key={lane} label={lane === OTHER_LANE ? lane : `Lane ${lane}`}>
              {items.map((m) => (
                <option key={m.machine_no} value={m.machine_no}>
                  Mesin {m.machine_no}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <select
          value={selectedDate}
          onChange={(e) => changeDate(e.target.value)}
          aria-label="Tanggal"
          className={`${CONTROL} pl-3 pr-8 outline-none focus:border-primary`}
        >
          <option value="">Semua tanggal</option>
          {dateOptions.map((d) => (
            <option key={d} value={d}>
              {d === todayStr ? 'Hari ini' : formatDate(d)}
            </option>
          ))}
        </select>
        <Segmented
          label="Tipe kejadian"
          value={categoryFilter}
          onChange={setCategoryFilter}
          options={[
            { value: 'ALL', label: 'Semua', count: counts?.ALL },
            { value: 'ALARM', label: 'Alarm', count: counts?.ALARM },
            { value: 'INTERVENTION', label: 'Operator', count: counts?.INTERVENTION },
          ]}
        />
        <div className="relative min-w-0 flex-1 sm:w-56 sm:flex-none">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-gray-400" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            aria-label="Cari alarm"
            placeholder="Cari kode, deskripsi, batch"
            className={`${CONTROL} w-full pl-8 pr-3 outline-none focus:border-primary`}
          />
        </div>
        <button
          type="button"
          onClick={() => fetchAlarms()}
          disabled={loading}
          aria-label="Muat ulang"
          title="Muat ulang"
          className={`${CONTROL} ml-auto inline-flex w-8 items-center justify-center`}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <div className="overflow-hidden rounded-2xl border border-stroke bg-white shadow-xs dark:border-strokedark dark:bg-boxdark">
        {filteredAlarms.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-xs">
              <thead>
                <tr className="border-b border-stroke text-body dark:border-strokedark dark:text-bodydark">
                  <th className="px-4 py-2.5 font-normal" aria-sort={sortOrder === 'desc' ? 'descending' : 'ascending'}>
                    <button type="button" onClick={toggleSort} className="inline-flex items-center gap-1 hover:text-black dark:hover:text-white">
                      Waktu
                      <SortIcon className="h-3 w-3" />
                    </button>
                  </th>
                  <th className="px-4 py-2.5 font-normal">Kejadian</th>
                  <th className="px-4 py-2.5 font-normal">Kode</th>
                  <th className="px-4 py-2.5 font-normal">Step</th>
                  <th className="px-4 py-2.5 font-normal">Tingkat</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stroke dark:divide-strokedark">
                {filteredAlarms.map((al, idx) => {
                  const rawTs = al.timestamp || al.alarm_timestamp || '';
                  const [dPart, tPart] = rawTs.includes(' ') ? rawTs.split(' ') : [al.date || rawTs, al.time || ''];
                  const severity = SEVERITY[String(al.severity || 'WARNING').toUpperCase()] || SEVERITY.WARNING;
                  const title = al.alarm_title || al.alarm_text || al.description || `Kode ${al.alarm_code}`;
                  const showDetail = al.alarm_detail && al.alarm_detail.toLowerCase() !== (al.alarm_title || '').toLowerCase();

                  return (
                    <tr key={al.id || idx} className="align-top hover:bg-gray-50 dark:hover:bg-white/5">
                      <td className="whitespace-nowrap px-4 py-2.5 tabular-nums">
                        <span className="text-black dark:text-white">{tPart || '-'}</span>
                        <span className="block text-[11px] text-body dark:text-bodydark">{dPart || '-'}</span>
                      </td>
                      <td className="px-4 py-2.5" title={al.alarm_found && al.alarm_source ? `Sumber: ${al.alarm_source}` : undefined}>
                        <span className="font-medium text-black dark:text-white">{title}</span>
                        <span className="block text-[11px] text-body dark:text-bodydark">
                          {[isInterventionItem(al) ? 'Operator' : 'Alarm', al.batch_no && `Batch ${al.batch_no}`, showDetail && al.alarm_detail]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 tabular-nums text-body dark:text-bodydark">{al.alarm_code}</td>
                      <td className="px-4 py-2.5 tabular-nums text-body dark:text-bodydark">{al.step_no || '-'}</td>
                      <td className="whitespace-nowrap px-4 py-2.5">
                        <span className={`inline-flex items-center gap-1.5 ${severity.className}`}>
                          <span className={`h-1.5 w-1.5 rounded-full ${severity.dot}`} />
                          {severity.label}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="border-t border-stroke px-4 py-2.5 text-[11px] text-body dark:border-strokedark dark:text-bodydark">
              {filteredAlarms.length} catatan
              {atLimit && ` · hanya ${ROW_LIMIT} catatan ${sortOrder === 'desc' ? 'terbaru' : 'terlama'} yang dimuat, pilih tanggal untuk melihat yang lain`}
            </p>
          </div>
        ) : (
          <p className="py-14 text-center text-xs text-body dark:text-bodydark">
            {loading
              ? 'Memuat…'
              : searchTerm.trim()
                ? 'Tidak ada catatan yang cocok dengan pencarian.'
                : `Tidak ada catatan untuk Mesin ${selectedMachine}${selectedDate ? ` pada ${formatDate(selectedDate)}` : ''}.`}
          </p>
        )}
      </div>
    </div>
  );
};

export default Alarms;
