import React from 'react';
import { AlertCircle, CheckCircle2, LineChart, Trash2 } from 'lucide-react';
import { OTHER_LANE } from '../../utils/machineLane';
import MachineIpLink from './MachineIpLink';

export const STATUS_LABEL = {
  RUNNING: 'Jalan',
  ONLINE: 'Online',
  PAUSED: 'Jeda',
  OFFLINE: 'Offline',
  FTP_UNREACHABLE: 'FTP gagal',
};

const STATUS_STYLE = {
  RUNNING: ['bg-emerald-500', 'text-emerald-600 dark:text-emerald-400'],
  PAUSED: ['bg-amber-500', 'text-amber-600 dark:text-amber-400'],
  FTP_UNREACHABLE: ['bg-rose-500', 'text-rose-600 dark:text-rose-400'],
};

const Status = ({ status }) => {
  const [dot, text] = STATUS_STYLE[status] || ['bg-gray-300 dark:bg-gray-600', 'text-body dark:text-bodydark'];
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap text-xs ${text}`}>
      <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
      {STATUS_LABEL[status] || status || '-'}
    </span>
  );
};

const HmiConfig = ({ ready }) =>
  ready ? (
    <span className="inline-flex items-center gap-1 whitespace-nowrap text-body dark:text-bodydark" title="Konfigurasi asli dari HMI sudah tersimpan">
      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" /> Asli HMI
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 whitespace-nowrap text-amber-600 dark:text-amber-400" title="Memakai konfigurasi baseline standar">
      <AlertCircle className="h-3.5 w-3.5" /> Standar
    </span>
  );

const ScanSwitch = ({ machine, onToggle }) => {
  const on = machine.scan_ftp !== false;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={`Scan FTP otomatis mesin ${machine.machine_no}`}
      title={on ? 'Scan FTP aktif. Klik untuk mematikan.' : 'Scan FTP mati. Klik untuk mengaktifkan.'}
      onClick={(e) => {
        e.stopPropagation();
        onToggle(machine);
      }}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${on ? 'bg-emerald-500' : 'bg-gray-300 dark:bg-gray-600'}`}
    >
      <span className={`h-4 w-4 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-[18px]' : 'translate-x-0.5'}`} />
    </button>
  );
};

const Actions = ({ machine, onChart, onDelete }) => (
  <div className="flex items-center justify-end gap-0.5">
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onChart(machine);
      }}
      className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-primary hover:bg-primary/10 dark:text-secondary transition-colors"
    >
      <LineChart className="h-3.5 w-3.5" /> Grafik
    </button>
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onDelete(machine.machine_no);
      }}
      title="Hapus mesin"
      aria-label={`Hapus mesin ${machine.machine_no}`}
      className="rounded-lg p-1.5 text-gray-400 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-400 transition-colors"
    >
      <Trash2 className="h-4 w-4" />
    </button>
  </div>
);

const laneTitle = (lane) => (lane === OTHER_LANE ? 'Lainnya' : `Lane ${lane}`);

// Tombol nama mesin membuat baris/kartu bisa dibuka lewat keyboard; kliknya diteruskan ke induknya.
const MachineName = ({ machine, className = '' }) => (
  <button type="button" title="Ubah konfigurasi mesin" className={`text-left font-medium text-black dark:text-white ${className}`}>
    {machine.machine_no}
  </button>
);

