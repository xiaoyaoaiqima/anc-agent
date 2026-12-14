'use client';

import { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { apiJson } from './api';

const AppContext = createContext(null);

export function AppProvider({ children }) {
  const [authStatus, setAuthStatus] = useState(null);
  const [authBlocked, setAuthBlocked] = useState(false);
  const [appState, setAppState] = useState(null);
  const [works, setWorks] = useState([]);
  const [referenceBooks, setReferenceBooks] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const [pendingDirection, setPendingDirection] = useState({});

  const refreshState = useCallback(async () => {
    try {
      const state = await apiJson('/state');
      setAppState(state);
      setAuthBlocked(false);
      return state;
    } catch (err) {
      if (err.status === 401) {
        setAuthBlocked(true);
        const status = await apiJson('/auth/status').catch(() => ({ enabled: true, authenticated: false }));
        setAuthStatus(status);
      }
      return null;
    }
  }, []);

  const refreshWorks = useCallback(async () => {
    try {
      const list = await apiJson('/writing/works');
      setWorks(Array.isArray(list) ? list : []);
      return list;
    } catch {
      return [];
    }
  }, []);

  const refreshReferences = useCallback(async () => {
    try {
      const refs = await apiJson('/writing/references');
      setReferenceBooks(Array.isArray(refs) ? refs : []);
      return refs;
    } catch {
      setReferenceBooks([]);
      return [];
    }
  }, []);

  const boot = useCallback(async () => {
    const status = await apiJson('/auth/status').catch(() => ({ enabled: false }));
    setAuthStatus(status);
    if (status.readOnlyDemo) {
      setAuthBlocked(true);
      setAppState(null);
      setWorks([]);
      setReferenceBooks([]);
      setLoaded(true);
      return;
    }
    const state = await refreshState();
    if (state) {
      const [list, refs] = await Promise.all([
        apiJson('/writing/works').catch(() => []),
        apiJson('/writing/references').catch(() => []),
      ]);
      setWorks(Array.isArray(list) ? list : []);
      setReferenceBooks(Array.isArray(refs) ? refs : []);
    }
    setLoaded(true);
  }, [refreshState]);

  useEffect(() => { void boot(); }, [boot]);

  const brandProject = appState?.projects?.brand;
  const allModels = brandProject?.models ?? [];
  const models = allModels.filter(m => m.available);
  const selectedModel = brandProject?.defaultModel || models[0]?.key || 'scripted';

  const setSelectedModel = useCallback(async modelKey => {
    const state = await apiJson('/projects/brand/model', 'PATCH', { model: modelKey });
    if (state?.projects?.novel) {
      const next = await apiJson('/projects/novel/model', 'PATCH', { model: modelKey }).catch(() => state);
      setAppState(next);
      return next;
    }
    setAppState(state);
    return state;
  }, []);

  return (
    <AppContext.Provider value={{
      loaded,
      authStatus,
      authBlocked,
      loginOpen,
      setLoginOpen,
      appState,
      setAppState,
      refreshState,
      boot,
      allModels,
      models,
      selectedModel,
      setSelectedModel,
      works,
      refreshWorks,
      referenceBooks,
      refreshReferences,
      pendingDirection,
      setWorkDirection: (workId, dir) => setPendingDirection(prev => ({ ...prev, [workId]: dir })),
    }}>
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
