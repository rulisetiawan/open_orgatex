import React, { useState, useEffect } from 'react';
import { Menu, Sun, Moon, PanelLeftClose, PanelLeftOpen, LogOut, Loader2 } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { useApiLoading } from '../components/UI/GlobalApiLoader';

const Header = ({ sidebarOpen, setSidebarOpen, desktopCollapsed, setDesktopCollapsed, darkMode, setDarkMode }) => {
  const { theme, toggleTheme } = useTheme();
  const { user, logout } = useAuth();
  const { isLoading: isApiLoading } = useApiLoading();
  const [clock, setClock] = useState('');
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      setClock(now.toLocaleTimeString('id-ID', { hour12: false }));
    };
    updateTime();
    const interval = setInterval(updateTime, 1000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const shiftInfo = (() => {
    const hours = new Date().getHours();
    if (hours >= 6 && hours < 14) return { label: 'Shift 1', time: '06:00 - 14:00' };
    if (hours >= 14 && hours < 22) return { label: 'Shift 2', time: '14:00 - 22:00' };
    return { label: 'Shift 3', time: '22:00 - 06:00' };
  })();

  const isDark = darkMode !== undefined ? darkMode : theme === 'dark';
  const handleToggle = setDarkMode ? () => setDarkMode(!darkMode) : toggleTheme;

  return (
    <header className="sticky top-0 z-40 glass-bar flex w-full transition-colors duration-200">
      <div className="flex flex-grow items-center justify-between px-4 py-2.5 md:px-6 2xl:px-8">
        <div className="flex items-center gap-3 sm:gap-4">
          {/* Hamburger Toggle for Mobile */}
          <button
            type="button"
            onClick={() => setSidebarOpen(!sidebarOpen)}
            aria-expanded={sidebarOpen}
            aria-label="Toggle Navigation"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-body hover:bg-black/5 hover:text-black dark:text-bodydark dark:hover:bg-white/10 dark:hover:text-white transition-colors cursor-pointer lg:hidden"
          >
            <Menu className="h-5 w-5 text-black dark:text-white" />
          </button>

          {/* Desktop Sidebar Collapse/Expand Toggle */}
          {setDesktopCollapsed && (
            <button
              type="button"
              onClick={() => setDesktopCollapsed(!desktopCollapsed)}
              aria-expanded={!desktopCollapsed}
              aria-label={desktopCollapsed ? 'Perlebar menu' : 'Perkecil menu'}
              title={desktopCollapsed ? 'Perlebar menu' : 'Perkecil menu'}
              className="hidden lg:flex h-8 w-8 items-center justify-center rounded-lg text-body hover:bg-black/5 hover:text-black dark:text-bodydark dark:hover:bg-white/10 dark:hover:text-white transition-colors cursor-pointer"
            >
              {desktopCollapsed ? (
                <PanelLeftOpen className="h-4 w-4" />
              ) : (
                <PanelLeftClose className="h-4 w-4" />
              )}
            </button>
          )}

          {/* Real-time Network Status Badge */}
          <div
            role="status"
            aria-live="polite"
            className={`hidden sm:flex items-center gap-1.5 text-xs ${
              isOnline
                ? 'text-body dark:text-bodydark'
                : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isOnline ? 'bg-emerald-500' : 'bg-rose-500'
              }`}
            />
            <span>{isOnline ? 'Online' : 'Offline'}</span>
          </div>

          {/* Global API Loading Indicator */}
          {isApiLoading && (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center gap-1.5 text-xs text-body dark:text-bodydark"
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
              <span>Memuat data...</span>
            </div>
          )}
        </div>

        {/* Center / Right: Shift, Clock, Dark/Light Mode, User Profile */}
        <div className="flex items-center gap-1.5 sm:gap-2">
          {/* Shift & Real-time Clock */}
          <div className="hidden md:flex items-center gap-3 pr-3 text-xs text-body dark:text-bodydark">
            <div className="flex items-center text-black dark:text-white">
              <span className="font-mono tabular-nums">{clock || '--:--:--'}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-black dark:text-white">{shiftInfo.label}</span>
              <span>{shiftInfo.time}</span>
            </div>
          </div>

          {/* Theme Switcher Toggle (Sun / Moon) */}
          <button
            onClick={handleToggle}
            type="button"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-body hover:bg-black/5 hover:text-black dark:text-bodydark dark:hover:bg-white/10 dark:hover:text-white transition-colors cursor-pointer"
            aria-label={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            title={isDark ? 'Mode Terang' : 'Mode Gelap'}
          >
            {isDark ? (
              <Sun className="h-4 w-4" />
            ) : (
              <Moon className="h-4 w-4" />
            )}
          </button>

          {/* User Profile Info & Logout */}
          <div className="flex items-center gap-2.5 pl-2">
            <div className="hidden text-right lg:block">
              <span className="block text-xs font-medium text-black dark:text-bodydark1 leading-tight">
                {user?.display_name || user?.username || 'Operator'}
              </span>
              {user?.role_name || user?.role_code ? (
                <span className="block text-[11px] text-body dark:text-bodydark">
                  {user.role_name || user.role_code}
                </span>
              ) : null}
            </div>
            <div
              aria-hidden="true"
              title={user?.display_name || user?.username || 'Operator'}
              className="h-8 w-8 rounded-full bg-primary/10 text-primary dark:bg-primary/25 dark:text-secondary flex items-center justify-center font-medium text-[11px]"
            >
              {(user?.display_name || user?.username || 'OP')
                .split(/[\s-]+/)
                .filter(Boolean)
                .slice(0, 2)
                .map((part) => part[0]?.toUpperCase())
                .join('') || 'OP'}
            </div>
            <button
              type="button"
              onClick={logout}
              aria-label="Keluar"
              title="Keluar (Logout)"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-body hover:bg-black/5 hover:text-black dark:text-bodydark dark:hover:bg-white/10 dark:hover:text-white transition-colors cursor-pointer"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </header>
  );
};

export default Header;
