import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { VncScreen } from 'react-vnc';
import {
  AlertCircle,
  Eye,
  Keyboard,
  Loader2,
  Maximize2,
  Minimize2,
  Monitor,
  MousePointerClick,
  RefreshCw,
  X,
} from 'lucide-react';

function buildVncWsUrl(host, port) {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const params = new URLSearchParams({
    host: String(host || '').trim(),
    port: String(port || 5900),
  });
  return `${protocol}//${window.location.host}/api/vnc/ws?${params.toString()}`;
}

const STATUS_META = {
  checking: { label: 'Memeriksa port...', cls: 'bg-warning/15 text-warning border-warning/30' },
  connecting: { label: 'Menghubungkan...', cls: 'bg-primary/15 text-primary border-primary/30' },
  connected: { label: 'Terhubung', cls: 'bg-success/15 text-success border-success/30' },
  auth_required: { label: 'Butuh Password', cls: 'bg-warning/15 text-warning border-warning/30' },
  disconnected: { label: 'Terputus', cls: 'bg-gray-200 dark:bg-meta-4 text-body dark:text-bodydark border-stroke dark:border-strokedark' },
  error: { label: 'Gagal', cls: 'bg-danger/15 text-danger border-danger/30' },
};

/**
 * Embedded VNC Viewer modal built on react-vnc (@novnc/novnc).
 * Connects via FastAPI WebSocket-to-TCP bridge at /api/vnc/ws.
 */
