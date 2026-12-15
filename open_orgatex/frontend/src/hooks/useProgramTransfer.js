import { useState } from 'react';
import axios from 'axios';
import { useToast } from '../context/ToastContext';
import { cleanMachine, errorText, prgFile } from '../utils/programs';

const programDir = (m) =>
  /797/.test(m.controller_type || '') || /SC797/i.test(m.share_folder_path || '')
    ? '/Flashdisk/SC797CE/Programs'
    : '/Storage/sc777ce/Programs';

/** Unduh, kirim ke HMI, dan tarik program dari mesin. */
export function useProgramTransfer(machines) {
  const { toast, confirmTwice } = useToast();
  const [busy, setBusy] = useState(null); // 'send' | 'sync' | null

  const find = (code) => machines.find((m) => cleanMachine(m.machine_no) === cleanMachine(code));
  const target = (m) => ({
    ip_address: m.ip_address,
    ftp_port: m.ftp_port || 21,
    controller_type: m.controller_type || undefined,
  });

  const download = (no, machineCode) => {
    const link = document.createElement('a');
    link.href = `/api/programs/download/${no}?machine_code=${encodeURIComponent(cleanMachine(machineCode))}`;
    link.download = prgFile(no);
    link.click();
  };

  const send = async (no, name, machineCode) => {
    const code = cleanMachine(machineCode);
    const m = find(code);
    // Tanpa alamat terdaftar, tujuan tidak pasti: jangan pernah menebak mesin
    if (!m?.ip_address) {
      toast.error(`Mesin ${code} belum terdaftar atau belum punya alamat IP di Konfigurasi Mesin. Program tidak dikirim.`);
      return;
    }
    const file = prgFile(no);
    const dir = programDir(m);
    const approved = await confirmTwice({
      title1: `Kirim ke mesin ${code}?`,
      message1: `${file} · ${name}\n${m.ip_address}:${m.ftp_port || 21}${dir}`,
      confirmText1: 'Lanjut',
      title2: `Tulis ke HMI ${code} sekarang?`,
      message2: `Program bernomor ${no} yang sudah ada di mesin ${code} akan tertimpa.`,
      confirmText2: `Ya, kirim ke ${code}`,
    });
    if (!approved) return;
    setBusy('send');
    try {
      const res = await axios.post(`/api/programs/transfer-ftp/${no}`, {
        ...target(m),
        machine_code: code,
        target_dir: dir,
        timeout: 6.0,
      });
      toast.success(res.data?.message || `${file} terkirim ke mesin ${code}.`);
    } catch (err) {
      toast.error(`Gagal mengirim: ${errorText(err)}`);
    } finally {
      setBusy(null);
    }
  };

  const sync = async (machineCode) => {
    const code = cleanMachine(machineCode);
    const m = find(code);
    setBusy('sync');
    try {
      const res = await axios.post(`/api/programs/fetch-from-machine/${encodeURIComponent(code)}`, {
        ...(m ? target(m) : {}),
        remote_dir: m ? programDir(m) : undefined,
        timeout: 10.0,
      });
      const message = res.data?.message || `Sinkronisasi mesin ${code} selesai.`;
      if (res.data?.success) toast.success(message);
      else toast.warning(message);
    } catch (err) {
      toast.error(`Gagal sinkronisasi: ${errorText(err)}`);
    } finally {
      setBusy(null);
    }
  };

  return { busy, download, send, sync };
}
