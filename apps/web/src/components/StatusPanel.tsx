import type { PrinterStatusView, PrinterSummary, StatusSeverity } from '../api/types';

interface Props {
  selected: PrinterSummary | null;
  status: PrinterStatusView | null;
  loading: boolean;
  onQuery: () => void;
}

const SEVERITY_LABEL: Record<StatusSeverity, string> = {
  error: 'Error',
  warning: 'Aviso',
  info: 'Estado',
};

const SEVERITY_ICON: Record<StatusSeverity, string> = {
  error: '✕',
  warning: '!',
  info: 'i',
};

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function StatusPanel({ selected, status, loading, onQuery }: Props) {
  const hasErrors = status?.statuses.some((item) => item.severity === 'error') ?? false;
  const tone = status === null ? '' : status.ready ? (hasErrors ? 'warning' : 'ok') : 'error';

  return (
    <section className="panel" aria-labelledby="status-title">
      <header className="panel__header">
        <h2 id="status-title">Estado de la impresora</h2>
        <button type="button" className="button button--primary" onClick={onQuery} disabled={!selected || loading}>
          {loading ? 'Consultando…' : 'Consultar estado'}
        </button>
      </header>

      {!selected ? (
        <p className="muted">Seleccione una impresora de la lista para consultar su estado, número de serie y firmware.</p>
      ) : (
        <p className="selection-note">
          Seleccionada: <strong>Impresora {selected.position} · {selected.label}</strong>
        </p>
      )}

      {status && (
        <div aria-live="polite">
          <p className={`status-summary status-summary--${tone}`}>
            <span aria-hidden="true" className="status-summary__icon">
              {status.ready ? '✓' : '✕'}
            </span>
            {status.summary}
          </p>

          <dl className="facts">
            <div>
              <dt>Impresora</dt>
              <dd>
                {status.position} · {status.label}
              </dd>
            </div>
            <div>
              <dt>Modelo</dt>
              <dd>{status.model ?? 'No disponible'}</dd>
            </div>
            <div>
              <dt>Número de serie</dt>
              <dd className="facts__strong">{status.serialNumber ?? 'No disponible'}</dd>
            </div>
            <div>
              <dt>Firmware</dt>
              <dd>{status.firmware ?? 'No disponible'}</dd>
            </div>
            <div>
              <dt>Conexión</dt>
              <dd>{status.port}</dd>
            </div>
            <div>
              <dt>Consultado</dt>
              <dd>
                {formatTime(status.checkedAt)} · {status.mode === 'real' ? 'impresora real' : 'simulador'}
              </dd>
            </div>
          </dl>

          {status.statuses.length > 0 && (
            <ul className="status-list">
              {status.statuses.map((item) => (
                <li key={`${item.severity}-${item.code}`} className={`status-item status-item--${item.severity}`}>
                  <span aria-hidden="true" className="status-item__icon">
                    {SEVERITY_ICON[item.severity]}
                  </span>
                  <span>
                    <strong>{SEVERITY_LABEL[item.severity]}:</strong> {item.text}
                  </span>
                  <span className="status-item__code">código {item.code}</span>
                </li>
              ))}
            </ul>
          )}

          {status.vendorDescription && (
            <details className="alert__detail">
              <summary>Descripción del fabricante</summary>
              <code>{status.vendorDescription}</code>
            </details>
          )}
        </div>
      )}
    </section>
  );
}