export function MachineTable({ lanes, onEdit, onChart, onDelete, onToggleScan }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-stroke bg-white dark:border-strokedark dark:bg-boxdark">
      <table className="w-full min-w-[920px] border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-stroke text-body dark:border-strokedark dark:text-bodydark2">
            <th className="w-24 py-3 pl-5 pr-3">Mesin</th>
            <th className="px-3 py-3">Status</th>
            <th className="px-3 py-3">IP kontroler</th>
            <th className="px-3 py-3">Grup</th>
            <th className="px-3 py-3">Tipe kontroler</th>
            <th className="px-3 py-3">Kapasitas</th>
            <th className="px-3 py-3">Konfigurasi</th>
            <th className="px-3 py-3">Scan FTP</th>
            <th className="py-3 pl-3 pr-4 text-right">Aksi</th>
          </tr>
        </thead>
        {lanes.map(({ lane, items }) => (
          <tbody key={lane} className="divide-y divide-stroke border-b border-stroke last:border-b-0 dark:divide-strokedark dark:border-strokedark">
            <tr className="bg-gray-50 dark:bg-meta-4/40">
              <th scope="rowgroup" colSpan={9} className="px-5 py-2 text-black dark:text-white">
                {laneTitle(lane)} <span className="ml-1.5 text-body dark:text-bodydark">{items.length} mesin</span>
              </th>
            </tr>
            {items.map((m) => (
              <tr key={m.machine_no} onClick={() => onEdit(m)} className="cursor-pointer hover:bg-primary/5 dark:hover:bg-meta-4/40 transition-colors">
                <td className="py-2.5 pl-5 pr-3" title={m.display_name}>
                  <MachineName machine={m} className="text-[13px]" />
                </td>
                <td className="px-3 py-2.5"><Status status={m.status} /></td>
                <td className="px-3 py-2.5">
                  <MachineIpLink
                    ip={m.ip_address}
                    machineNo={m.machine_no}
                    displayName={m.display_name}
                    controllerType={m.controller_type}
                    className="text-xs"
                  />
                </td>
                <td className="whitespace-nowrap px-3 py-2.5 text-body dark:text-bodydark">{m.group_name || '-'}</td>
                <td className="whitespace-nowrap px-3 py-2.5 text-body dark:text-bodydark" title={m.share_folder_path}>{m.controller_type || '-'}</td>
                <td className="whitespace-nowrap px-3 py-2.5 text-body dark:text-bodydark">{m.capacity_kg} kg · 1:{m.default_liquor_ratio}</td>
                <td className="px-3 py-2.5"><HmiConfig ready={m.has_custom_hmi_config} /></td>
                <td className="px-3 py-2.5"><ScanSwitch machine={m} onToggle={onToggleScan} /></td>
                <td className="py-1.5 pl-3 pr-3"><Actions machine={m} onChart={onChart} onDelete={onDelete} /></td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}

export function MachineCards({ lanes, onEdit, onChart, onDelete, onToggleScan }) {
  return (
    <div className="space-y-6">
      {lanes.map(({ lane, items }) => (
        <section key={lane} aria-label={laneTitle(lane)}>
          <h3 className="mb-2.5 text-sm font-medium text-black dark:text-white">
            {laneTitle(lane)} <span className="ml-1 text-xs font-normal text-body dark:text-bodydark">{items.length} mesin</span>
          </h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
            {items.map((m) => (
              <div
                key={m.machine_no}
                onClick={() => onEdit(m)}
                className="cursor-pointer rounded-xl border border-stroke bg-white p-4 text-xs transition duration-150 hover:border-primary/40 hover:shadow-md dark:border-strokedark dark:bg-boxdark"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <MachineName machine={m} className="text-lg tracking-tight" />
                  <Status status={m.status} />
                </div>
                <p className="mt-0.5 truncate text-body dark:text-bodydark" title={m.controller_type}>{m.controller_type || '-'}</p>
                <dl className="mt-3 space-y-1.5 text-body dark:text-bodydark">
                  {[
                    ['IP', <MachineIpLink key="ip" ip={m.ip_address} machineNo={m.machine_no} displayName={m.display_name} controllerType={m.controller_type} className="text-xs" />],
                    ['Grup', m.group_name || '-'],
                    ['Kapasitas', `${m.capacity_kg} kg · 1:${m.default_liquor_ratio}`],
                    ['Konfigurasi', <HmiConfig key="cfg" ready={m.has_custom_hmi_config} />],
                  ].map(([label, value]) => (
                    <div key={label} className="flex justify-between gap-3">
                      <dt>{label}</dt>
                      <dd className="truncate text-right">{value}</dd>
                    </div>
                  ))}
                </dl>
                <div className="mt-3 flex items-center justify-between border-t border-stroke pt-2.5 dark:border-strokedark">
                  <span className="inline-flex items-center gap-2 text-body dark:text-bodydark">
                    <ScanSwitch machine={m} onToggle={onToggleScan} /> Scan FTP
                  </span>
                  <Actions machine={m} onChart={onChart} onDelete={onDelete} />
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
