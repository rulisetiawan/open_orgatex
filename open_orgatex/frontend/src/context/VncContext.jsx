import React, { createContext, useCallback, useContext, useState } from 'react';
import VncViewerModal from '../components/Machines/VncViewerModal';

const VncContext = createContext(null);

/**
 * Global provider for launching the embedded noVNC (react-vnc) viewer
 * when an operator clicks any machine IP address across the app.
 */
export function VncProvider({ children }) {
  const [target, setTarget] = useState(null);

  const openVnc = useCallback(({
    host,
    port = 5900,
    machineNo = '',
    displayName = '',
    controllerType = '',
    customer = '',
    program = '',
    batchNo = '',
  }) => {
    const cleanedHost = String(host || '').trim();
    if (!cleanedHost) return;
    setTarget({
      host: cleanedHost,
      port: Number(port) || 5900,
      machineNo: machineNo || cleanedHost,
      displayName: displayName || '',
      controllerType: controllerType || '',
      customer: customer || '',
      program: program || '',
      batchNo: batchNo || '',
    });
  }, []);

  const closeVnc = useCallback(() => {
    setTarget(null);
  }, []);

  return (
    <VncContext.Provider value={{ openVnc, closeVnc, activeVnc: target }}>
      {children}
      {target && <VncViewerModal target={target} onClose={closeVnc} />}
    </VncContext.Provider>
  );
}

export function useVnc() {
  const ctx = useContext(VncContext);
  if (!ctx) {
    throw new Error('useVnc harus digunakan di dalam VncProvider');
  }
  return ctx;
}
