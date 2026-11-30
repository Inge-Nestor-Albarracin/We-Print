import type { JobSummaryView } from '../api/types';

interface Props {
  jobs: JobSummaryView[];
  currentId: number | null;
  onOpen: (id: number) => void;
}

export function RecentJobs({ jobs, currentId, onOpen }: Props) {
  if (jobs.length === 0) return null;
  return (
    <section className="panel" aria-labelledby="recent-title">
      <h2 id="recent-title">Trabajos recientes</h2>
      <ul className="recent">
        {jobs.map((job) => (
          <li key={job.id}>
            <button
              type="button"
              className={`recent__item ${job.id === currentId ? 'recent__item--current' : ''}`}
              onClick={() => onOpen(job.id)}
            >
              <span className="recent__title">
                Trabajo {job.id} · {job.templateKind === 'encode' ? 'solo EPC' : 'impresión'} · {job.statusText}
              </span>
              <span className="muted small">
                {job.verified}/{job.total} verificadas · {job.mode === 'real' ? 'real' : 'simulador'} ·{' '}
                {new Date(job.createdAt).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' })}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
