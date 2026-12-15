'use client';

import type { DocumentSummary } from '@askmydoc/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { listDocuments } from './api';

const POLL_MS = 2000;

function inProgress(documents: DocumentSummary[] | null): boolean {
  return (documents ?? []).some(
    (d) => d.latestStatus === 'pending' || d.latestStatus === 'processing',
  );
}

export function useDocuments() {
  const [documents, setDocuments] = useState<DocumentSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  // Bumped after every finished load, so the poll timer is re-armed only once a reply is in
  // and slow replies never overlap.
  const [loads, setLoads] = useState(0);
  const mounted = useRef(true);
  // A poll and a refresh after an upload can overlap; only the newest request's reply counts.
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++latest.current;
    const current = () => mounted.current && request === latest.current;
    try {
      const next = await listDocuments();
      if (!current()) return;
      setDocuments(next);
      setFailed(false);
    } catch {
      if (!current()) return;
      setFailed(true);
    }
    setLoads((n) => n + 1);
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
    };
  }, [refresh]);

  const polling = inProgress(documents);
  useEffect(() => {
    if (!polling) return;
    const timer = setTimeout(() => void refresh(), POLL_MS);
    return () => clearTimeout(timer);
  }, [polling, loads, refresh]);

  return { documents, failed, refresh };
}
