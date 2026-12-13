import { HealthStatus } from './health-status';

export default function Home() {
  return (
    <main className="mx-auto max-w-xl px-4 py-16">
      <h1 className="text-3xl font-semibold">AskMyDoc</h1>
      <p className="mt-2 text-slate-600">Ask questions about your own documents.</p>
      <section className="mt-10">
        <h2 className="text-sm font-medium tracking-wide text-slate-500 uppercase">
          Service status
        </h2>
        <HealthStatus />
      </section>
    </main>
  );
}
