'use client';

import type { DocumentDetail } from '@askmydoc/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiRequestError, getDocument } from './api';

const POLL_MS = 2000;

function inProgress(document: DocumentDetail | null): boolean {
  return (document?.versions ?? []).some(
    (v) => v.status === 'pending' || v.status === 'processing',
  );
}

export function useDocument(id: string) {
  const [document, setDocument] = useState<DocumentDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [failed, setFailed] = useState(false);
  // Same scheme as useDocuments: the poll timer is re-armed only once a reply is in.
  const [loads, setLoads] = useState(0);
  const mounted = useRef(true);
  // A poll and a refresh after an action can overlap; only the newest request's reply counts (#73).
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++latest.current;
    const current = () => mounted.current && request === latest.current;
    try {
      const next = await getDocument(id);
      if (!current()) return;
      setDocument(next);
      setMissing(false);
      setFailed(false);
    } catch (err) {
      if (!current()) return;
      if (err instanceof ApiRequestError && err.code === 'not_found') {
        setDocument(null);
        setMissing(true);
      } else {
        setFailed(true);
      }
    }
    setLoads((n) => n + 1);
  }, [id]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
    };
  }, [refresh]);

  const polling = inProgress(document);
  useEffect(() => {
    if (!polling) return;
    const timer = setTimeout(() => void refresh(), POLL_MS);
    return () => clearTimeout(timer);
  }, [polling, loads, refresh]);

  return { document, missing, failed, refresh };
}
