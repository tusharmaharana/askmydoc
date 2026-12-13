'use client';

import type { HealthResponse, Reachability } from '@askmydoc/shared';
import { useEffect, useState } from 'react';

type State = { kind: 'loading' } | { kind: 'error' } | { kind: 'ok'; health: HealthResponse };

function Indicator({ label, value }: { label: string; value: Reachability }) {
  const colour = value === 'up' ? 'bg-emerald-500' : 'bg-rose-500';
  return (
    <li className="flex items-center justify-between py-2">
      <span>{label}</span>
      <span className="flex items-center gap-2 font-mono text-sm">
        <span className={`h-2 w-2 rounded-full ${colour}`} aria-hidden />
        {value}
      </span>
    </li>
  );
}

export function HealthStatus() {
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    fetch('/api/health')
      .then((res) => (res.ok ? (res.json() as Promise<HealthResponse>) : Promise.reject()))
      .then((health) => setState({ kind: 'ok', health }))
      .catch(() => setState({ kind: 'error' }));
  }, []);

  if (state.kind === 'loading') return <p className="mt-3 text-slate-500">Checking…</p>;
  if (state.kind === 'error') {
    return <p className="mt-3 text-rose-600">The API is not reachable. Is it running?</p>;
  }
  const { health } = state;
  return (
    <ul className="mt-3 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white px-4">
      <Indicator label="Database" value={health.db} />
      <Indicator label={`Models (${health.provider})`} value={health.models} />
    </ul>
  );
}
