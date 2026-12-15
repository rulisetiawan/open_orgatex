import React, { createContext, useContext, useState, useCallback, useRef, useEffect } from 'react';
import { CheckCircle2, AlertTriangle, AlertCircle, Info, X } from 'lucide-react';

const ToastContext = createContext(null);

let toastSeq = 0;

const VARIANT_STYLES = {
  success: {
    container: 'bg-emerald-50/95 dark:bg-emerald-950/95 border-emerald-300 dark:border-emerald-700 text-emerald-900 dark:text-emerald-100',
    icon: CheckCircle2,
    iconColor: 'text-emerald-600 dark:text-emerald-400',
  },
  error: {
    container: 'bg-rose-50/95 dark:bg-rose-950/95 border-rose-300 dark:border-rose-700 text-rose-900 dark:text-rose-100',
    icon: AlertCircle,
    iconColor: 'text-rose-600 dark:text-rose-400',
  },
  warning: {
    container: 'bg-amber-50/95 dark:bg-amber-950/95 border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-100',
    icon: AlertTriangle,
    iconColor: 'text-amber-600 dark:text-amber-400',
  },
  info: {
    container: 'bg-white/95 dark:bg-boxdark/95 border-primary/40 dark:border-primary/50 text-black dark:text-white',
    icon: Info,
    iconColor: 'text-primary dark:text-secondary',
  },
};

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const timersRef = useRef(new Map());

  // Native <dialog> confirmation state
  const [confirmState, setConfirmState] = useState(null);
  const dialogRef = useRef(null);
  const confirmButtonRef = useRef(null);

  const dismiss = useCallback((id) => {
    const timer = timersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const notify = useCallback(
    (message, options = {}) => {
      const {
        type = 'info',
        title = null,
        duration = type === 'error' ? 6000 : 4500,
      } = typeof options === 'string' ? { type: options } : options;

      const id = ++toastSeq;
      setToasts((prev) => [...prev.slice(-4), { id, type, title, message: String(message ?? '') }]);

      if (duration > 0) {
        const timer = setTimeout(() => {
          dismiss(id);
        }, duration);
        timersRef.current.set(id, timer);
      }
      return id;
    },
    [dismiss]
  );

  const toast = useCallback(
    Object.assign(
      (msg, opts) => notify(msg, opts),
      {
        success: (msg, opts = {}) => notify(msg, { ...opts, type: 'success' }),
        error: (msg, opts = {}) => notify(msg, { ...opts, type: 'error' }),
        warning: (msg, opts = {}) => notify(msg, { ...opts, type: 'warning' }),
        info: (msg, opts = {}) => notify(msg, { ...opts, type: 'info' }),
        dismiss,
      }
    ),
    [notify, dismiss]
  );

  // Hasil: true (lanjut), false (batal), atau 'discard' bila `discardText` diisi dan dipilih
  const confirm = useCallback((message, options = {}) => {
    return new Promise((resolve) => {
      setConfirmState({
        message: String(message ?? ''),
        title: options.title || 'Konfirmasi Tindakan',
        confirmText: options.confirmText || 'Ya, Lanjutkan',
        cancelText: options.cancelText || 'Batal',
        discardText: options.discardText || null,
        danger: Boolean(options.danger),
        resolve,
      });
    });
  }, []);

  /**
   * Pengaman 2x Popup Konfirmasi berurutan (Popup 1/2 -> jeda singkat -> Popup 2/2).
   * Digunakan sebelum menulis resep/program atau batch langsung ke kontroler HMI.
   */
  const confirmTwice = useCallback(
    async ({
      title1 = 'Konfirmasi 1/2 — Kirim ke HMI',
      message1 = '',
      confirmText1 = 'Lanjut ke Konfirmasi Akhir (1/2)',
      title2 = '⚠️ KONFIRMASI AKHIR (2/2) — Tulis ke HMI',
      message2 = '',
      confirmText2 = 'Ya, Kirim Sekarang ke HMI',
    }) => {
      const ok1 = await confirm(message1, {
        title: title1,
        confirmText: confirmText1,
        cancelText: 'Batal',
        danger: false,
      });
      if (!ok1) return false;

      // Jeda singkat agar dialog pertama benar-benar tertutup lalu popup kedua muncul jelas
      await new Promise((r) => setTimeout(r, 90));

      const ok2 = await confirm(message2, {
        title: title2,
        confirmText: confirmText2,
        cancelText: 'Batal',
        danger: true,
      });
      return Boolean(ok2);
    },
    [confirm]
  );

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (confirmState) {
      if (!dlg.open) dlg.showModal();
      // showModal memfokuskan tombol pertama; jangan sampai Enter membuang perubahan
      if (confirmState.discardText) confirmButtonRef.current?.focus();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [confirmState]);

  const handleConfirmClose = (result) => {
    if (confirmState?.resolve) {
      confirmState.resolve(result);
    }
    setConfirmState(null);
  };

  useEffect(() => {
    return () => {
      timersRef.current.forEach((timer) => clearTimeout(timer));
      timersRef.current.clear();
    };
  }, []);

  return (
    <ToastContext.Provider value={{ toast, confirm, confirmTwice, dismiss }}>
      {children}

      {/* Global Toast Viewport (Top-right, non-blocking, accessible) */}
      <div
        role="region"
        aria-label="Notifikasi"
        aria-live="polite"
        className="fixed top-4 right-4 z-[100000] flex flex-col gap-2.5 w-full max-w-sm pointer-events-none px-4 sm:px-0"
      >
        {toasts.map((t) => {
          const style = VARIANT_STYLES[t.type] || VARIANT_STYLES.info;
          const Icon = style.icon;
          return (
            <div
              key={t.id}
              role={t.type === 'error' ? 'alert' : 'status'}
              className={`pointer-events-auto rounded-xl border shadow-lg backdrop-blur-md p-3.5 flex items-start gap-3 text-xs animate-in fade-in slide-in-from-top-2 duration-200 ${style.container}`}
            >
              <Icon className={`h-4 w-4 shrink-0 mt-0.5 ${style.iconColor}`} />
              <div className="flex-1 min-w-0">
                {t.title && <p className="font-bold mb-0.5">{t.title}</p>}
                <p className="whitespace-pre-line break-words leading-relaxed">{t.message}</p>
              </div>
              <button
                type="button"
                onClick={() => dismiss(t.id)}
                aria-label="Tutup notifikasi"
                className="p-1 rounded-md opacity-70 hover:opacity-100 hover:bg-black/5 dark:hover:bg-white/10 transition shrink-0"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
      </div>

      {/* Native <dialog> Top-Layer Confirm Modal */}
      <dialog
        ref={dialogRef}
        onCancel={(e) => {
          e.preventDefault();
          handleConfirmClose(false);
        }}
        onClick={(e) => {
          if (e.target === dialogRef.current) {
            handleConfirmClose(false);
          }
        }}
        aria-labelledby="confirm-title"
        aria-describedby="confirm-message"
        className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-2xl border border-stroke bg-white p-0 text-black shadow-2xl backdrop:bg-black/25 backdrop:backdrop-blur-sm dark:border-strokedark dark:bg-boxdark dark:text-white"
      >
        {confirmState && (
          <div className="p-5">
            <h3 id="confirm-title" className="text-base font-semibold tracking-tight">{confirmState.title}</h3>
            <p id="confirm-message" className="mt-1.5 whitespace-pre-line break-words text-sm leading-relaxed text-body dark:text-bodydark">
              {confirmState.message}
            </p>

            <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
              {confirmState.discardText && (
                <button
                  type="button"
                  onClick={() => handleConfirmClose('discard')}
                  className="-ml-3 mr-auto h-9 rounded-lg px-3 text-sm text-danger transition-colors hover:bg-danger/10"
                >
                  {confirmState.discardText}
                </button>
              )}
              <button
                type="button"
                onClick={() => handleConfirmClose(false)}
                className="h-9 rounded-lg bg-gray-100 px-4 text-sm text-black transition-colors hover:bg-gray-200 dark:bg-meta-4 dark:text-white dark:hover:bg-meta-4/80"
              >
                {confirmState.cancelText}
              </button>
              <button
                type="button"
                ref={confirmButtonRef}
                onClick={() => handleConfirmClose(true)}
                className={`min-h-9 rounded-lg px-4 py-1.5 text-sm font-medium text-white transition-colors ${
                  confirmState.danger ? 'bg-danger hover:bg-danger/90' : 'bg-primary hover:bg-primary/90'
                }`}
              >
                {confirmState.confirmText}
              </button>
            </div>
          </div>
        )}
      </dialog>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used within a ToastProvider');
  }
  return ctx;
}
