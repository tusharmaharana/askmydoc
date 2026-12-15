import { PageLayout } from '../ui/page-layout';
import { FEATURES } from './features';

const GROUPS = ['Soon', 'Later'] as const;

export default function ComingPage() {
  return (
    <PageLayout
      header={
        <>
          <h1 className="font-serif text-2xl font-semibold">What's coming</h1>
          <p className="mt-1 text-sm text-muted">
            Features we're planning. Nothing here works yet.
          </p>
        </>
      }
    >
      <div className="max-w-3xl space-y-8 px-8 py-6">
        {GROUPS.map((group) => (
          <section key={group} aria-labelledby={`coming-${group}`}>
            <h2 id={`coming-${group}`} className="text-lg font-semibold text-ink">
              {group}
            </h2>
            <ul className="mt-3 divide-y divide-rule rounded-lg border border-rule bg-sheet">
              {FEATURES.filter((feature) => feature.group === group).map((feature) => (
                <li key={feature.title} className="p-4">
                  <h3 className="font-serif text-base font-semibold text-ink">{feature.title}</h3>
                  <p className="mt-1 font-serif text-muted">{feature.description}</p>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </PageLayout>
  );
}
