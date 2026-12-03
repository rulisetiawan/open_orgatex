import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import api, { getApiErrorMessage } from '../services/api';
import { useToast } from '../context/ToastContext';
import FormulaEditorModal from '../components/Formulas/FormulaEditorModal';

export default function FormulaEditorPage({ functionOnly = false }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { toast } = useToast();

  const routeState = location.state || {};
  const effectiveFunctionOnly =
    routeState.functionOnly !== undefined ? Boolean(routeState.functionOnly) : Boolean(functionOnly);
  const backPath = routeState.backPath || (effectiveFunctionOnly ? '/function-formulas' : '/formulas');

  const [machineGroups, setMachineGroups] = useState(routeState.machineGroups || []);
  const [initialFormula, setInitialFormula] = useState(routeState.initialFormula || null);
  const [isEdit, setIsEdit] = useState(
    routeState.isEdit !== undefined ? Boolean(routeState.isEdit) : Boolean(id)
  );
  const [loading, setLoading] = useState(() => Boolean(id && !routeState.initialFormula) || !(routeState.machineGroups?.length));
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    let active = true;
    const loadData = async () => {
      const needFormula = Boolean(id && !routeState.initialFormula);
      const needGroups = !(routeState.machineGroups?.length);
      if (!needFormula && !needGroups) {
        setLoading(false);
        return;
      }
      setLoading(true);
      setLoadError('');
      try {
        const requests = [];
        if (needGroups) requests.push(api.get('/formulas/machine-groups'));
        if (needFormula) requests.push(api.get('/formulas/'));

        const results = await Promise.all(requests);
        if (!active) return;

        let idx = 0;
        if (needGroups) {
          setMachineGroups(results[idx++]?.data?.groups || []);
        }
        if (needFormula) {
          const allFormulas = results[idx++]?.data?.formulas || [];
          const found = allFormulas.find((f) => String(f.id) === String(id));
          if (!found) {
            setLoadError(`Formula #${id} tidak ditemukan.`);
          } else {
            setInitialFormula(found);
            setIsEdit(true);
          }
        }
      } catch (err) {
        if (!active) return;
        const msg = getApiErrorMessage(err, 'Gagal memuat data editor formula.');
        setLoadError(msg);
        toast.error(msg);
      } finally {
        if (active) setLoading(false);
      }
    };

    loadData();
    return () => {
      active = false;
    };
  }, [id, routeState.initialFormula, routeState.machineGroups, toast]);

  if (loading) {
    return (
      <div className="space-y-4 animate-pulse py-4">
        <div className="h-10 w-64 rounded-lg bg-gray-200 dark:bg-meta-4/60" />
        <div className="h-[65vh] rounded-xl bg-gray-200/70 dark:bg-meta-4/40" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="p-6 rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 space-y-3">
        <div className="text-sm font-bold text-rose-700 dark:text-rose-300">{loadError}</div>
        <button
          type="button"
          onClick={() => navigate(backPath)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-white dark:bg-slate-900 border border-stroke dark:border-strokedark text-gray-700 dark:text-gray-200"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Kembali</span>
        </button>
      </div>
    );
  }

  return (
    <FormulaEditorModal
      isOpen={true}
      asPage={true}
      onClose={() => navigate(backPath)}
      initialFormula={initialFormula}
      isEdit={isEdit}
      isTemplateSeed={Boolean(routeState.isTemplateSeed)}
      functionOnly={effectiveFunctionOnly}
      machineGroups={machineGroups}
      onSaved={() => navigate(backPath)}
    />
  );
}
