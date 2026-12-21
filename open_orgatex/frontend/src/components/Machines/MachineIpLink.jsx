import React from 'react';
import { Monitor } from 'lucide-react';
import { useVnc } from '../../context/VncContext';

/**
 * Clickable machine IP address that launches the embedded VNC Viewer modal.
 * Calls stopPropagation so parent table rows/cards (e.g. Edit Machine) are not triggered.
 */
const MachineIpLink = ({
  ip,
  port = 5900,
  machineNo = '',
  displayName = '',
  controllerType = '',
  customer = '',
  program = '',
  batchNo = '',
  label,
  className = '',
  showIcon = true,
}) => {
  const { openVnc } = useVnc();
  const cleanIp = String(ip || '').trim();

  if (!cleanIp) {
    return <span className="font-mono text-gray-400">-</span>;
  }

  const handleClick = (e) => {
    e.stopPropagation();
    openVnc({
      host: cleanIp,
      port,
      machineNo,
      displayName,
      controllerType,
      customer,
      program,
      batchNo,
    });
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      title={`Buka VNC Viewer ke ${cleanIp}:${port}`}
      className={`group inline-flex items-center gap-1 rounded px-1 -mx-1 py-0.5 font-mono text-primary hover:bg-primary/10 hover:underline underline-offset-2 transition-colors cursor-pointer dark:text-secondary dark:hover:bg-secondary/10 ${className}`}
    >
      {showIcon && (
        <Monitor className="h-3 w-3 shrink-0 opacity-60 transition-opacity group-hover:opacity-100" />
      )}
      <span>{label ?? cleanIp}</span>
    </button>
  );
};

export default MachineIpLink;
