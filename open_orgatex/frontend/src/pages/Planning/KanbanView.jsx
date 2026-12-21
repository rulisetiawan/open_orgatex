import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { DragDropContext, Droppable, Draggable } from '@hello-pangea/dnd';
import { 
  Plus, 
  Download, 
  Send,
  RefreshCw, 
  Trash2, 
  X, 
  Cpu, 
  Sparkles, 
  Lock,
  ArrowLeft,
  Search,
  MoveRight,
  Rows3,
  Database
} from 'lucide-react';
import axios from 'axios';
import { useToast } from '../../context/ToastContext';
import BatchFormulaPreview from '../../components/Formulas/BatchFormulaPreview';
import MachineAutocomplete from '../../components/Forms/MachineAutocomplete';
import MachineIpLink from '../../components/Machines/MachineIpLink';
import { BatchDetailModal } from '../../components/Planning/BatchDetail';
import { formatSchedule, plannedStart, reminderOf } from '../../utils/schedule';
import Segmented, { CONTROL } from '../../components/UI/Segmented';
import { BATCH_STATUS } from '../../utils/batchStatus';
import { compareByLane, machineLane } from '../../utils/machineLane';
import LaneHeader from '../../components/Planning/LaneHeader';
import { FABRIC_TYPE_OPTIONS, COLOR_SHADE_OPTIONS, DYE_TYPE_OPTIONS } from '../../utils/formulaEval';

const API_BASE = '/api/planning';

const ScheduleLine = ({ batch }) => {
  const start = plannedStart(batch);
  if (!start) return null;
  return (
    <p className={`truncate text-[11px] leading-snug ${reminderOf(batch) === 'LATE' ? 'text-danger' : 'text-primary dark:text-secondary'}`}>
      Jadwal {formatSchedule(start)}
    </p>
  );
};

