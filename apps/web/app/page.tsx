import { HealthStatus } from './health-status';
import { Workspace } from './workspace';

export default function Home() {
  return (
    <main className="mx-auto max-w-2xl px-4 py-16">
      <Workspace />
      <section className="mt-12">
        <h2 className="text-sm font-medium tracking-wide text-slate-500 uppercase">
          Service status
        </h2>
        <HealthStatus />
      </section>
    </main>
  );
}
