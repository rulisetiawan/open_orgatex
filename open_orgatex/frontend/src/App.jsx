import React, { Suspense, lazy } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import DefaultLayout from './layout/DefaultLayout';
import ErrorBoundary from './components/UI/ErrorBoundary';
import NotFound from './components/UI/NotFound';
import { useAuth } from './context/AuthContext';
import GlobalApiLoader from './components/UI/GlobalApiLoader';
import Login from './pages/Login';

function lazyWithRetry(importer) {
  return lazy(() =>
    importer().catch((err) => {
      const msg = String(err?.message || err || '');
      const isChunkErr =
        msg.includes('Failed to fetch dynamically imported module') ||
        msg.includes('Importing a module script failed') ||
        msg.includes('Loading chunk') ||
        err?.name === 'ChunkLoadError';
      if (isChunkErr) {
        try {
          const key = 'orgatex_chunk_reload_at';
          const last = Number(sessionStorage.getItem(key) || 0);
          if (Date.now() - last > 10000) {
            sessionStorage.setItem(key, String(Date.now()));
            window.location.reload();
            return new Promise(() => {});
          }
        } catch {
          window.location.reload();
          return new Promise(() => {});
        }
      }
      throw err;
    })
  );
}

const Dashboard = lazyWithRetry(() => import('./pages/Dashboard'));
const Machines = lazyWithRetry(() => import('./pages/Machines'));
const MachineGroups = lazyWithRetry(() => import('./pages/MachineGroups'));
const Recipes = lazyWithRetry(() => import('./pages/Recipes'));
const Programs = lazyWithRetry(() => import('./pages/Programs'));
const ProgramMatrix = lazyWithRetry(() => import('./pages/ProgramMatrix'));
const ProgramList = lazyWithRetry(() => import('./pages/ProgramList'));
const ProgramNew = lazyWithRetry(() => import('./pages/ProgramNew'));
const Formulas = lazyWithRetry(() => import('./pages/Formulas'));
const FormulaEditorPage = lazyWithRetry(() => import('./pages/FormulaEditorPage'));
const ValueFunctions = lazyWithRetry(() => import('./pages/ValueFunctions'));
const FunctionFormulas = lazyWithRetry(() => import('./pages/FunctionFormulas'));
const PlanningBoard = lazyWithRetry(() => import('./pages/Planning/PlanningBoard'));
const CalendarView = lazyWithRetry(() => import('./pages/Planning/CalendarView'));
const BatchListView = lazyWithRetry(() => import('./pages/Planning/BatchListView'));
const BatchProgramView = lazyWithRetry(() => import('./pages/Planning/BatchProgramView'));
const FtpManager = lazyWithRetry(() => import('./pages/Ftp/FtpManager'));
const FtpHealthMonitor = lazyWithRetry(() => import('./pages/Ftp/FtpHealthMonitor'));
const Logs = lazyWithRetry(() => import('./pages/Logs'));
const Alarms = lazyWithRetry(() => import('./pages/Alarms'));
const TagMapping = lazyWithRetry(() => import('./pages/TagMapping'));

function PageLoader() {
  return (
    <div className="space-y-4 animate-pulse py-4" role="status" aria-label="Memuat halaman">
      <div className="h-7 w-56 rounded-lg bg-gray-200 dark:bg-meta-4/60" />
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="h-24 rounded-xl bg-gray-200/80 dark:bg-meta-4/50" />
        ))}
      </div>
      <div className="h-64 rounded-xl bg-gray-200/70 dark:bg-meta-4/40" />
    </div>
  );
}

function RequireAuth({ children }) {
  const { isAuthenticated, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-whiten dark:bg-boxdark-2">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 rounded-full border-4 border-primary border-t-transparent animate-spin" />
          <p className="text-xs font-medium text-body dark:text-bodydark">
            Memeriksa sesi login...
          </p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return children;
}

function App() {
  return (
    <Router>
      <GlobalApiLoader />
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route
          path="/*"
          element={
            <RequireAuth>
              <DefaultLayout>
                <ErrorBoundary>
                  <Suspense fallback={<PageLoader />}>
                    <Routes>
                      <Route path="/" element={<Dashboard />} />
                      <Route path="/process-analyser" element={<Navigate to="/" replace />} />
                      <Route path="/batch-history" element={<Logs />} />
                      <Route path="/logs" element={<Navigate to="/batch-history" replace />} />
                      <Route path="/machines" element={<Machines />} />
                      <Route path="/machine-groups" element={<MachineGroups />} />
                      <Route path="/tag-mapping" element={<TagMapping />} />
                      <Route path="/recipes" element={<Recipes />} />
                      <Route path="/programs" element={<ProgramList />} />
                      <Route path="/programs/new" element={<ProgramNew />} />
                      <Route path="/programs/:programNo/edit" element={<Programs />} />
                      <Route path="/programs/:programNo/grid" element={<ProgramMatrix />} />
                      <Route path="/programs-matrix" element={<Navigate to="/programs" replace />} />
                      <Route path="/formulas" element={<Formulas />} />
                      <Route path="/formulas/new" element={<FormulaEditorPage functionOnly={false} />} />
                      <Route path="/formulas/:id/edit" element={<FormulaEditorPage functionOnly={false} />} />
                      <Route path="/functions" element={<ValueFunctions />} />
                      <Route path="/functions/new" element={<FormulaEditorPage functionOnly={true} />} />
                      <Route path="/functions/:id/edit" element={<FormulaEditorPage functionOnly={true} />} />
                      <Route path="/function-formulas" element={<FunctionFormulas />} />
                      <Route path="/function-formulas/new" element={<FormulaEditorPage functionOnly={true} />} />
                      <Route path="/function-formulas/:id/edit" element={<FormulaEditorPage functionOnly={true} />} />
                      {/* Sementara dialihkan ke /programs agar tidak bingung */}
                      <Route path="/programs-edx" element={<Navigate to="/programs" replace />} />
                      <Route path="/planning" element={<Navigate to="/planning/list" replace />} />
                      <Route path="/planning/list" element={<BatchListView />} />
                      <Route path="/planning/kanban" element={<PlanningBoard />} />
                      <Route path="/planning/calendar" element={<CalendarView />} />
                      <Route path="/planning/batch/:batchId/program" element={<BatchProgramView />} />
                      <Route path="/ftp" element={<FtpManager />} />
                      <Route path="/ftp-monitor" element={<FtpHealthMonitor />} />
                      <Route path="/alarms" element={<Alarms />} />
                      <Route path="*" element={<NotFound />} />
                    </Routes>
                  </Suspense>
                </ErrorBoundary>
              </DefaultLayout>
            </RequireAuth>
          }
        />
      </Routes>
    </Router>
  );
}

export default App;
