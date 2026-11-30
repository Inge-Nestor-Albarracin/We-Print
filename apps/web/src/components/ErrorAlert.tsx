import type { ApiError } from '../api/client';

interface Props {
  title: string;
  error: ApiError;
}

/** Mensaje de error en español; el detalle técnico queda plegado para soporte. */
export function ErrorAlert({ title, error }: Props) {
  return (
    <div className="alert alert--error" role="alert">
      <p className="alert__title">
        <span aria-hidden="true">✕ </span>
        {title}
      </p>
      <p>{error.message}</p>
      {(error.detail || error.code) && (
        <details className="alert__detail">
          <summary>Detalle técnico</summary>
          <code>
            {error.code}
            {error.detail ? ` · ${error.detail}` : ''}
          </code>
        </details>
      )}
    </div>
  );
}
