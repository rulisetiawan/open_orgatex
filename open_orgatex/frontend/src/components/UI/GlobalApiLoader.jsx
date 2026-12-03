import React, { useEffect, useState } from 'react';
import { getApiLoadingCount, subscribeApiLoading } from '../../services/apiLoading';

/**
 * Hook to observe global in-flight API requests.
 * Uses a brief hide-debounce (180ms) to avoid flicker across chained requests.
 */
export function useApiLoading() {
  const [activeCount, setActiveCount] = useState(() => getApiLoadingCount());
  const [isLoading, setIsLoading] = useState(() => getApiLoadingCount() > 0);

  useEffect(() => {
    let hideTimer = null;

    const handleChange = (count) => {
      setActiveCount(count);
      if (count > 0) {
        if (hideTimer) {
          clearTimeout(hideTimer);
          hideTimer = null;
        }
        setIsLoading(true);
      } else {
        if (!hideTimer) {
          hideTimer = setTimeout(() => {
            hideTimer = null;
            if (getApiLoadingCount() === 0) {
              setIsLoading(false);
            }
          }, 180);
        }
      }
    };

    handleChange(getApiLoadingCount());
    const unsubscribe = subscribeApiLoading(handleChange);
    return () => {
      unsubscribe();
      if (hideTimer) clearTimeout(hideTimer);
    };
  }, []);

  return { isLoading, activeCount };
}

export default function GlobalApiLoader() {
  const { isLoading, activeCount } = useApiLoading();

  if (!isLoading) return null;

  return (
    <>
      {/* Top Indeterminate Progress Bar */}
      <div
        aria-hidden="true"
        className="fixed top-0 left-0 right-0 z-[100001] h-[3px] overflow-hidden bg-primary/15 dark:bg-secondary/20 pointer-events-none"
      >
        <div className="api-progress-bar h-full w-1/2 rounded-full bg-gradient-to-r from-transparent via-primary to-sky-400 dark:via-secondary dark:to-emerald-300 shadow-[0_0_10px_rgba(70,95,255,0.6)] dark:shadow-[0_0_10px_rgba(70,184,162,0.65)] motion-reduce:w-full motion-reduce:animate-pulse" />
      </div>

      {/* Floating API Loading Pill (bottom-right, non-blocking) */}
      <div
        role="status"
        aria-live="polite"
        aria-label="Menunggu respons API"
        className="fixed bottom-5 right-5 z-[99990] pointer-events-none flex items-center gap-2.5 rounded-full border border-primary/25 dark:border-secondary/35 bg-white/95 dark:bg-boxdark/95 px-3.5 py-2 shadow-lg backdrop-blur-md text-xs font-semibold text-black dark:text-white panel-enter"
      >
        <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
          <span className="absolute inset-0 rounded-full border-2 border-primary/25 dark:border-secondary/25" />
          <span className="absolute inset-0 rounded-full border-2 border-transparent border-t-primary dark:border-t-secondary animate-spin motion-reduce:animate-none" />
          <span className="h-1.5 w-1.5 rounded-full bg-primary dark:bg-secondary animate-pulse motion-reduce:animate-none" />
        </span>
        <span className="tracking-tight">Menunggu respons API...</span>
        {activeCount > 1 && (
          <span className="ml-0.5 rounded-full bg-primary/10 dark:bg-secondary/15 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-primary dark:text-secondary">
            {activeCount}
          </span>
        )}
      </div>
    </>
  );
}
