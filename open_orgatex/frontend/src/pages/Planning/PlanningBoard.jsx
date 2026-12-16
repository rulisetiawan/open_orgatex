import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, getApiErrorMessage } from '../../services/api';
import { useToast } from '../../context/ToastContext';
import Segmented from '../../components/UI/Segmented';
import ProcessBoard from '../../components/Planning/ProcessBoard';
import KanbanView from './KanbanView';

const DYEING = 'celup';

/** Papan celup terhubung ke controller; proses lain punya papan rencana sendiri. */
const PlanningBoard = () => {
  const { toast } = useToast();
  const [params, setParams] = useSearchParams();
  const [processes, setProcesses] = useState([]);

  useEffect(() => {
    api
      .get('/process-planning/processes')
      .then((res) => setProcesses(res.data))
      .catch((err) => toast.error(`Daftar proses gagal dimuat: ${getApiErrorMessage(err)}`));
  }, []);

  const current = processes.find((p) => p.key === params.get('proses'));
  const tabs = (
    <Segmented
      label="Proses"
      value={current?.key || DYEING}
      onChange={(key) => setParams(key === DYEING ? {} : { proses: key })}
      options={[{ value: DYEING, label: 'Celup' }, ...processes.map((p) => ({ value: p.key, label: p.label }))]}
    />
  );

  return current ? (
    <ProcessBoard key={current.key} process={current} processes={processes} tabs={tabs} />
  ) : (
    <KanbanView tabs={tabs} />
  );
};

export default PlanningBoard;
