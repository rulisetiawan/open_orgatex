import React, { useEffect, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import Logo from '../components/UI/Logo';
import { NavLink, useLocation } from 'react-router-dom';
import api from '../services/api';
import useVisibilityInterval from '../hooks/useVisibilityInterval';
import { useToast } from '../context/ToastContext';
import { planToBatch } from '../utils/processPlans';
import { SCHEDULE_CHANGED, formatTime, plannedStart, reminderOf } from '../utils/schedule';
import {
  Tv,
  Bell,
  Calendar,
  Kanban,
  FileCode,
  Settings,
  Layers,
  Server,
  ListFilter,
  Clock,
  Tags,
  ShieldAlert,
  Calculator,
  Sliders,
  LayoutGrid,
  X
} from 'lucide-react';

const Sidebar = ({ sidebarOpen, setSidebarOpen, desktopCollapsed = false }) => {
  const location = useLocation();
  const { pathname } = location;
  const [ftpUnreadableCount, setFtpUnreadableCount] = useState(0);

  const fetchFtpUnreadableCount = useCallback(async () => {
    try {
      const res = await api.get('/ftp/worker-status', {
        params: { include_inactive: false },
      });
      const summary = res.data?.summary;
      if (summary) {
        const count = Number(summary.ftp_unreadable_count ?? summary.ftp_failed_count ?? 0);
        setFtpUnreadableCount(Number.isFinite(count) ? count : 0);
      }
    } catch {
      // Abaikan error sementara agar sidebar tetap responsif
    }
  }, []);

  useEffect(() => {
    fetchFtpUnreadableCount();
  }, [fetchFtpUnreadableCount]);

  useVisibilityInterval(fetchFtpUnreadableCount, 30000);

  // Pengingat jadwal: lencana di menu Kalender, dan notifikasi 15 menit sebelum mulai
  const { toast } = useToast();
  const [scheduleCounts, setScheduleCounts] = useState({ late: 0, today: 0 });
  const fetchReminders = useCallback(async () => {
    try {
      const [dyeing, plans] = await Promise.all([
        api.get('/planning/reminders'),
        api.get('/process-planning/reminders').catch(() => ({ data: [] })),
      ]);
      if (!Array.isArray(dyeing.data)) return;
      const reminders = [...dyeing.data, ...plans.data.map(planToBatch)];
      const now = new Date();
      const kinds = reminders.map((b) => reminderOf(b, now));
      setScheduleCounts({
        late: kinds.filter((k) => k === 'LATE').length,
        today: kinds.filter((k) => k === 'TODAY').length,
      });
      reminders.forEach((b) => {
        const start = plannedStart(b);
        const minutes = (start - now) / 60000;
        if (minutes < 0 || minutes > 15) return;
        const key = `schedule_reminded:${b.id}:${b.planned_start_time}`;
        if (sessionStorage.getItem(key)) return;
        sessionStorage.setItem(key, '1');
        toast.info(`${b.batch_no} di ${b.plan_id ? b.machine_name || b.process_label : `mesin ${b.machine_no || '-'}`} dijadwalkan mulai ${formatTime(start)}`, {
          title: 'Pengingat jadwal',
          duration: 15000,
        });
      });
    } catch {
      // Abaikan error sementara agar sidebar tetap responsif
    }
  }, [toast]);

  useEffect(() => {
    fetchReminders();
    window.addEventListener(SCHEDULE_CHANGED, fetchReminders);
    return () => window.removeEventListener(SCHEDULE_CHANGED, fetchReminders);
  }, [fetchReminders]);

  useVisibilityInterval(fetchReminders, 60000);

  // Nama menu saat sidebar hanya menampilkan ikon
  const [tip, setTip] = useState(null);
  useEffect(() => {
    setTip(null);
  }, [pathname, desktopCollapsed]);
  const tipProps = (text, detail) => {
    if (!desktopCollapsed) return {};
    const show = (e) => {
      if (!window.matchMedia('(min-width: 1024px)').matches) return;
      const box = e.currentTarget.getBoundingClientRect();
      setTip({ text, detail, left: box.right + 12, top: box.top + box.height / 2 });
    };
    const hide = () => setTip(null);
    return { onMouseEnter: show, onFocus: show, onMouseLeave: hide, onBlur: hide };
  };

  // Auto-close mobile drawer on route change
  useEffect(() => {
    setSidebarOpen(false);
  }, [pathname, setSidebarOpen]);

  // Close mobile drawer on Escape
  useEffect(() => {
    if (!sidebarOpen) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setSidebarOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sidebarOpen, setSidebarOpen]);

  const menuGroups = [
    {
      groupTitle: 'Monitoring',
      items: [
        { name: 'Process Picture', path: '/', icon: Tv },
        { name: 'Riwayat Batch', path: '/batch-history', icon: Clock },
        { name: 'Alarm Monitor', path: '/alarms', icon: Bell },
        // Sementara disembunyikan agar tidak membuka koneksi FTP langsung ke kontroler
        // { name: 'FTP Explorer', path: '/ftp', icon: Server },
        {
          name: 'Status Baca FTP',
          path: '/ftp-monitor',
          icon: ShieldAlert,
          badgeCount: ftpUnreadableCount,
          badgeTitle: `${ftpUnreadableCount} mesin FTP tidak bisa diakses`,
        },
      ]
    },
    {
      groupTitle: 'Planning',
      items: [
        { name: 'Batch', path: '/planning/list', icon: ListFilter },
        { name: 'Planning Board', path: '/planning/kanban', icon: Kanban },
        {
          name: 'Kalender Produksi',
          path: '/planning/calendar',
          icon: Calendar,
          badgeCount: scheduleCounts.late + scheduleCounts.today,
          badgeTitle: `${scheduleCounts.late} batch terlambat, ${scheduleCounts.today} dijadwalkan hari ini`,
          badgeTone: scheduleCounts.late > 0 ? 'bg-red-500 text-white' : 'bg-primary text-white',
        },
      ]
    },
    {
      groupTitle: 'Program',
      items: [
        { name: 'Program', path: '/programs', icon: LayoutGrid },
        { name: 'Formula', path: '/formulas', icon: Calculator },
        { name: 'Menu Fungsi', path: '/functions', icon: FileCode },
      ]
    },
    {
      groupTitle: 'Pengaturan',
      items: [
        { name: 'Konfigurasi Mesin', path: '/machines', icon: Settings },
        { name: 'Grup Mesin', path: '/machine-groups', icon: Layers },
        { name: 'Tag Mapping & IW', path: '/tag-mapping', icon: Tags },
      ]
    }
  ];

  return (
    <>
      {/* Mobile Backdrop */}
      {sidebarOpen && (
        <div
          aria-hidden="true"
          onClick={() => setSidebarOpen(false)}
          className="fixed inset-0 z-40 bg-black/50 backdrop-blur-xs lg:hidden animate-in fade-in"
        />
      )}

      <aside
        aria-label="Navigasi Utama"
        className={`fixed lg:static top-0 left-0 z-50 lg:z-30 glass m-2.5 flex h-[calc(100dvh-20px)] shrink-0 flex-col overflow-hidden rounded-2xl transition-all duration-300 ease-in-out ${sidebarOpen ? 'translate-x-0 w-72' : '-translate-x-[110%] lg:translate-x-0'
          } lg:mr-0 ${desktopCollapsed ? 'lg:w-16' : 'lg:w-60'
          }`}
      >
        {/* SIDEBAR HEADER */}
        <div className="flex items-center justify-between gap-3 px-4 pt-4 pb-2">
          <NavLink to="/" aria-label="DA Production, ke halaman utama" className={`block ${desktopCollapsed ? 'lg:-mx-1.5' : 'pl-1.5'}`}>
            <Logo className={`h-14 w-auto ${desktopCollapsed ? 'lg:hidden' : ''}`} />
            {desktopCollapsed && <Logo compact className="hidden w-11 lg:block" />}
          </NavLink>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setSidebarOpen(false)}
              aria-label="Tutup navigasi"
              className="lg:hidden p-1.5 rounded-lg text-body dark:text-bodydark hover:bg-black/5 dark:hover:bg-white/10 transition"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* NAVIGATION GROUPS */}
        <div onScroll={() => setTip(null)} className="no-scrollbar flex flex-col overflow-y-auto py-2 flex-1">
          <nav className="px-2.5 space-y-4">
            {menuGroups.map((group, groupIndex) => (
              <div key={group.groupTitle}>
                <h3 className={`mb-1 px-2.5 text-[11px] font-medium text-body dark:text-bodydark2 ${desktopCollapsed ? 'lg:hidden' : ''}`}>
                  {group.groupTitle}
                </h3>
                {desktopCollapsed && groupIndex > 0 && (
                  <div aria-hidden="true" className="mx-2 mb-3 hidden h-px bg-black/10 dark:bg-white/10 lg:block" />
                )}
                <ul className="space-y-0.5">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const isActive =
                      pathname === item.path || (item.path !== '/' && pathname.startsWith(`${item.path}/`));
                    return (
                      <li key={item.path}>
                        <NavLink
                          to={item.path}
                          aria-current={isActive ? 'page' : undefined}
                          aria-label={item.badgeCount > 0 ? `${item.name}, ${item.badgeTitle}` : item.name}
                          {...tipProps(item.name, item.badgeCount > 0 ? item.badgeTitle : null)}
                          className={`group relative flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] ${desktopCollapsed ? 'lg:h-9 lg:justify-center lg:px-0' : ''} text-[13px] transition-colors duration-150 ${isActive
                            ? 'bg-primary/10 text-primary font-medium dark:bg-primary/25 dark:text-secondary'
                            : 'text-black/80 dark:text-bodydark1/80 hover:bg-black/5 dark:hover:bg-white/10'
                            }`}
                        >
                          <Icon
                            strokeWidth={1.6}
                            className={`h-4 w-4 shrink-0 transition-colors ${isActive
                              ? 'text-primary dark:text-secondary'
                              : 'text-body dark:text-bodydark'
                              }`}
                          />
                          <span className={`truncate flex-1 ${desktopCollapsed ? 'lg:hidden' : ''}`}>{item.name}</span>
                          {item.badgeCount > 0 && (
                            <span
                              title={desktopCollapsed ? undefined : item.badgeTitle}
                              className={`ml-auto inline-flex min-w-[20px] items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none tabular-nums ${desktopCollapsed ? 'lg:absolute lg:right-0 lg:top-0 lg:min-w-[16px] lg:px-1 lg:text-[9px]' : ''} ${item.badgeTone || 'bg-red-500 text-white'}`}
                            >
                              {item.badgeCount}
                            </span>
                          )}
                        </NavLink>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </nav>
        </div>
      </aside>

      {tip &&
        createPortal(
          <div
            role="tooltip"
            style={{ left: tip.left, top: tip.top }}
            className="pointer-events-none fixed z-[80] -translate-y-1/2 whitespace-nowrap rounded-xl border border-stroke bg-white/95 px-3 py-1.5 text-xs text-black shadow-lg backdrop-blur-xl dark:border-strokedark dark:bg-boxdark/95 dark:text-white"
          >
            {tip.text}
            {tip.detail && <span className="block text-[11px] text-body dark:text-bodydark">{tip.detail}</span>}
          </div>,
          document.body
        )}
    </>
  );
};

export default Sidebar;
