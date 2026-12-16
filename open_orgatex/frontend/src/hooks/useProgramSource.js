import { useEffect } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useToast } from '../context/ToastContext';
import { editorPath, errorText, loadProgram } from '../utils/programs';

/**
 * Isi editor dari draf baru (location.state.draft) atau dari program tersimpan di URL.
 * Mengembalikan onSaved: URL mengikuti nomor/mesin yang tersimpan dan draf dilupakan,
 * supaya muat ulang halaman membuka versi tersimpan. Asal halaman (tombol kembali) tetap diingat.
 */
export function useProgramSource(view, { onDraft, onLoaded }) {
  const { programNo } = useParams();
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { toast } = useToast();
  const machine = params.get('machine') || localStorage.getItem('selected_dyeing_machine') || '';
  const { draft, ...origin } = location.state || {};

  useEffect(() => {
    if (draft) {
      onDraft(structuredClone(draft));
      return undefined;
    }
    let cancelled = false;
    loadProgram(programNo, machine).then(
      (program) => !cancelled && onLoaded(program),
      (err) => {
        if (cancelled) return;
        toast.error(`Program ${programNo} gagal dibuka: ${errorText(err)}`);
        navigate('/programs', { replace: true });
      }
    );
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);

  return ({ programNo: no, machineCode }) =>
    window.history.replaceState({ ...window.history.state, usr: origin }, '', editorPath(view, no, machineCode));
}