const KanbanView = ({ tabs = null }) => {
  const [detail, setDetail] = useState(null);
  const closeDetail = useCallback(() => setDetail(null), []);
  // Klik di kartu membuka detail, kecuali pada tombol atau pilihan di dalamnya
  const openOnClick = (batch, order) => ({
    role: 'button',
    tabIndex: 0,
    'aria-label': `Detail batch ${batch.batch_no}`,
    onClick: (e) => {
      if (!e.target.closest('button, select, input, a')) setDetail({ batch, order });
    },
    onKeyDown: (e) => {
      if (e.key === 'Enter' && e.target === e.currentTarget) setDetail({ batch, order });
    },
  });
  const { toast, confirm, confirmTwice } = useToast();
  const [compactDensity, setCompactDensity] = useState(false);
  const [batches, setBatches] = useState([]);
  const [machineList, setMachineList] = useState([]);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  
  // Search & Filter state
  const [planningSearch, setPlanningSearch] = useState('');
  const [machineSearch, setMachineSearch] = useState('');
  const [machineFilterType, setMachineFilterType] = useState('KEY_MACHINES');
  const [selectedGroup, setSelectedGroup] = useState('SEMUA');

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [availablePrograms, setAvailablePrograms] = useState([
    { no: 401, name: 'M_0401.PRG - Reactive Dyeing Standard' },
    { no: 182, name: 'M_0182.PRG - Cotton Scouring & Bleach' },
    { no: 502, name: 'M_0502.PRG - Disperse Poly Jet 130C' },
    { no: 1, name: 'M_0001.PRG - Quick Rinsing & Neutral' },
  ]);

  // Form State
  const [form, setForm] = useState({
    batch_no: '',
    reference_no: '',
    machine_no: 'DA01',
    program_no: 1,
    recipe_name: 'Reactive Dyeing Standard Formula',
    customer: 'PT. SMM JETFLOW',
    article: 'CM 30S RIB 100% Cotton',
    color_code: '1650159',
    color_name: 'UNGU TUA',
    color_hex: '#800080',
    fabric_weight_kg: 350.0,
    liquor_ratio: 6.0,
    total_water_l: '',
    fabric_length: 200.0,
    fabric_type: 'COTTON',
    color_shade: 'SEDANG',
    fabric_gsm: 180,
    dye_type: 'REACTIVE',
    chamber_count: 1,
    redye: 0,
    import_state: 0,
    note1: '',
    type_of_procedure_no: 1,
    process_type_1: 1,
    process_type_2: 1,
    parameters: {
      '11': '2',
      '15': '',
      '16': '',
      '17': '',
      '18': '',
      '20': '6',
    },
    status: 'PLANNING'
  });

  // FTP Dispatch Batch Modal State
  const [ftpDispatchModalOpen, setFtpDispatchModalOpen] = useState(false);
  const [batchToDispatch, setBatchToDispatch] = useState(null);
  const [dispatchIp, setDispatchIp] = useState('192.168.1.95');
  const [dispatchModel, setDispatchModel] = useState('network_ot');
  const [isDispatching, setIsDispatching] = useState(false);
  const [isBulkSending, setIsBulkSending] = useState(false);

  // Bulk Send Antrean to Any HMI Controller (dengan 2x Popup Konfirmasi)
  const handleBulkSendToHmi = async (machNo = 'DA01') => {
    const queuedBatches = batches.filter(
      b => b.machine_no === machNo && (b.status === 'QUEUED' || b.status === 'RUNNING')
    );

    if (queuedBatches.length === 0) {
      toast.info(`Tidak ada batch antrean aktif untuk mesin ${machNo}.`);
      return;
    }

    const machObj = machines.find(m => m.machine_no === machNo);
    const targetIp = machObj?.ip_address || (machNo === 'DA01' || machNo === 'M_95' ? '192.168.1.95' : '172.16.110.100');

    const approved = await confirmTwice({
      title1: `Konfirmasi 1/2 — Kirim Bulk Antrean ke HMI ${machNo}`,
      message1: `Sistem akan mengompilasi ${queuedBatches.length} batch antrean ke berkas QUEUE.BTD & folder batch, lalu mengunggahnya ke HMI Mesin ${machNo} (${targetIp}:21).\n\nPastikan urutan antrean sudah benar.`,
      confirmText1: 'Lanjut ke Konfirmasi Akhir (1/2)',
      title2: `⚠️ KONFIRMASI AKHIR (2/2) — Replace Antrean HMI ${machNo}`,
      message2: `PERINGATAN: Tindakan ini akan MENIMPA (replace) antrean aktif QUEUE.BTD di kontroler produksi HMI Mesin ${machNo} (${targetIp}) dengan ${queuedBatches.length} batch.\n\nApakah Anda YAKIN 100% ingin mengirim sekarang?`,
      confirmText2: `Ya, Kirim Antrean ke HMI ${machNo}`,
    });
    if (!approved) return;

    setIsBulkSending(true);
    try {
      const res = await axios.post('/api/ftp/bulk-replace-queue', {
        machine_no: machNo,
        ip: targetIp,
        port: 21
      });
      toast.success(res.data.message || `Berhasil mengirim ${queuedBatches.length} batch antrean ke HMI ${machNo}!`);
      fetchBatches();
    } catch (err) {
      const msg = err.response?.data?.detail || (typeof err.response?.data === 'string' ? err.response.data : err.message);
      toast.error(`Gagal mengirim antrean ke HMI ${machNo}: ` + msg);
    } finally {
      setIsBulkSending(false);
    }
  };

  const fetchBatches = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await axios.get(`${API_BASE}/`);
      setBatches(res.data || []);
    } catch (err) {
      console.error('Gagal mengambil data batch:', err);
    } finally {
      if (!silent) setLoading(false);
    }
  };

  const fetchPrograms = async () => {
    try {
      const res = await axios.get('/api/programs/');
      if (res.data && res.data.length > 0) {
        setAvailablePrograms(res.data.map(p => {
          const pNo = p.program_number || p.program_no;
          const pName = p.program_name || p.name || 'Program';
          return {
            no: pNo,
            name: `M_${String(pNo).padStart(4, '0')}.PRG - ${pName}`,
            rawName: pName,
            mach: p.machine_code
          };
        }));
      }
    } catch (err) {
      // Keep defaults
    }
  };

  const fetchMachines = async () => {
    try {
      const res = await axios.get('/api/machines');
      if (res.data && Array.isArray(res.data) && res.data.length > 0) {
        setMachineList(res.data);
      } else {
        setMachineList([
          { machine_no: 'DA01', display_name: 'SETEX 797CE Mesin DA01', group_name: 'Dyeing Section A', controller_type: 'SETEX 797CE', ip_address: '192.168.1.95', status: 'ONLINE' },
          { machine_no: 'M_95', display_name: 'SETEX 797CE Mesin DA01 (M_95)', group_name: 'Dyeing Section A', controller_type: 'SETEX 797CE', ip_address: '192.168.1.95', status: 'ONLINE' },
          { machine_no: '1A', display_name: 'Mesin 1A', group_name: 'Section A', controller_type: 'SECOM 777', ip_address: '172.16.110.101', status: 'ONLINE' },
          { machine_no: '2A', display_name: 'Mesin 2A', group_name: 'Section A', controller_type: 'SECOM 777', ip_address: '172.16.110.102', status: 'ONLINE' },
          { machine_no: '3A', display_name: 'Mesin 3A', group_name: 'Section A', controller_type: 'SECOM 777', ip_address: '172.16.110.103', status: 'ONLINE' },
          { machine_no: '1B', display_name: 'Mesin 1B', group_name: 'Section B', controller_type: 'SECOM 777', ip_address: '172.16.110.104', status: 'ONLINE' },
          { machine_no: '2B', display_name: 'Mesin 2B', group_name: 'Section B', controller_type: 'SECOM 777', ip_address: '172.16.110.105', status: 'ONLINE' },
        ]);
      }
    } catch (err) {
      console.error('Gagal mengambil data mesin:', err);
    }
  };

  useEffect(() => {
    fetchBatches();
    fetchPrograms();
    fetchMachines();
    const timer = setInterval(() => {
      fetchBatches(true);
    }, 15000);
    return () => clearInterval(timer);
  }, []);

  const handleSyncDB = async () => {
    setSyncing(true);
    try {
      const res = await axios.post('/api/database/sync');
      toast.success(res.data.message || 'Sinkronisasi PostgreSQL & SQLite selesai!');
      fetchBatches();
    } catch (err) {
      const msg = err.response?.data?.detail || (typeof err.response?.data === 'string' ? err.response.data : err.message);
      toast.error('Gagal sinkronisasi DB: ' + msg);
    } finally {
      setSyncing(false);
    }
  };

  const planningBatches = useMemo(() => {
    let list = batches.filter(b => (b.status || '').toUpperCase() === 'PLANNING');
    if (planningSearch.trim()) {
      const q = planningSearch.toLowerCase();
      list = list.filter(b => 
        (b.batch_no || '').toLowerCase().includes(q) ||
        (b.reference_no || '').toLowerCase().includes(q) ||
        (b.recipe_name || '').toLowerCase().includes(q) ||
        (b.customer || '').toLowerCase().includes(q) ||
        (b.article || '').toLowerCase().includes(q) ||
        (b.color_name || '').toLowerCase().includes(q)
      );
    }
    return list.sort((a, b) => (a.position || 0) - (b.position || 0));
  }, [batches, planningSearch]);

  const batchesByMachine = useMemo(() => {
    const map = {};
    batches.forEach(b => {
      const st = (b.status || '').toUpperCase();
      if (st === 'QUEUED' || st === 'RUNNING') {
        const m = (b.machine_no || 'DA01').toUpperCase();
        if (!map[m]) map[m] = [];
        map[m].push(b);
      }
    });
    Object.keys(map).forEach(m => {
      map[m].sort((a, b) => (a.position || 0) - (b.position || 0));
    });
    return map;
  }, [batches]);

  const { availableGroups, groupCounts } = useMemo(() => {
    const counts = {};
    machineList.forEach(m => {
      const g = (m.group_name || '').trim();
      if (g) {
        counts[g] = (counts[g] || 0) + 1;
      }
    });
    const sortedGroups = Object.keys(counts).sort((a, b) => a.localeCompare(b));
    return {
      availableGroups: ['SEMUA', ...sortedGroups],
      groupCounts: counts,
    };
  }, [machineList]);

  const handleSelectGroup = (groupVal) => {
    setSelectedGroup(groupVal);
    if (groupVal !== 'SEMUA' && machineFilterType === 'KEY_MACHINES') {
      setMachineFilterType('ALL');
    }
  };

  // Pencarian mesin mencakup semua mesin, bukan hanya DA01 & M_95
  const handleMachineSearch = (text) => {
    setMachineSearch(text);
    if (text.trim() && machineFilterType === 'KEY_MACHINES') setMachineFilterType('ALL');
  };

  const displayedMachines = useMemo(() => {
    let list = [...machineList];

    list.sort((a, b) => {
      const isAKey = a.machine_no === 'DA01' || a.machine_no === 'M_95';
      const isBKey = b.machine_no === 'DA01' || b.machine_no === 'M_95';
      if (isAKey && !isBKey) return -1;
      if (!isAKey && isBKey) return 1;
      return compareByLane(a, b);
    });

    if (machineFilterType === 'KEY_MACHINES') {
      list = list.filter(m => m.machine_no === 'DA01' || m.machine_no === 'M_95');
    } else if (machineFilterType === 'WITH_QUEUES') {
      list = list.filter(m => (batchesByMachine[m.machine_no.toUpperCase()] || []).length > 0);
    }

    if (selectedGroup !== 'SEMUA') {
      list = list.filter(m => m.group_name === selectedGroup);
    }

    if (machineSearch.trim()) {
      const q = machineSearch.toLowerCase();
      list = list.filter(m => 
        m.machine_no.toLowerCase().includes(q) || 
        (m.display_name || '').toLowerCase().includes(q) ||
        (m.ip_address || '').toLowerCase().includes(q)
      );
    }

    return list;
  }, [machineList, machineFilterType, selectedGroup, machineSearch, batchesByMachine]);

  // Antrean panjang: mulai dari ujung kanan supaya batch #1 (paling dekat mesin) selalu terlihat
  const queueKey = displayedMachines
    .map((m) => `${m.machine_no}:${(batchesByMachine[m.machine_no.toUpperCase()] || []).length}`)
    .join('|');
  useEffect(() => {
    document.querySelectorAll('[data-rfd-droppable-id^="MACHINE_"]').forEach((el) => {
      el.scrollLeft = el.scrollWidth;
    });
  }, [queueKey]);

  const totalMachinesWithQueue = useMemo(() => {
    return Object.keys(batchesByMachine).filter(m => batchesByMachine[m].length > 0).length;
  }, [batchesByMachine]);

  const totalQueuedBatches = useMemo(() => {
    return Object.values(batchesByMachine).reduce((acc, curr) => acc + curr.length, 0);
  }, [batchesByMachine]);

  // Drag and Drop Handler: supports reversed visual order towards the machine on the right
  const onDragEnd = async (result) => {
    if (!result.destination) return;
    const { source, destination, draggableId } = result;

    if (source.droppableId === destination.droppableId && source.index === destination.index) {
      return;
    }

    const draggedItem = batches.find(b => b.id === draggableId);
    const draggedStatus = (draggedItem?.status || '').toUpperCase();
    if (draggedStatus === 'QUEUED' || draggedStatus === 'RUNNING') {
      toast.info('Batch berstatus Antrian / Proses tidak dapat diedit atau dipindahkan.');
      return;
    }

    const destCol = destination.droppableId;
    let newStatus = 'QUEUED';
    let newMachine = null;
    let calculatedPos = destination.index + 1;

    if (destCol === 'PLANNING') {
      newStatus = 'PLANNING';
      calculatedPos = destination.index + 1;
    } else if (destCol.startsWith('MACHINE_')) {
      newMachine = destCol.replace('MACHINE_', '');
      newStatus = 'QUEUED';

      const targetItems = batchesByMachine[newMachine.toUpperCase()] || [];
      const totalLen = source.droppableId === destination.droppableId 
        ? targetItems.length 
        : targetItems.length + 1;

      // In the machine lane, items are displayed reversed:
      // index totalLen - 1 (closest to machine on right) = #1 (position 1)
      // index 0 (furthest from machine on left) = #totalLen (last in queue)
      calculatedPos = Math.max(1, totalLen - destination.index);
    }

    setBatches(prev => prev.map(b => {
      if (b.id === draggableId) {
        return {
          ...b,
          status: newStatus,
          ...(newMachine ? { machine_no: newMachine } : {}),
          position: calculatedPos
        };
      }
      return b;
    }));

    try {
      const payload = {
        status: newStatus,
        position: calculatedPos
      };
      if (newMachine) {
        payload.machine_no = newMachine;
      }
      await axios.put(`${API_BASE}/${draggableId}`, payload);
      fetchBatches();
    } catch (err) {
      console.error('Gagal memperbarui alokasi batch:', err);
      fetchBatches();
    }
  };

  const handleQuickAssign = async (batchId, targetMachine) => {
    try {
      await axios.put(`${API_BASE}/${batchId}`, {
        status: 'QUEUED',
        machine_no: targetMachine,
        position: 1 // Assigned as next or queue
      });
      toast.success(`Batch dipindahkan ke antrean ${targetMachine}.`);
      fetchBatches();
    } catch (err) {
      toast.error('Gagal memindahkan batch ke mesin: ' + (err.response?.data?.detail || err.message));
    }
  };

  const handleStatusChange = async (batchId, newStatus) => {
    try {
      await axios.put(`${API_BASE}/${batchId}`, { status: newStatus });
      fetchBatches();
    } catch (err) {
      toast.error('Gagal mengubah status batch: ' + (err.response?.data?.detail || err.message));
    }
  };

  const handleCreateBatch = async (e) => {
    e.preventDefault();
    if (!form.batch_no.trim()) {
      toast.warning('Mohon isi Nomor Batch terlebih dahulu.');
      return;
    }

    try {
      const cleanParams = {};
      Object.entries(form.parameters || {}).forEach(([k, v]) => {
        if (v !== '' && v !== null && v !== undefined && !Number.isNaN(Number(v))) {
          cleanParams[k] = Number(v);
        }
      });
      const payload = {
        ...form,
        total_water_l: form.total_water_l !== '' && form.total_water_l !== null
          ? Number(form.total_water_l)
          : null,
        parameters: cleanParams,
      };
      await axios.post(`${API_BASE}/`, payload);
      setIsModalOpen(false);
      toast.success(`Batch #${form.batch_no} berhasil dibuat.`);
      setForm((prev) => ({
        ...prev,
        batch_no: '',
        reference_no: '',
        note1: '',
      }));
      fetchBatches();
    } catch (err) {
      toast.error(err.response?.data?.detail || 'Gagal membuat batch baru.');
    }
  };

  const handleDeleteBatch = async (batchId, batchNo) => {
    const ok = await confirm(`Yakin ingin menghapus Batch #${batchNo}?`, {
      title: 'Hapus Batch',
      confirmText: 'Ya, Hapus',
      danger: true,
    });
    if (!ok) return;
    try {
      await axios.delete(`${API_BASE}/${batchId}`);
      setBatches(batches.filter(b => b.id !== batchId));
      toast.success(`Batch #${batchNo} berhasil dihapus.`);
    } catch (err) {
      toast.error('Gagal menghapus batch.');
    }
  };

  const handleDownloadZip = (batchId) => {
    window.location.href = `${API_BASE}/export-zip/${batchId}`;
  };

  const handleExecuteDispatch = async () => {
    if (!batchToDispatch) return;
    const machNo = batchToDispatch.machine_no;
    const targetIp = dispatchIp.trim();

    const approved = await confirmTwice({
      title1: `Konfirmasi 1/2 — Kirim Batch ke HMI ${machNo}`,
      message1: `Batch: ${batchToDispatch.batch_no} (Ref: ${batchToDispatch.reference_no})\nProgram: M_${String(batchToDispatch.program_no || 1).padStart(4, '0')}.PRG\nTarget HMI: Mesin ${machNo} (${targetIp}:21)\n\nPastikan mesin dan batch sudah benar.`,
      confirmText1: 'Lanjut ke Konfirmasi Akhir (1/2)',
      title2: `⚠️ KONFIRMASI AKHIR (2/2) — Tulis Batch ke HMI ${machNo}`,
      message2: `PERINGATAN: File BATCHREF.REF & .PRG akan ditulis langsung ke kontroler HMI Mesin ${machNo} (${targetIp}).\n\nApakah Anda YAKIN 100% ingin mengirim batch ini sekarang?`,
      confirmText2: `Ya, Kirim ke HMI ${machNo}`,
    });
    if (!approved) return;

    setIsDispatching(true);
    try {
      let targetDir = '/Network/F/OT/BATCH';
      if (dispatchModel === '797') {
        targetDir = '/Flashdisk/SC797CE/BATCH';
      } else if (dispatchModel === '777') {
        targetDir = '/Storage/sc777ce/BATCH';
      }
      const res = await axios.post('/api/ftp/dispatch-batch', {
        ip: dispatchIp.trim(),
        port: 21,
        batch_id: batchToDispatch.id,
        controller_type: dispatchModel,
        target_dir: targetDir
      });
      toast.success(res.data.message || `Batch ${batchToDispatch.batch_no} berhasil dikirim ke Kontroler FTP!`);
      setFtpDispatchModalOpen(false);
      fetchBatches();
    } catch (err) {
      const msg = err.response?.data?.detail || (typeof err.response?.data === 'string' ? err.response.data : err.message);
      toast.error('Gagal mengirim batch via FTP: ' + msg);
    } finally {
      setIsDispatching(false);
    }
  };

  useEffect(() => {
    if (!isModalOpen && !ftpDispatchModalOpen) return;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setIsModalOpen(false);
        setFtpDispatchModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isModalOpen, ftpDispatchModalOpen]);

  const totalWater = (form.fabric_weight_kg * form.liquor_ratio).toFixed(1);

  return (
    <div className={compactDensity ? 'space-y-2 text-[11px]' : 'space-y-3 text-xs'}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-black dark:text-white">Planning Board</h2>
          <p className="mt-0.5 text-xs text-body dark:text-bodydark">
            {planningBatches.length} rencana · {totalQueuedBatches} antrean dan jalan
          </p>
        </div>
        <button
          type="button"
          onClick={() => setIsModalOpen(true)}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs text-white hover:bg-primary/90 transition-colors"
        >
          <Plus className="h-3.5 w-3.5" />
          Batch
        </button>
      </div>

      {tabs}

      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label="Mesin yang ditampilkan"
          value={machineFilterType}
          onChange={(v) => {
            setMachineFilterType(v);
            if (v === 'KEY_MACHINES') {
              setSelectedGroup('SEMUA');
              setMachineSearch('');
            }
          }}
          options={[
            { value: 'KEY_MACHINES', label: 'DA01 & M_95' },
            { value: 'WITH_QUEUES', label: 'Ada antrean', count: totalMachinesWithQueue },
            { value: 'ALL', label: 'Semua', count: machineList.length },
          ]}
        />
        <select
          value={selectedGroup}
          onChange={(e) => handleSelectGroup(e.target.value)}
          aria-label="Filter grup mesin"
          className={`${CONTROL} max-w-[190px] pl-3 pr-8 outline-none focus:border-primary`}
        >
          <option value="SEMUA">Semua grup</option>
          {availableGroups
            .filter((g) => g !== 'SEMUA')
            .map((g) => (
              <option key={g} value={g}>{g} ({groupCounts[g] || 0})</option>
            ))}
        </select>
        <div className="relative min-w-[150px] flex-1 sm:w-44 sm:flex-none">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-gray-400" />
          <input
            type="text"
            placeholder="Cari mesin atau IP"
            aria-label="Cari mesin atau IP"
            value={machineSearch}
            onChange={(e) => handleMachineSearch(e.target.value)}
            className={`${CONTROL} w-full pl-8 pr-3 outline-none focus:border-primary`}
          />
        </div>
        {(selectedGroup !== 'SEMUA' || machineSearch.trim() !== '') && (
          <button
            type="button"
            onClick={() => {
              setSelectedGroup('SEMUA');
              setMachineSearch('');
            }}
            className="h-8 px-2 text-xs text-primary hover:underline"
          >
            Reset
          </button>
        )}
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => setCompactDensity((v) => !v)}
            aria-pressed={compactDensity}
            aria-label="Tampilan padat"
            title="Tampilan padat"
            className={`${CONTROL} inline-flex w-8 items-center justify-center ${compactDensity ? '!text-primary' : ''}`}
          >
            <Rows3 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={handleSyncDB}
            disabled={syncing}
            aria-label="Sinkronkan database"
            title="Sinkronkan database"
            className={`${CONTROL} inline-flex w-8 items-center justify-center`}
          >
            <Database className={`h-3.5 w-3.5 ${syncing ? 'animate-pulse' : ''}`} />
          </button>
          <button
            type="button"
            onClick={fetchBatches}
            aria-label="Muat ulang"
            title="Muat ulang"
            className={`${CONTROL} inline-flex w-8 items-center justify-center`}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* DRAG AND DROP CONTEXT (RESPONSIVE 2-COLUMN LAYOUT) */}
      <DragDropContext onDragEnd={onDragEnd}>
        <div className="flex flex-col lg:flex-row items-stretch lg:items-start gap-3">
          
          {/* ========================================================================= */}
          {/* KOLOM 1 (KIRI): PERENCANAAN (PLANNING)                                    */}
          {/* ========================================================================= */}
          <div className={`${compactDensity ? 'w-full lg:w-64' : 'w-full lg:w-72'} lg:sticky lg:top-[72px] lg:max-h-[calc(100dvh-84px)] shrink-0 flex flex-col rounded-2xl border border-stroke dark:border-strokedark bg-white dark:bg-boxdark p-3 shadow-xs`}>
            {/* Header Perencanaan */}
            <div className="mb-2 flex items-baseline justify-between px-0.5">
              <span className="text-sm font-semibold text-black dark:text-white">Perencanaan</span>
              <span className="text-[11px] text-body dark:text-bodydark">{planningBatches.length} batch</span>
            </div>

            {/* Quick Search Planning */}
            <div className="mb-2.5 relative">
              <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-gray-400" />
              <input
                type="text"
                placeholder="Cari batch..."
                value={planningSearch}
                onChange={(e) => setPlanningSearch(e.target.value)}
                className="w-full pl-8 pr-2.5 py-1.5 rounded-lg border border-stroke dark:border-strokedark bg-white dark:bg-boxdark text-xs text-black dark:text-white focus:border-primary focus:outline-none"
              />
            </div>

            {/* Droppable Area: Kolom Planning (Vertical) */}
            <Droppable droppableId="PLANNING" direction="vertical">
              {(provided, snapshot) => (
                <div
                  ref={provided.innerRef}
                  {...provided.droppableProps}
                  className={`flex-1 space-y-2 p-1 rounded-lg transition-colors max-h-[820px] lg:max-h-none min-h-24 overflow-y-auto ${
                    snapshot.isDraggingOver ? 'bg-primary/5 border border-dashed border-primary/40' : ''
                  }`}
                >
                  {planningBatches.map((item, index) => (
                    <Draggable key={item.id} draggableId={item.id} index={index}>
                      {(provided, snapshot) => (
                        <div
                          ref={provided.innerRef}
                          {...provided.draggableProps}
                          {...provided.dragHandleProps}
                          {...openOnClick(item)}
                          className={`cursor-pointer rounded-lg border border-stroke bg-white ${compactDensity ? 'p-2' : 'p-2.5'} shadow-xs dark:border-strokedark dark:bg-boxdark transition-all select-none ${
                            snapshot.isDragging 
                              ? 'shadow-xl ring-2 ring-primary scale-102 z-9999' 
                              : 'hover:border-primary/40'
                          }`}
                        >
                          {/* Row 1: Lot & Ref */}
                          <div className="flex items-center justify-between gap-1.5 leading-snug mb-1">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="font-semibold text-xs text-black dark:text-white truncate max-w-[120px]" title={item.batch_no}>
                                {item.batch_no}
                              </span>
                              {Number(item.redye) > 0 && (
                                <span
                                  className="px-1 py-0.5 text-[9px] font-semibold rounded bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300 shrink-0"
                                  title={`Redye ke-${item.redye}`}
                                >
                                  R{item.redye}
                                </span>
                              )}
                            </div>
                            <span className="text-[11px] font-mono text-gray-400 shrink-0">
                              {item.reference_no}
                            </span>
                          </div>

                          {/* Row 2: Recipe Title */}
                          <p className="text-xs text-body dark:text-bodydark truncate line-clamp-1 leading-snug mb-1" title={item.recipe_name}>
                            {item.recipe_name}
                          </p>

                          {/* Row 3: Specs in 1 line */}
                          <div className="text-[11px] text-gray-400 truncate leading-snug mb-1 flex items-center gap-1">
                            {item.color_hex && (
                              <span
                                className="inline-block w-2.5 h-2.5 rounded-sm border border-gray-300 dark:border-gray-600 shrink-0"
                                style={{ backgroundColor: item.color_hex }}
                                title={`Warna ${item.color_hex}${item.color_rgb != null ? ` (COLORREF: ${item.color_rgb})` : ''}`}
                              />
                            )}
                            <span className="truncate">
                              <span className="text-gray-700 dark:text-gray-300 font-semibold">{item.article || '-'}</span> · <span>{item.color_name}</span> · <span className="font-mono">{item.fabric_weight_kg}kg</span>
                            </span>
                          </div>
                          {item.note1 && (
                            <p className="text-[10px] text-body dark:text-bodydark truncate mb-1.5" title={item.note1}>
                              Catatan: {item.note1}
                            </p>
                          )}

                          <ScheduleLine batch={item} />

                          {/* Row 4: Action & Assign */}
                          <div className="pt-1.5 border-t border-stroke/50 dark:border-strokedark/50 flex items-center justify-between gap-1.5">
                            <select
                              defaultValue=""
                              onChange={(e) => {
                                if (e.target.value) {
                                  handleQuickAssign(item.id, e.target.value);
                                }
                              }}
                              className="flex-1 py-1 px-1.5 text-[11px] font-bold rounded-md border border-stroke dark:border-strokedark bg-white dark:bg-boxdark text-gray-800 dark:text-gray-200 focus:border-primary focus:outline-none cursor-pointer"
                            >
                              <option value="" disabled>Ke Mesin...</option>
                              <option value="DA01">DA01</option>
                              <option value="M_95">M_95</option>
                              {machineList
                                .filter(m => m.machine_no !== 'DA01' && m.machine_no !== 'M_95')
                                .sort(compareByLane)
                                .map(m => (
                                  <option key={m.machine_no} value={m.machine_no}>{m.machine_no}</option>
                                ))}
                            </select>

                            <button
                              type="button"
                              onClick={() => handleDownloadZip(item.id)}
                              className="p-1.5 text-primary hover:bg-primary/10 rounded-md transition"
                              title="Unduh ZIP"
                            >
                              <Download className="h-3.5 w-3.5" />
                            </button>

                            <button
                              type="button"
                              onClick={() => handleDeleteBatch(item.id, item.batch_no)}
                              className="p-1.5 text-gray-400 hover:text-red-500 hover:bg-red-500/10 rounded-md transition"
                              title="Hapus Batch"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      )}
                    </Draggable>
                  ))}

                  {provided.placeholder}

                  {planningBatches.length === 0 && (
                    <div className="h-24 flex flex-col items-center justify-center text-center p-3 text-gray-400 text-xs border border-dashed border-stroke dark:border-strokedark rounded-lg">
                      <span>Kosong</span>
                    </div>
                  )}
                </div>
              )}
            </Droppable>
          </div>

          {/* ========================================================================= */}
          {/* KOLOM 2 (KANAN): ANTREAN MESIN                                            */}
          {/* Menempel ke mesin di kanan: Yang paling dekat = #1 (pertama), paling jauh = terakhir */}
          {/* ========================================================================= */}
          <div className="flex-1 min-w-0 space-y-1">
            
            {/* DAFTAR BARIS MESIN (SWIMLANES): JALUR ANTREAN DI KIRI, BLOK MESIN DI UJUNG KANAN */}
            <div className={compactDensity ? 'space-y-1.5' : 'space-y-2.5'}>
              {displayedMachines.map((m, rowIndex) => {
                const machNo = m.machine_no;
                const { lane, no: laneNo } = machineLane(machNo);
                const prevLane = rowIndex > 0 ? machineLane(displayedMachines[rowIndex - 1].machine_no).lane : null;
                const showLane = laneNo != null && lane !== prevLane;
                const laneMachines = showLane ? displayedMachines.filter((x) => machineLane(x.machine_no).lane === lane) : [];
                // items is sorted position ascending: items[0] is #1, items[last] is #N
                const items = batchesByMachine[machNo.toUpperCase()] || [];
                const isDA01 = machNo === 'DA01' || machNo === 'M_95';

                return (
                  <React.Fragment key={machNo}>
                  {showLane && (
                    <LaneHeader
                      name={`Lane ${lane}`}
                      machines={laneMachines.length}
                      batches={laneMachines.reduce((n, x) => n + (batchesByMachine[x.machine_no.toUpperCase()] || []).length, 0)}
                    />
                  )}
                  <div
                    className={`flex flex-row items-stretch rounded-2xl border border-stroke dark:border-strokedark bg-white dark:bg-boxdark shadow-xs overflow-hidden ${compactDensity ? 'min-h-[78px]' : 'min-h-[104px]'}`}
                  >
                    {/* ========================================================= */}
                    {/* BAGIAN KIRI/TENGAH: JALUR ANTREAN MENEMPEL KE MESIN DI KANAN */}
                    {/* Yang paling dekat mesin (kanan) = #1, yang paling jauh (kiri) = terakhir */}
                    {/* ========================================================= */}
                    <Droppable droppableId={`MACHINE_${machNo}`} direction="horizontal">
                      {(provided, snapshot) => {
                        // Reverse array for display: displayItems[last] is items[0] (#1, closest to machine)
                        const displayItems = [...items].reverse();

                        return (
                          <div
                            ref={provided.innerRef}
                            {...provided.droppableProps}
                            className={`flex-1 flex flex-row items-stretch gap-2 p-2 overflow-x-auto transition-colors ${
                              snapshot.isDraggingOver 
                                ? 'bg-primary/10 border-2 border-dashed border-primary/50' 
                                : ''
                            }`}
                          >
                            {items.length === 0 ? (
                              <div className={`w-full h-full ${compactDensity ? 'min-h-[60px]' : 'min-h-[84px]'} flex items-center justify-center p-2 text-gray-400 text-xs`}>
                                <span>Kosong · tarik batch ke sini</span>
                              </div>
                            ) : (
                              // ml-auto pushes all cards to the right against the machine block!
                              <div className="ml-auto pointer-events-none" />
                            )}

                            {displayItems.map((item, index) => {
                              const itemStatus = (item.status || 'QUEUED').toUpperCase();
                              const statusMeta = BATCH_STATUS[itemStatus] || BATCH_STATUS.QUEUED;
                              const isRunning = itemStatus === 'RUNNING';
                              const isLocked = itemStatus === 'QUEUED' || itemStatus === 'RUNNING';
                              // The rightmost item (index === displayItems.length - 1) is #1
                              const queuePos = displayItems.length - index;
                              const isFirstInQueue = queuePos === 1;

                              return (
                                <Draggable key={item.id} draggableId={item.id} index={index} isDragDisabled={isLocked}>
                                  {(provided, snapshot) => (
                                    <div
                                      ref={provided.innerRef}
                                      {...provided.draggableProps}
                                      {...provided.dragHandleProps}
                                      {...openOnClick(item, `${queuePos} dari ${displayItems.length}`)}
                                      className={`cursor-pointer ${compactDensity ? 'w-[155px] p-1.5' : 'w-[185px] p-2.5'} shrink-0 rounded-xl border shadow-xs dark:bg-boxdark flex flex-col justify-between select-none transition-all ${
                                        isRunning
                                          ? 'border-primary/50 bg-primary/10 dark:bg-primary/20'
                                          : 'border-stroke bg-white dark:border-strokedark'
                                      } ${
                                        snapshot.isDragging 
                                          ? 'shadow-xl ring-2 ring-primary scale-102 z-9999' 
                                          : 'hover:border-primary/50'
                                      }`}
                                    >
                                      <div>
                                        {/* Row 1: Index + Lot No + Status */}
                                        <div className="flex items-center justify-between gap-1 leading-snug mb-1">
                                          <div className="flex items-center gap-1 truncate">
                                            <span className={`text-[10px] font-black px-1.5 py-0.5 rounded shrink-0 ${
                                              isFirstInQueue
                                                ? 'bg-primary text-white'
                                                : 'bg-gray-100 dark:bg-meta-4 text-gray-600 dark:text-gray-300'
                                            }`}>
                                              {queuePos}
                                            </span>
                                            <span className="font-semibold text-xs text-black dark:text-white truncate" title={item.batch_no}>
                                              {item.batch_no}
                                            </span>
                                          </div>

                                          <span
                                            className={`inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full ${statusMeta.badge} shrink-0`}
                                            title="Status Antrian / Proses terkunci dan tidak dapat diedit"
                                          >
                                            <Lock className="h-2.5 w-2.5" />
                                            {statusMeta.label}
                                          </span>
                                        </div>

                                        {/* Row 2: Recipe Name / Program */}
                                        <p className="text-xs text-body dark:text-bodydark truncate leading-snug mb-0.5" title={item.recipe_name}>
                                          {item.recipe_name}
                                        </p>

                                        {/* Row 3: Specs */}
                                        <div className="text-[11px] text-gray-400 font-mono truncate leading-snug">
                                          {item.reference_no} · {item.fabric_weight_kg}kg
                                        </div>
                                        <ScheduleLine batch={item} />
                                      </div>

                                      {/* Action Row */}
                                      <div className="pt-1.5 border-t border-stroke/50 dark:border-strokedark/50 flex items-center justify-between gap-1 mt-1.5">
                                        {!isRunning ? (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setBatchToDispatch(item);
                                              setDispatchIp(m.ip_address || (isDA01 ? '192.168.1.95' : '172.16.110.100'));
                                              setDispatchModel('network_ot');
                                              setFtpDispatchModalOpen(true);
                                            }}
                                            className="px-2.5 py-0.5 rounded-md bg-primary/10 hover:bg-primary/20 text-primary text-[10px] transition"
                                            title={`Kirim FTP ke HMI ${machNo} (2x Konfirmasi)`}
                                          >
                                            FTP
                                          </button>
                                        ) : (
                                          <span />
                                        )}

                                        <div className="flex items-center gap-1">
                                          <button
                                            type="button"
                                            onClick={() => handleDownloadZip(item.id)}
                                            className="p-1 text-primary hover:bg-primary/10 rounded-md transition"
                                            title="Unduh ZIP"
                                          >
                                            <Download className="h-3.5 w-3.5" />
                                          </button>

                                          {!isLocked && (
                                            <button
                                              type="button"
                                              onClick={() => handleDeleteBatch(item.id, item.batch_no)}
                                              className="p-1 text-gray-400 hover:text-red-500 hover:bg-red-500/10 rounded-md transition"
                                              title="Hapus Batch"
                                            >
                                              <Trash2 className="h-3.5 w-3.5" />
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                    </div>
                                  )}
                                </Draggable>
                              );
                            })}

                            {provided.placeholder}
                          </div>
                        );
                      }}
                    </Droppable>

                    {/* ========================================================= */}
                    {/* BAGIAN UJUNG KANAN: IDENTITAS MESIN (MENEMPEL DI SISI KANAN!) */}
                    {/* ========================================================= */}
                    <div className={`${compactDensity ? 'w-32 sm:w-36 p-2' : 'w-36 sm:w-44 p-2.5'} shrink-0 bg-gray-50 dark:bg-white/5 flex flex-col justify-between items-center text-center border-l border-stroke dark:border-strokedark`}>
                      <div className="w-full">
                        {/* Nama Mesin & Badge */}
                        <div className="flex items-center justify-between gap-1 mb-1">
                          <span className="text-sm font-semibold text-black dark:text-white">
                            {machNo}
                          </span>
                          <span className="text-[11px] text-body dark:text-bodydark">{items.length} batch</span>
                        </div>

                        <div className="text-left text-[11px] truncate">
                          <MachineIpLink
                            ip={m.ip_address || '172.16.110.100'}
                            machineNo={machNo}
                            displayName={m.display_name}
                            controllerType={m.controller_type}
                            className="text-[11px]"
                          />
                        </div>
                      </div>

                      {/* Tombol aksi mesin di ujung kanan (Semua HMI — dengan 2x Konfirmasi) */}
                      <div className="w-full mt-2">
                        <button
                          type="button"
                          onClick={() => handleBulkSendToHmi(machNo)}
                          disabled={isBulkSending || items.length === 0}
                          className="w-full flex items-center justify-center gap-1 py-1 px-2 rounded-lg bg-primary/10 hover:bg-primary/20 disabled:opacity-40 disabled:hover:bg-primary/10 text-primary text-[11px] transition-colors leading-none"
                          title={`Kirim bulk antrean ke HMI ${machNo} (2x Konfirmasi)`}
                        >
                          <Send className={`h-3 w-3 ${isBulkSending ? 'animate-spin' : ''}`} />
                          <span>Kirim HMI</span>
                        </button>
                      </div>
                    </div>

                  </div>
                  </React.Fragment>
                );
              })}

              {displayedMachines.length === 0 && (
                <div className="p-6 text-center bg-white dark:bg-boxdark rounded-xl border border-stroke dark:border-strokedark text-gray-400 text-xs">
                  Tidak ada mesin cocok dengan filter saat ini.
                </div>
              )}
            </div>
          </div>
        </div>
      </DragDropContext>

      {detail && (
        <BatchDetailModal
          batch={detail.batch}
          order={detail.order}
          onClose={closeDetail}
          onSaved={(updated) => setBatches((list) => list.map((b) => (b.id === updated.id ? updated : b)))}
        />
      )}

      {/* MODAL: BUAT BATCH BARU */}
      {isModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Buat Planning Batch Baru"
          onClick={() => setIsModalOpen(false)}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 overflow-y-auto animate-in fade-in"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-boxdark rounded-xl shadow-2xl max-w-xl w-full max-h-[90vh] overflow-y-auto border border-stroke dark:border-strokedark text-xs"
          >
            <div className="flex items-center justify-between px-3 py-2 border-b border-stroke dark:border-strokedark bg-gray-50 dark:bg-meta-4/20">
              <div className="flex items-center gap-1">
                <Cpu className="h-3.5 w-3.5 text-primary" />
                <h3 className="font-bold text-xs text-black dark:text-white">
                  Buat Planning Batch Baru
                </h3>
              </div>
              <button
                onClick={() => setIsModalOpen(false)}
                className="text-gray-400 hover:text-black dark:hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <form onSubmit={handleCreateBatch} className="p-3 space-y-2 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] font-bold text-gray-700 dark:text-gray-300 mb-0.5">
                    Nomor Batch Produksi *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="LOT-95-01 / PJT030"
                    value={form.batch_no}
                    onChange={(e) => setForm({ ...form, batch_no: e.target.value })}
                    className="w-full rounded border border-stroke px-2 py-1 text-xs font-bold text-primary dark:border-strokedark dark:bg-boxdark-2 focus:border-primary focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-gray-700 dark:text-gray-300 mb-0.5">
                    Mesin Target *
                  </label>
                  <MachineAutocomplete
                    machines={machineList}
                    value={form.machine_no}
                    onChange={(nextMach) => setForm({ ...form, machine_no: nextMach })}
                    size="sm"
                    placeholder="Ketik mesin / jalur / IP..."
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] font-semibold text-gray-700 dark:text-gray-300 mb-0.5">
                    Program Mesin *
                  </label>
                  <select
                    value={form.program_no}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      const match = availablePrograms.find(p => p.no === val);
                      setForm({
                        ...form,
                        program_no: val,
                        ...(match && match.rawName ? { recipe_name: match.rawName } : {})
                      });
                    }}
                    className="w-full rounded border border-stroke px-2 py-1 text-xs font-mono dark:border-strokedark dark:bg-boxdark-2 focus:border-primary focus:outline-none"
                  >
                    {availablePrograms.map(p => (
                      <option key={p.no} value={p.no}>{p.name}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-semibold text-gray-700 dark:text-gray-300 mb-0.5">
                    Nama Formula / Resep
                  </label>
                  <input
                    type="text"
                    value={form.recipe_name}
                    onChange={(e) => setForm({ ...form, recipe_name: e.target.value })}
                    className="w-full rounded border border-stroke px-2 py-1 text-xs dark:border-strokedark dark:bg-boxdark-2 focus:border-primary focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] font-semibold text-gray-700 dark:text-gray-300 mb-0.5">
                    Pelanggan
                  </label>
                  <input
                    type="text"
                    value={form.customer}
                    onChange={(e) => setForm({ ...form, customer: e.target.value })}
                    className="w-full rounded border border-stroke px-2 py-1 text-xs dark:border-strokedark dark:bg-boxdark-2 focus:border-primary focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-semibold text-gray-700 dark:text-gray-300 mb-0.5">
                    Artikel Kain
                  </label>
                  <input
                    type="text"
                    value={form.article}
                    onChange={(e) => setForm({ ...form, article: e.target.value })}
                    className="w-full rounded border border-stroke px-2 py-1 text-xs dark:border-strokedark dark:bg-boxdark-2 focus:border-primary focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[10px] font-semibold text-gray-700 dark:text-gray-300 mb-0.5">
                    Kode Warna
                  </label>
                  <input
                    type="text"
                    value={form.color_code}
                    onChange={(e) => setForm({ ...form, color_code: e.target.value })}
                    className="w-full rounded border border-stroke px-2 py-1 text-xs font-mono dark:border-strokedark dark:bg-boxdark-2 focus:border-primary focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-semibold text-gray-700 dark:text-gray-300 mb-0.5">
                    Nama Warna
                  </label>
                  <input
                    type="text"
                    value={form.color_name}
                    onChange={(e) => setForm({ ...form, color_name: e.target.value })}
                    className="w-full rounded border border-stroke px-2 py-1 text-xs dark:border-strokedark dark:bg-boxdark-2 focus:border-primary focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-semibold text-gray-700 dark:text-gray-300 mb-0.5">
                    Warna Display
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="color"
                      value={form.color_hex || '#800080'}
                      onChange={(e) => setForm({ ...form, color_hex: e.target.value.toUpperCase() })}
                      className="h-7 w-9 rounded border border-stroke dark:border-strokedark bg-white dark:bg-boxdark cursor-pointer p-0.5"
                    />
                    <span className="text-[9px] font-mono text-gray-500">{form.color_hex}</span>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 p-1.5 rounded bg-gray-50 dark:bg-meta-4/30 border border-stroke dark:border-strokedark text-[9px]">
                <div>
                  <label className="block text-gray-500 mb-0.5">Berat (Kg)</label>
                  <input
                    type="number"
                    step="0.1"
                    min="1"
                    value={form.fabric_weight_kg}
                    onChange={(e) => setForm({ ...form, fabric_weight_kg: Number(e.target.value) })}
                    className="w-full rounded border border-stroke px-1 py-0.5 text-xs font-bold dark:border-strokedark dark:bg-boxdark"
                  />
                </div>

                <div>
                  <label className="block text-gray-500 mb-0.5">Rasio (1:X)</label>
                  <input
                    type="number"
                    step="0.5"
                    min="1"
                    value={form.liquor_ratio}
                    onChange={(e) => setForm({ ...form, liquor_ratio: Number(e.target.value) })}
                    className="w-full rounded border border-stroke px-1 py-0.5 text-xs font-bold dark:border-strokedark dark:bg-boxdark"
                  />
                </div>

                <div>
                  <label className="block text-gray-500 mb-0.5">Vlot Air / LiquorQty (L)</label>
                  <input
                    type="number"
                    step="0.1"
                    placeholder={`Auto: ${totalWater}`}
                    value={form.total_water_l}
                    onChange={(e) => setForm({ ...form, total_water_l: e.target.value })}
                    className="w-full rounded border border-stroke px-1 py-0.5 text-xs font-mono font-bold text-blue-600 dark:text-blue-400 bg-white dark:bg-boxdark"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 p-1.5 rounded bg-indigo-50/40 dark:bg-indigo-950/15 border border-indigo-200/70 dark:border-indigo-800/40 text-[9px]">
                <div>
                  <label className="block text-gray-500 mb-0.5">Jenis Kain</label>
                  <select
                    value={form.fabric_type}
                    onChange={(e) => setForm({ ...form, fabric_type: e.target.value })}
                    className="w-full rounded border border-stroke px-1 py-0.5 text-[11px] font-bold dark:border-strokedark dark:bg-boxdark"
                  >
                    {FABRIC_TYPE_OPTIONS.map((ft) => (
                      <option key={ft} value={ft}>{ft}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-gray-500 mb-0.5">Shade Warna</label>
                  <select
                    value={form.color_shade}
                    onChange={(e) => setForm({ ...form, color_shade: e.target.value })}
                    className="w-full rounded border border-stroke px-1 py-0.5 text-[11px] font-bold dark:border-strokedark dark:bg-boxdark"
                  >
                    {COLOR_SHADE_OPTIONS.map((sh) => (
                      <option key={sh} value={sh}>{sh}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-gray-500 mb-0.5">Zat Warna</label>
                  <select
                    value={form.dye_type}
                    onChange={(e) => setForm({ ...form, dye_type: e.target.value })}
                    className="w-full rounded border border-stroke px-1 py-0.5 text-[11px] dark:border-strokedark dark:bg-boxdark"
                  >
                    {DYE_TYPE_OPTIONS.map((dt) => (
                      <option key={dt} value={dt}>{dt}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-gray-500 mb-0.5">Gramasi (GSM)</label>
                  <input
                    type="number"
                    value={form.fabric_gsm}
                    onChange={(e) => setForm({ ...form, fabric_gsm: Number(e.target.value) })}
                    className="w-full rounded border border-stroke px-1 py-0.5 text-[11px] font-mono dark:border-strokedark dark:bg-boxdark"
                  />
                </div>
                <div>
                  <label className="block text-gray-500 mb-0.5">Panjang (m)</label>
                  <input
                    type="number"
                    value={form.fabric_length}
                    onChange={(e) => setForm({ ...form, fabric_length: Number(e.target.value) })}
                    className="w-full rounded border border-stroke px-1 py-0.5 text-[11px] font-mono dark:border-strokedark dark:bg-boxdark"
                  />
                </div>
                <div>
                  <label className="block text-gray-500 mb-0.5">Redye (ke-)</label>
                  <input
                    type="number"
                    min="0"
                    value={form.redye}
                    onChange={(e) => setForm({ ...form, redye: Math.max(0, Number(e.target.value) || 0) })}
                    className="w-full rounded border border-stroke px-1 py-0.5 text-[11px] font-mono dark:border-strokedark dark:bg-boxdark"
                  />
                </div>
              </div>

              <div className="space-y-1.5 p-1.5 rounded bg-gray-50 dark:bg-white/5 border border-stroke dark:border-strokedark text-[9px]">
                <div className="grid grid-cols-3 gap-1.5">
                  <div className="col-span-2">
                    <label className="block text-gray-500 mb-0.5">Note1 (List No Data)</label>
                    <input
                      type="text"
                      placeholder="LOT-001A,LOT-001B"
                      value={form.note1}
                      onChange={(e) => setForm({ ...form, note1: e.target.value })}
                      className="w-full rounded border border-stroke px-1.5 py-0.5 text-[11px] dark:border-strokedark dark:bg-boxdark"
                    />
                  </div>
                  <div>
                    <label className="block text-gray-500 mb-0.5">ImportState</label>
                    <select
                      value={form.import_state}
                      onChange={(e) => {
                        const imp = Number(e.target.value) || 0;
                        setForm({ ...form, import_state: imp, status: imp === 4 ? 'QUEUED' : 'PLANNING' });
                      }}
                      className="w-full rounded border border-stroke px-1 py-0.5 text-[11px] dark:border-strokedark dark:bg-boxdark"
                    >
                      <option value={0}>0 (Planning)</option>
                      <option value={4}>4 (Release)</option>
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <div>
                    <label className="block text-gray-500 mb-0.5">TypeOfProc</label>
                    <input
                      type="number"
                      value={form.type_of_procedure_no}
                      onChange={(e) => setForm({ ...form, type_of_procedure_no: Number(e.target.value) || 1 })}
                      className="w-full rounded border border-stroke px-1 py-0.5 text-[11px] font-mono dark:border-strokedark dark:bg-boxdark"
                    />
                  </div>
                  <div>
                    <label className="block text-gray-500 mb-0.5">ProcessType1</label>
                    <input
                      type="number"
                      value={form.process_type_1}
                      onChange={(e) => setForm({ ...form, process_type_1: Number(e.target.value) || 1 })}
                      className="w-full rounded border border-stroke px-1 py-0.5 text-[11px] font-mono dark:border-strokedark dark:bg-boxdark"
                    />
                  </div>
                  <div>
                    <label className="block text-gray-500 mb-0.5">ProcessType2</label>
                    <input
                      type="number"
                      value={form.process_type_2}
                      onChange={(e) => setForm({ ...form, process_type_2: Number(e.target.value) || 1 })}
                      className="w-full rounded border border-stroke px-1 py-0.5 text-[11px] font-mono dark:border-strokedark dark:bg-boxdark"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <div>
                    <label className="block text-gray-500 mb-0.5">P11 (Cycle)</label>
                    <input
                      type="number"
                      step="0.01"
                      value={form.parameters['11']}
                      onChange={(e) => setForm({ ...form, parameters: { ...form.parameters, '11': e.target.value } })}
                      className="w-full rounded border border-stroke px-1 py-0.5 text-[11px] font-mono dark:border-strokedark dark:bg-boxdark"
                    />
                  </div>
                  <div>
                    <label className="block text-gray-500 mb-0.5">P15 (Soda)</label>
                    <input
                      type="number"
                      step="0.01"
                      value={form.parameters['15']}
                      onChange={(e) => setForm({ ...form, parameters: { ...form.parameters, '15': e.target.value } })}
                      className="w-full rounded border border-stroke px-1 py-0.5 text-[11px] font-mono dark:border-strokedark dark:bg-boxdark"
                    />
                  </div>
                  <div>
                    <label className="block text-gray-500 mb-0.5">P16 (Salt)</label>
                    <input
                      type="number"
                      step="0.01"
                      value={form.parameters['16']}
                      onChange={(e) => setForm({ ...form, parameters: { ...form.parameters, '16': e.target.value } })}
                      className="w-full rounded border border-stroke px-1 py-0.5 text-[11px] font-mono dark:border-strokedark dark:bg-boxdark"
                    />
                  </div>
                  <div>
                    <label className="block text-gray-500 mb-0.5">P17 (Dye)</label>
                    <input
                      type="number"
                      step="0.01"
                      value={form.parameters['17']}
                      onChange={(e) => setForm({ ...form, parameters: { ...form.parameters, '17': e.target.value } })}
                      className="w-full rounded border border-stroke px-1 py-0.5 text-[11px] font-mono dark:border-strokedark dark:bg-boxdark"
                    />
                  </div>
                  <div>
                    <label className="block text-gray-500 mb-0.5">P18 (Water)</label>
                    <input
                      type="number"
                      step="0.01"
                      value={form.parameters['18']}
                      onChange={(e) => setForm({ ...form, parameters: { ...form.parameters, '18': e.target.value } })}
                      className="w-full rounded border border-stroke px-1 py-0.5 text-[11px] font-mono dark:border-strokedark dark:bg-boxdark"
                    />
                  </div>
                  <div>
                    <label className="block text-gray-500 mb-0.5">P20 (Width)</label>
                    <input
                      type="number"
                      step="0.01"
                      value={form.parameters['20']}
                      onChange={(e) => setForm({ ...form, parameters: { ...form.parameters, '20': e.target.value } })}
                      className="w-full rounded border border-stroke px-1 py-0.5 text-[11px] font-mono dark:border-strokedark dark:bg-boxdark"
                    />
                  </div>
                </div>
              </div>

              <BatchFormulaPreview form={form} />

              <div className="flex items-center justify-end gap-1.5 pt-1.5 border-t border-stroke dark:border-strokedark">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-2.5 py-1 rounded border border-stroke dark:border-strokedark text-xs font-semibold hover:bg-gray-100"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="px-3 py-1 rounded bg-primary hover:bg-opacity-90 text-white text-xs font-bold shadow-xs"
                >
                  Simpan Batch
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: FTP DISPATCH BATCH DIRECT TO CONTROLLER */}
      {ftpDispatchModalOpen && batchToDispatch && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Kirim Batch ke Mesin"
          onClick={() => setFtpDispatchModalOpen(false)}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm animate-in fade-in"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-boxdark border border-stroke dark:border-strokedark rounded-xl w-full max-w-sm p-4 shadow-2xl space-y-2.5 text-xs"
          >
            <div className="flex items-center justify-between border-b border-stroke dark:border-strokedark pb-1.5">
              <h3 className="text-xs font-bold text-black dark:text-white flex items-center gap-1">
                <Send className="h-3 w-3 text-primary" />
                Kirim Batch ke Mesin {batchToDispatch.machine_no}
              </h3>
              <button
                onClick={() => setFtpDispatchModalOpen(false)}
                className="text-gray-400 hover:text-black dark:hover:text-white"
              >
                ✕
              </button>
            </div>

            <div className="space-y-1.5 text-[10px]">
              <div className="bg-gray-50 dark:bg-meta-4 p-1.5 rounded border border-stroke dark:border-strokedark space-y-0.5 font-mono">
                <div className="flex justify-between">
                  <span className="text-gray-500 dark:text-gray-400">Batch:</span>
                  <strong className="text-black dark:text-white">#{batchToDispatch.batch_no} ({batchToDispatch.reference_no})</strong>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500 dark:text-gray-400">Resep:</span>
                  <span className="text-primary truncate max-w-[160px] font-semibold">{batchToDispatch.recipe_name}</span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-1.5 bg-gray-50 dark:bg-meta-4 p-1.5 rounded border border-stroke dark:border-strokedark">
                <div>
                  <label className="block text-gray-600 dark:text-gray-300 font-medium mb-0.5 text-[9px]">IP Kontroler:</label>
                  <input
                    type="text"
                    value={dispatchIp}
                    onChange={(e) => setDispatchIp(e.target.value)}
                    className="w-full bg-white dark:bg-slate-900 border border-stroke dark:border-strokedark text-black dark:text-white font-mono font-bold rounded px-1.5 py-0.5 outline-none text-[9px]"
                  />
                </div>

                <div>
                  <label className="block text-gray-600 dark:text-gray-300 font-medium mb-0.5 text-[9px]">Folder Target:</label>
                  <select
                    value={dispatchModel}
                    onChange={(e) => setDispatchModel(e.target.value)}
                    className="w-full bg-white dark:bg-slate-900 border border-stroke dark:border-strokedark text-black dark:text-white font-bold rounded px-1 py-0.5 outline-none text-[9px]"
                  >
                    <option value="network_ot">/Network/F/OT/BATCH/</option>
                    <option value="797">/Flashdisk/SC797CE/BATCH</option>
                    <option value="777">/Storage/sc777ce/BATCH</option>
                  </select>
                </div>
              </div>

              <div className="flex justify-end gap-1 pt-1 border-t border-stroke dark:border-strokedark">
                <button
                  type="button"
                  onClick={() => setFtpDispatchModalOpen(false)}
                  className="bg-gray-100 hover:bg-gray-200 text-gray-700 dark:bg-meta-4 dark:hover:bg-meta-4/80 dark:text-white px-2 py-0.5 rounded text-[10px] border border-stroke dark:border-strokedark"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={handleExecuteDispatch}
                  disabled={isDispatching}
                  className="bg-primary hover:bg-primary/90 disabled:opacity-50 text-white font-semibold px-2.5 py-0.5 rounded flex items-center gap-1 shadow-xs text-[10px]"
                >
                  <Send className={`h-2.5 w-2.5 ${isDispatching ? 'animate-spin' : ''}`} />
                  <span>{isDispatching ? '...' : 'Kirim'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default KanbanView;