const VncViewerModal = ({ target, onClose }) => {
  const vncRef = useRef(null);
  const modalRef = useRef(null);
  const checkAbortRef = useRef(null);

  // Placeholder for future role-based access control: currently all users see & can use both modes.
  const canControl = true;

  const [portInput, setPortInput] = useState(String(target.port || 5900));
  const [activePort, setActivePort] = useState(Number(target.port) || 5900);
  const [sessionKey, setSessionKey] = useState(0);

  const [status, setStatus] = useState('checking');
  const [error, setError] = useState('');
  const [latencyMs, setLatencyMs] = useState(null);
  const [desktopName, setDesktopName] = useState('');
  const [canMountVnc, setCanMountVnc] = useState(false);

  const [viewOnly, setViewOnly] = useState(false);
  const [scaleViewport, setScaleViewport] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const [password, setPassword] = useState('');
  const [showAuthModal, setShowAuthModal] = useState(false);

  const wsUrl = useMemo(() => buildVncWsUrl(target.host, activePort), [target.host, activePort]);

  const probeAndConnect = useCallback(
    async (portToUse) => {
      checkAbortRef.current?.abort();
      const controller = new AbortController();
      checkAbortRef.current = controller;

      setCanMountVnc(false);
      setShowAuthModal(false);
      setPassword('');
      setError('');
      setLatencyMs(null);
      setDesktopName('');
      setStatus('checking');

      try {
        const params = new URLSearchParams({
          host: target.host,
          port: String(portToUse),
        });
        const res = await fetch(`/api/vnc/check?${params.toString()}`, {
          signal: controller.signal,
        });
        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
          throw new Error(data.detail || `HTTP ${res.status}`);
        }
        if (!data.reachable) {
          throw new Error(
            data.error || `Port VNC ${target.host}:${portToUse} tidak dapat dijangkau.`
          );
        }

        setLatencyMs(data.latency_ms ?? null);
        setStatus('connecting');
        setCanMountVnc(true);
        setSessionKey((k) => k + 1);
      } catch (err) {
        if (err.name === 'AbortError') return;
        setStatus('error');
        setError(err.message || 'Gagal memeriksa koneksi VNC.');
      }
    },
    [target.host]
  );

  useEffect(() => {
    const initialPort = Number(target.port) || 5900;
    setPortInput(String(initialPort));
    setActivePort(initialPort);
    probeAndConnect(initialPort);
    return () => {
      checkAbortRef.current?.abort();
    };
  }, [target.host, target.port, probeAndConnect]);

  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(document.fullscreenElement === modalRef.current);
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      // Avoid closing modal when operator sends Escape key into an active interactive HMI session
      if (status === 'connected' && !viewOnly) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, status, viewOnly]);

  const handleReconnect = () => {
    const parsed = parseInt(portInput, 10);
    const nextPort = Number.isFinite(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : 5900;
    setPortInput(String(nextPort));
    setActivePort(nextPort);
    probeAndConnect(nextPort);
  };

  const handleToggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement && modalRef.current) {
        await modalRef.current.requestFullscreen();
      } else if (document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore fullscreen denial on restricted browsers
    }
  };

  const handleAuthSubmit = (e) => {
    e.preventDefault();
    vncRef.current?.sendCredentials({ password });
    setShowAuthModal(false);
    setStatus('connecting');
  };

  const meta = STATUS_META[status] || STATUS_META.disconnected;

  return (
    <div
      className="fixed inset-0 z-[100000] flex items-center justify-center bg-black/75 backdrop-blur-sm p-2 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={modalRef}
        className={`flex flex-col bg-boxdark text-white border border-strokedark shadow-2xl overflow-hidden ${
          isFullscreen
            ? 'h-screen w-screen rounded-none'
            : 'h-[88vh] w-full max-w-[1400px] rounded-xl'
        }`}
        role="dialog"
        aria-modal="true"
        aria-label={`VNC Viewer ${target.machineNo}`}
      >
        {/* Top Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-strokedark bg-[#111827] px-3 py-2.5 sm:px-4">
          {/* Machine Identity & Status */}
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/20 text-primary">
              <Monitor className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-sm font-semibold text-white">
                  VNC Viewer · {target.machineNo}
                </h2>
                <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${meta.cls}`}>
                  {(status === 'checking' || status === 'connecting') && (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  )}
                  {meta.label}
                </span>
                {latencyMs !== null && (
                  <span className="text-[11px] font-mono text-gray-400">{latencyMs} ms</span>
                )}
              </div>
              <p className="truncate text-[11px] font-mono text-gray-400">
                {target.host}:{activePort}
                {target.displayName ? ` · ${target.displayName}` : ''}
                {desktopName ? ` · ${desktopName}` : ''}
              </p>
            </div>
          </div>

          {/* Controls */}
          <div className="flex flex-wrap items-center gap-1.5">
            {/* Mode Toggle: Interactive vs View-Only */}
            {canControl && (
              <div className="inline-flex rounded-lg border border-strokedark bg-black/30 p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setViewOnly(false)}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors cursor-pointer ${
                    !viewOnly ? 'bg-primary text-white' : 'text-gray-300 hover:text-white'
                  }`}
                  title="Mode Interaktif (bisa klik & ketik di HMI)"
                >
                  <MousePointerClick className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Interaktif</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewOnly(true)}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium transition-colors cursor-pointer ${
                    viewOnly ? 'bg-warning text-black' : 'text-gray-300 hover:text-white'
                  }`}
                  title="Mode View-Only (hanya pantau layar)"
                >
                  <Eye className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">View-Only</span>
                </button>
              </div>
            )}

            {/* Fit Screen */}
            <button
              type="button"
              onClick={() => setScaleViewport((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors cursor-pointer ${
                scaleViewport
                  ? 'border-primary/50 bg-primary/20 text-white'
                  : 'border-strokedark bg-black/30 text-gray-300 hover:text-white'
              }`}
              title="Sesuaikan ukuran layar ke jendela modal"
            >
              Fit
            </button>

            {/* Ctrl+Alt+Del (only active in interactive mode) */}
            {canControl && (
              <button
                type="button"
                disabled={viewOnly || status !== 'connected'}
                onClick={() => vncRef.current?.sendCtrlAltDel()}
                className="inline-flex items-center gap-1 rounded-lg border border-strokedark bg-black/30 px-2.5 py-1.5 text-[11px] font-medium text-gray-200 transition-colors hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                title="Kirim Ctrl+Alt+Del ke mesin"
              >
                <Keyboard className="h-3.5 w-3.5" />
                <span className="hidden md:inline">Ctrl+Alt+Del</span>
              </button>
            )}

            {/* Port input & Reconnect */}
            <div className="inline-flex items-center overflow-hidden rounded-lg border border-strokedark bg-black/30">
              <span className="px-1.5 text-[10px] text-gray-400">Port</span>
              <input
                type="number"
                min={1}
                max={65535}
                value={portInput}
                onChange={(e) => setPortInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleReconnect();
                }}
                className="w-16 bg-transparent py-1 pr-1.5 text-[11px] font-mono text-white outline-none"
                aria-label="Port VNC"
              />
              <button
                type="button"
                onClick={handleReconnect}
                className="border-l border-strokedark px-2 py-1.5 text-gray-200 hover:bg-white/10 cursor-pointer"
                title="Sambung ulang"
                aria-label="Sambung ulang VNC"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${status === 'checking' || status === 'connecting' ? 'animate-spin' : ''}`} />
              </button>
            </div>

            {/* Fullscreen */}
            <button
              type="button"
              onClick={handleToggleFullscreen}
              className="rounded-lg border border-strokedark bg-black/30 p-1.5 text-gray-200 transition-colors hover:bg-white/10 cursor-pointer"
              title={isFullscreen ? 'Keluar layar penuh' : 'Layar penuh'}
              aria-label={isFullscreen ? 'Keluar layar penuh' : 'Layar penuh'}
            >
              {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </button>

            {/* Close */}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-strokedark bg-black/30 p-1.5 text-gray-200 transition-colors hover:bg-danger/80 hover:border-danger hover:text-white cursor-pointer"
              title="Tutup VNC Viewer"
              aria-label="Tutup VNC Viewer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Viewer Surface */}
        <div className="relative flex-1 bg-[#0b1220] overflow-hidden">
          {canMountVnc && (
            <VncScreen
              key={sessionKey}
              ref={vncRef}
              url={wsUrl}
              viewOnly={viewOnly}
              scaleViewport={scaleViewport}
              focusOnClick={!viewOnly}
              autoConnect
              background="#0b1220"
              style={{ width: '100%', height: '100%' }}
              onConnect={() => {
                setStatus('connected');
                setError('');
                setShowAuthModal(false);
              }}
              onDisconnect={(ev) => {
                setShowAuthModal(false);
                if (ev?.detail?.clean) {
                  setStatus('disconnected');
                } else {
                  setStatus('error');
                  setError((prev) => prev || 'Koneksi VNC terputus secara tidak terduga.');
                }
              }}
              onCredentialsRequired={() => {
                setStatus('auth_required');
                setShowAuthModal(true);
              }}
              onSecurityFailure={(ev) => {
                setStatus('error');
                setError(ev?.detail?.reason || 'Autentikasi VNC ditolak.');
              }}
              onDesktopName={(ev) => {
                if (ev?.detail?.name) setDesktopName(ev.detail.name);
              }}
            />
          )}

          {/* Checking / Error Overlay */}
          {(status === 'checking' || status === 'error' || status === 'disconnected') && (
            <div className="absolute inset-0 flex items-center justify-center bg-[#0b1220]/90 p-6">
              {status === 'checking' ? (
                <div className="flex flex-col items-center gap-3 text-center">
                  <Loader2 className="h-8 w-8 animate-spin text-primary" />
                  <p className="text-sm font-medium text-white">
                    Memeriksa koneksi ke {target.host}:{activePort}...
                  </p>
                  <p className="text-xs text-gray-400">
                    Mengecek akses TCP dari server Docker ke HMI mesin.
                  </p>
                </div>
              ) : (
                <div className="max-w-md rounded-xl border border-strokedark bg-[#111827] p-5 text-center shadow-xl">
                  <AlertCircle className={`mx-auto mb-3 h-9 w-9 ${status === 'error' ? 'text-danger' : 'text-gray-400'}`} />
                  <h3 className="text-sm font-semibold text-white">
                    {status === 'error' ? 'Tidak Dapat Membuka VNC Viewer' : 'Sesi VNC Terputus'}
                  </h3>
                  <p className="mt-2 text-xs leading-relaxed text-gray-300">
                    {error || `Koneksi ke ${target.host}:${activePort} telah ditutup.`}
                  </p>
                  <div className="mt-4 flex items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={handleReconnect}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-medium text-white hover:bg-primary/90 cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Coba Lagi
                    </button>
                    <button
                      type="button"
                      onClick={onClose}
                      className="rounded-lg border border-strokedark px-4 py-2 text-xs font-medium text-gray-300 hover:bg-white/10 cursor-pointer"
                    >
                      Tutup
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Optional Password Prompt (only shown if a machine requests VNC auth) */}
          {showAuthModal && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/75 p-4">
              <form
                onSubmit={handleAuthSubmit}
                className="w-full max-w-sm rounded-xl border border-strokedark bg-[#111827] p-5 shadow-2xl"
              >
                <h3 className="text-sm font-semibold text-white">Password VNC Diperlukan</h3>
                <p className="mt-1 text-xs text-gray-400">
                  Mesin {target.machineNo} ({target.host}:{activePort}) meminta autentikasi VNC.
                </p>
                <input
                  type="password"
                  autoFocus
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Masukkan password VNC"
                  className="mt-3 w-full rounded-lg border border-strokedark bg-black/40 px-3 py-2 text-sm text-white outline-none focus:border-primary"
                />
                <div className="mt-4 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-lg border border-strokedark px-3 py-1.5 text-xs text-gray-300 hover:bg-white/10 cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    className="rounded-lg bg-primary px-4 py-1.5 text-xs font-medium text-white hover:bg-primary/90 cursor-pointer"
                  >
                    Hubungkan
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default VncViewerModal;
