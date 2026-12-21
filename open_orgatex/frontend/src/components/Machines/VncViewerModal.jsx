import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { VncScreen } from 'react-vnc';
import {
  AlertCircle,
  Camera,
  Loader2,
  Maximize2,
  Minimize2,
  Monitor,
  RefreshCw,
  SlidersHorizontal,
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
  checking: { label: 'Memeriksa', dot: 'bg-amber-400 animate-pulse', cls: 'bg-amber-500/15 text-amber-300 border-amber-400/25' },
  connecting: { label: 'Menghubungkan', dot: 'bg-sky-400 animate-pulse', cls: 'bg-sky-500/15 text-sky-300 border-sky-400/25' },
  connected: { label: 'Terhubung', dot: 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-400/25' },
  auth_required: { label: 'Butuh Password', dot: 'bg-amber-400', cls: 'bg-amber-500/15 text-amber-300 border-amber-400/25' },
  disconnected: { label: 'Terputus', dot: 'bg-slate-400', cls: 'bg-slate-500/15 text-slate-300 border-slate-400/25' },
  error: { label: 'Gagal', dot: 'bg-rose-400', cls: 'bg-rose-500/15 text-rose-300 border-rose-400/25' },
};

const QUALITY_PRESETS = {
  high: { label: 'Tajam', qualityLevel: 9, compressionLevel: 1 },
  balanced: { label: 'Seimbang', qualityLevel: 7, compressionLevel: 2 },
  fast: { label: 'Cepat', qualityLevel: 4, compressionLevel: 6 },
};

/**
 * Embedded VNC Viewer modal built on react-vnc (@novnc/novnc).
 * Connects via FastAPI WebSocket-to-TCP bridge at /api/vnc/ws.
 */
const VncViewerModal = ({ target, onClose, viewOnly = false }) => {
  const vncRef = useRef(null);
  const modalRef = useRef(null);
  const hostRef = useRef(null);
  const checkAbortRef = useRef(null);

  const [portInput, setPortInput] = useState(String(target.port || 5900));
  const [activePort, setActivePort] = useState(Number(target.port) || 5900);
  const [sessionKey, setSessionKey] = useState(0);

  const [status, setStatus] = useState('checking');
  const [error, setError] = useState('');
  const [latencyMs, setLatencyMs] = useState(null);
  const [desktopName, setDesktopName] = useState('');
  const [canMountVnc, setCanMountVnc] = useState(false);

  const [qualityPreset, setQualityPreset] = useState('high');
  const [showSettings, setShowSettings] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [flashMsg, setFlashMsg] = useState('');

  const [password, setPassword] = useState('');
  const [showAuthModal, setShowAuthModal] = useState(false);

  const wsUrl = useMemo(() => buildVncWsUrl(target.host, activePort), [target.host, activePort]);
  const preset = QUALITY_PRESETS[qualityPreset] || QUALITY_PRESETS.high;

  const showToast = useCallback((msg) => {
    setFlashMsg(msg);
    setTimeout(() => setFlashMsg(''), 1800);
  }, []);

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

  // Live-sync toggles to existing RFB instance (react-vnc only reads props on mount)
  useEffect(() => {
    const rfb = vncRef.current?.rfb;
    if (rfb) {
      rfb.viewOnly = viewOnly;
      rfb.focusOnClick = !viewOnly;
    }
  }, [viewOnly, status]);

  useEffect(() => {
    const rfb = vncRef.current?.rfb;
    if (rfb) {
      rfb.qualityLevel = preset.qualityLevel;
      rfb.compressionLevel = preset.compressionLevel;
    }
  }, [preset.qualityLevel, preset.compressionLevel, status]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      if (showSettings) {
        setShowSettings(false);
        return;
      }
      // Avoid closing modal when operator sends Escape key into an active interactive HMI session
      if (status === 'connected' && !viewOnly) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, status, viewOnly, showSettings]);

  const handleReconnect = () => {
    const parsed = parseInt(portInput, 10);
    const nextPort = Number.isFinite(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : 5900;
    setPortInput(String(nextPort));
    setActivePort(nextPort);
    setShowSettings(false);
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

  const handleScreenshot = () => {
    const canvas = hostRef.current?.querySelector('canvas');
    if (!canvas) return;
    try {
      const link = document.createElement('a');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      link.download = `VNC_${target.machineNo}_${stamp}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
      showToast('Tangkapan layar disimpan');
    } catch {
      showToast('Gagal menyimpan tangkapan layar');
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
      className="fixed inset-0 z-[100000] flex items-center justify-center bg-slate-950/75 backdrop-blur-md p-2 sm:p-4 vnc-fade-in"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <style>{`
        @keyframes vncFadeIn {
          from { opacity: 0; }
          to { opacity: 1; }
        }
        @keyframes vncModalIn {
          from { opacity: 0; transform: scale(0.97) translateY(8px); }
          to { opacity: 1; transform: scale(1) translateY(0); }
        }
        .vnc-fade-in { animation: vncFadeIn 180ms ease-out; }
        .vnc-modal-in { animation: vncModalIn 220ms cubic-bezier(0.16, 1, 0.3, 1); }

        /* Center and frame the noVNC canvas cleanly inside the modal */
        [data-vnc-host] > div {
          width: 100% !important;
          height: 100% !important;
          display: flex !important;
          align-items: center !important;
          justify-content: center !important;
        }
        [data-vnc-host] > div > div {
          display: flex !important;
          align-items: center !important;
          justify-content: center !important;
          background: transparent !important;
        }
        [data-vnc-host] canvas {
          border-radius: 6px;
          box-shadow: 0 20px 50px -12px rgba(0, 0, 0, 0.75), 0 0 0 1px rgba(255, 255, 255, 0.12);
          image-rendering: auto;
          transition: opacity 250ms ease, box-shadow 250ms ease;
        }
        /* Keep local browser cursor visible on embedded Windows CE HMIs that send no cursor shape */
        [data-vnc-host="interactive"] canvas {
          cursor: default !important;
        }
        [data-vnc-host="viewonly"] canvas {
          cursor: not-allowed !important;
        }
        .vnc-backdrop-grid {
          background-color: #090e1a;
          background-image:
            radial-gradient(circle at 50% 45%, rgba(56, 189, 248, 0.06), transparent 60%),
            linear-gradient(rgba(148, 163, 184, 0.04) 1px, transparent 1px),
            linear-gradient(90deg, rgba(148, 163, 184, 0.04) 1px, transparent 1px);
          background-size: 100% 100%, 28px 28px, 28px 28px;
        }
      `}</style>

      <div
        ref={modalRef}
        className={`vnc-modal-in flex flex-col bg-[#0d1424] text-white border border-white/10 ring-1 ring-black/40 shadow-[0_30px_80px_-15px_rgba(0,0,0,0.85)] overflow-hidden transition-all ${
          isFullscreen
            ? 'h-screen w-screen rounded-none border-0'
            : 'h-[90vh] w-full max-w-[1440px] rounded-2xl'
        }`}
        role="dialog"
        aria-modal="true"
        aria-label={`VNC Viewer ${target.machineNo}`}
      >
        {/* Top Toolbar */}
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#0f172a]/95 px-3.5 py-2.5 sm:px-5 backdrop-blur">
          {/* Machine Identity & Status */}
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-primary/30 to-sky-500/20 text-sky-300 ring-1 ring-white/10">
              <Monitor className="h-4.5 w-4.5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-sm font-semibold tracking-tight text-white">
                  {target.machineNo}
                </h2>
                <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${meta.cls}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
                  {meta.label}
                </span>
                {latencyMs !== null && (
                  <span className="rounded-md bg-white/5 px-1.5 py-0.5 text-[10px] font-mono text-slate-300 ring-1 ring-white/10">
                    {latencyMs} ms
                  </span>
                )}
                {flashMsg && (
                  <span className="rounded-md bg-emerald-500/20 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                    {flashMsg}
                  </span>
                )}
              </div>
              <p className="mt-0.5 truncate text-[11px] font-mono text-slate-400">
                {target.host}:{activePort}
                {target.displayName ? ` · ${target.displayName}` : ''}
                {desktopName ? ` · ${desktopName}` : ''}
              </p>
            </div>
          </div>

          {/* Controls */}
          <div className="flex flex-wrap items-center gap-1.5">
            {/* Screenshot */}
            <button
              type="button"
              disabled={status !== 'connected'}
              onClick={handleScreenshot}
              className="rounded-xl border border-white/10 bg-black/30 p-1.5 text-slate-200 transition-all duration-150 hover:bg-white/10 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
              title="Simpan tangkapan layar (PNG)"
              aria-label="Simpan tangkapan layar"
            >
              <Camera className="h-4 w-4" />
            </button>

            {/* Connection & Quality Popover */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowSettings((v) => !v)}
                className={`rounded-xl border p-1.5 transition-all duration-150 cursor-pointer ${
                  showSettings
                    ? 'border-sky-400/40 bg-sky-500/20 text-sky-200'
                    : 'border-white/10 bg-black/30 text-slate-200 hover:bg-white/10'
                }`}
                title="Pengaturan kualitas & port VNC"
                aria-label="Pengaturan VNC"
              >
                <SlidersHorizontal className="h-4 w-4" />
              </button>

              {showSettings && (
                <div className="absolute right-0 mt-2 w-60 rounded-xl border border-white/15 bg-[#111827] p-3.5 shadow-2xl z-30">
                  <div className="space-y-3">
                    <div>
                      <p className="text-[11px] font-medium text-slate-300 mb-1.5">
                        Kualitas Gambar
                      </p>
                      <div className="grid grid-cols-3 gap-1 rounded-lg bg-black/40 p-0.5">
                        {Object.entries(QUALITY_PRESETS).map(([key, item]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => setQualityPreset(key)}
                            className={`rounded-md py-1 text-[11px] font-medium transition-all cursor-pointer ${
                              qualityPreset === key
                                ? 'bg-primary text-white'
                                : 'text-slate-400 hover:text-white'
                            }`}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-medium text-slate-300 mb-1">
                        Port VNC
                      </label>
                      <div className="flex gap-1.5">
                        <input
                          type="number"
                          min={1}
                          max={65535}
                          value={portInput}
                          onChange={(e) => setPortInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleReconnect();
                          }}
                          className="w-full rounded-lg border border-white/15 bg-black/40 px-2.5 py-1.5 text-xs font-mono text-white outline-none focus:border-primary"
                        />
                        <button
                          type="button"
                          onClick={handleReconnect}
                          className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-[11px] font-medium text-white hover:bg-primary/90 cursor-pointer"
                        >
                          Terapkan
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Reconnect */}
            <button
              type="button"
              onClick={handleReconnect}
              className="rounded-xl border border-white/10 bg-black/30 p-1.5 text-slate-200 transition-all duration-150 hover:bg-white/10 cursor-pointer"
              title="Sambung ulang"
              aria-label="Sambung ulang VNC"
            >
              <RefreshCw className={`h-4 w-4 ${status === 'checking' || status === 'connecting' ? 'animate-spin' : ''}`} />
            </button>

            {/* Fullscreen */}
            <button
              type="button"
              onClick={handleToggleFullscreen}
              className="rounded-xl border border-white/10 bg-black/30 p-1.5 text-slate-200 transition-all duration-150 hover:bg-white/10 cursor-pointer"
              title={isFullscreen ? 'Keluar layar penuh' : 'Layar penuh'}
              aria-label={isFullscreen ? 'Keluar layar penuh' : 'Layar penuh'}
            >
              {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </button>

            {/* Close */}
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-white/10 bg-black/30 p-1.5 text-slate-200 transition-all duration-150 hover:bg-rose-500 hover:border-rose-500 hover:text-white cursor-pointer"
              title="Tutup VNC Viewer"
              aria-label="Tutup VNC Viewer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Viewer Surface */}
        <div
          ref={hostRef}
          className="relative flex-1 vnc-backdrop-grid overflow-hidden p-3 sm:p-5 flex items-center justify-center"
          data-vnc-host={viewOnly ? 'viewonly' : 'interactive'}
          onClick={() => {
            if (showSettings) setShowSettings(false);
          }}
        >
          {canMountVnc && (
            <VncScreen
              key={sessionKey}
              ref={vncRef}
              url={wsUrl}
              viewOnly={viewOnly}
              scaleViewport
              showDotCursor
              qualityLevel={preset.qualityLevel}
              compressionLevel={preset.compressionLevel}
              focusOnClick={!viewOnly}
              autoConnect
              background="transparent"
              className="w-full h-full flex items-center justify-center"
              style={{
                opacity: status === 'connected' ? 1 : 0,
                transition: 'opacity 250ms ease',
              }}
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

          {/* Subtle Connecting Overlay */}
          {status === 'connecting' && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 text-center">
              <Loader2 className="h-8 w-8 animate-spin text-sky-400" />
              <p className="text-sm font-medium text-white">Membuka layar HMI...</p>
            </div>
          )}

          {/* Checking / Error / Disconnected Overlay */}
          {(status === 'checking' || status === 'error' || status === 'disconnected') && (
            <div className="absolute inset-0 flex items-center justify-center bg-[#090e1a]/90 backdrop-blur-sm p-6">
              {status === 'checking' ? (
                <div className="flex flex-col items-center gap-3 text-center">
                  <Loader2 className="h-8 w-8 animate-spin text-sky-400" />
                  <p className="text-sm font-medium text-white">
                    Memeriksa koneksi ke {target.host}:{activePort}...
                  </p>
                  <p className="text-xs text-slate-400">
                    Mengecek akses TCP dari server Docker ke HMI mesin.
                  </p>
                </div>
              ) : (
                <div className="max-w-md rounded-2xl border border-white/10 bg-[#111827] p-6 text-center shadow-2xl">
                  <AlertCircle className={`mx-auto mb-3 h-10 w-10 ${status === 'error' ? 'text-rose-400' : 'text-slate-400'}`} />
                  <h3 className="text-sm font-semibold text-white">
                    {status === 'error' ? 'Tidak Dapat Membuka VNC Viewer' : 'Sesi VNC Terputus'}
                  </h3>
                  <p className="mt-2 text-xs leading-relaxed text-slate-300">
                    {error || `Koneksi ke ${target.host}:${activePort} telah ditutup.`}
                  </p>
                  <div className="mt-5 flex items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={handleReconnect}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-xs font-medium text-white hover:bg-primary/90 cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Coba Lagi
                    </button>
                    <button
                      type="button"
                      onClick={onClose}
                      className="rounded-xl border border-white/15 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-white/10 cursor-pointer"
                    >
                      Tutup
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Optional Password Prompt */}
          {showAuthModal && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
              <form
                onSubmit={handleAuthSubmit}
                className="w-full max-w-sm rounded-2xl border border-white/15 bg-[#111827] p-5 shadow-2xl"
              >
                <h3 className="text-sm font-semibold text-white">Password VNC Diperlukan</h3>
                <p className="mt-1 text-xs text-slate-400">
                  Mesin {target.machineNo} ({target.host}:{activePort}) meminta autentikasi VNC.
                </p>
                <input
                  type="password"
                  autoFocus
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Masukkan password VNC"
                  className="mt-3 w-full rounded-xl border border-white/15 bg-black/40 px-3 py-2 text-sm text-white outline-none focus:border-primary"
                />
                <div className="mt-4 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-xl border border-white/15 px-3 py-1.5 text-xs text-slate-300 hover:bg-white/10 cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    className="rounded-xl bg-primary px-4 py-1.5 text-xs font-medium text-white hover:bg-primary/90 cursor-pointer"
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
