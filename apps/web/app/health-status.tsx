'use client';

import { HealthResponse } from '@askmydoc/shared';
import { useEffect, useState } from 'react';

function downParts(health: HealthResponse): string[] {
  const parts: string[] = [];
  if (health.db === 'down') parts.push('database');
  if (health.models === 'down') parts.push(`models (${health.provider})`);
  return parts;
}

export function HealthStatus() {
  const [down, setDown] = useState<string[]>([]);

  useEffect(() => {
    fetch('/api/health')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('health check failed'))))
      .then((body: unknown) => {
        const parsed = HealthResponse.safeParse(body);
        setDown(parsed.success ? downParts(parsed.data) : ['the API']);
      })
      .catch(() => setDown(['the API']));
  }, []);

  if (down.length === 0) return null;
  return <p className="text-caption text-sheet/80">Not reachable: {down.join(', ')}.</p>;
}
