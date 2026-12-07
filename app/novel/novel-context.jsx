'use client';

import { createContext, useContext, useEffect, useState, useCallback } from 'react';

export async function novelApi(path, method = 'GET', body) {
  const res = await fetch('/api' + path, {
    method,
    headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `请求失败 (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const NovelWorkbenchContext = createContext(null);

export function NovelWorkbenchProvider({ children }) {
  const [authBlocked, setAuthBlocked] = useState(false);
  const [models, setModels] = useState([]);
  const [selectedModel, setSelectedModel] = useState('scripted');
  const [works, setWorks] = useState([]);
  const [referenceBooks, setReferenceBooks] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [pendingDirection, setPendingDirection] = useState({});

  const refreshWorks = useCallback(async () => {
    try {
      const list = await novelApi('/writing/works');
      setWorks(list);
      return list;
    } catch (err) {
      if (err.status === 401) setAuthBlocked(true);
      return [];
    }
  }, []);

  const refreshReferences = useCallback(async () => {
    try {
      const refs = await novelApi('/writing/references');
      setReferenceBooks(Array.isArray(refs) ? refs : []);
    } catch {
      setReferenceBooks([]);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [state, list, refs] = await Promise.all([
          novelApi('/state'),
          novelApi('/writing/works'),
          novelApi('/writing/references').catch(() => []),
        ]);
        if (!active) return;
        const avail = (state.projects?.brand?.models ?? []).filter(m => m.available);
        setModels(avail);
        setSelectedModel(state.projects?.brand?.defaultModel || avail[0]?.key || 'scripted');
        setWorks(list);
        setReferenceBooks(Array.isArray(refs) ? refs : []);
      } catch (err) {
        if (active && err.status === 401) setAuthBlocked(true);
      } finally {
        if (active) setLoaded(true);
      }
    })();
    return () => { active = false; };
  }, []);

  return (
    <NovelWorkbenchContext.Provider value={{
      authBlocked,
      loaded,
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
    </NovelWorkbenchContext.Provider>
  );
}

export function useNovelWorkbench() {
  const ctx = useContext(NovelWorkbenchContext);
  if (!ctx) throw new Error('useNovelWorkbench must be used inside NovelWorkbenchProvider');
  return ctx;
}
