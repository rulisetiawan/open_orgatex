import axios from 'axios';

let activeCount = 0;
const listeners = new Set();
let globalSetupDone = false;

function notify() {
  for (const listener of listeners) {
    try {
      listener(activeCount);
    } catch {
      // Abaikan error listener
    }
  }
}

export function getApiLoadingCount() {
  return activeCount;
}

export function subscribeApiLoading(listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function startApiLoading() {
  activeCount += 1;
  notify();
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    activeCount = Math.max(0, activeCount - 1);
    notify();
  };
}

export function attachAxiosLoading(axiosInstance) {
  if (!axiosInstance || axiosInstance.__apiLoadingAttached) return;
  axiosInstance.__apiLoadingAttached = true;

  axiosInstance.interceptors.request.use(
    (config) => {
      if (!config?.skipGlobalLoader) {
        config.__apiLoadDone = startApiLoading();
      }
      return config;
    },
    (error) => {
      error?.config?.__apiLoadDone?.();
      return Promise.reject(error);
    }
  );

  axiosInstance.interceptors.response.use(
    (response) => {
      response?.config?.__apiLoadDone?.();
      return response;
    },
    (error) => {
      error?.config?.__apiLoadDone?.();
      return Promise.reject(error);
    }
  );
}

function isApiFetchRequest(input) {
  try {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : typeof Request !== 'undefined' && input instanceof Request
            ? input.url
            : '';
    if (!rawUrl) return false;
    if (rawUrl.startsWith('/api')) return true;
    const parsed = new URL(rawUrl, window.location.origin);
    return parsed.pathname.startsWith('/api');
  } catch {
    return false;
  }
}

export function setupGlobalApiLoading() {
  if (globalSetupDone) return;
  globalSetupDone = true;

  // 1. Track default global axios instance (used by Programs, ProgramMatrix, TagMapping, etc.)
  attachAxiosLoading(axios);

  // 2. Track native window.fetch calls to /api/* (used by Dashboard, Logs, Alarms, Machines)
  if (typeof window !== 'undefined' && typeof window.fetch === 'function') {
    const originalFetch = window.fetch.bind(window);
    window.fetch = function trackedFetch(input, init) {
      if (init?.skipGlobalLoader || !isApiFetchRequest(input)) {
        return originalFetch(input, init);
      }

      const done = startApiLoading();
      try {
        const result = originalFetch(input, init);
        if (result && typeof result.finally === 'function') {
          return result.finally(done);
        }
        done();
        return result;
      } catch (err) {
        done();
        throw err;
      }
    };
  }
}
