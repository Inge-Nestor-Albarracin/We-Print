import { useState } from 'react';
import { ApiError, api } from '../api/client';
import type { ItemStatus, ItemView, JobView } from '../api/types';
import { groupEpc, normalizeEpc } from '../epc';
import { ErrorAlert } from './ErrorAlert';

interface Props {
  job: JobView;
  onChange: (job: JobView) => void;
}

type Tone = 'ok' | 'warning' | 'error' | 'neutral' | 'info';

const ITEM_TONE: Record<ItemStatus, { tone: Tone; icon: string }> = {
  pending: { tone: 'info', icon: '…' },
  sending: { tone: 'info', icon: '↻' },
  printer_verified: { tone: 'ok', icon: '✓' },
  printed_unverified: { tone: 'warning', icon: '!' },
  epc_mismatch: { tone: 'error', icon: '✕' },
  failed: { tone: 'error', icon: '✕' },
  needs_review: { tone: 'warning', icon: '?' },
  cancelled: { tone: 'neutral', icon: '–' },
};

/** A partir de este número de etiquetas se usa la vista de tabla. */
const COMPACT_FROM = 11;
const MAX_TABLE_ROWS = 300;
const VERIFIABLE: ItemStatus[] = ['printer_verified', 'printed_unverified', 'epc_mismatch', 'needs_review', 'failed'];

function formatTime(iso: string | null): string {
  return iso ? new Date(iso).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
}

function asApiError(caught: unknown): ApiError {
  return caught instanceof ApiError ? caught : new ApiError('ERROR', String(caught));
}

const itemTitle = (job: JobView, item: ItemView) =>
  item.fields.reference || item.fields.qr || (job.templateKind === 'encode' ? 'Tag' : 'Etiqueta');

function ReaderResult({ item }: { item: ItemView }) {
  if (!item.reader) return null;
  return (
    <span className={`reader__result reader__result--${item.reader.match ? 'ok' : 'error'}`}>
      <span aria-hidden="true">{item.reader.match ? '✓ ' : '✕ '}</span>
      {item.reader.match ? 'Lector: coincide' : `Lector: NO coincide (leído ${groupEpc(item.reader.epc)})`}
    </span>
  );
}

/** Lectura de un tag concreto (vista de tarjetas). */
function ReaderCheck({ jobId, item, onChange }: { jobId: number; item: ItemView; onChange: (job: JobView) => void }) {
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  if (!VERIFIABLE.includes(item.status)) return null;

  const submit = async () => {
    if (!normalizeEpc(value)) return;
    setSaving(true);
    setError(null);
    try {
      onChange(await api.verifyItem(jobId, item.line, value));
      setValue('');
    } catch (caught) {
      setError(asApiError(caught));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="reader">
      {item.reader && (
        <p>
          <ReaderResult item={item} />
          <span className="muted small"> · {formatTime(item.reader.verifiedAt)}</span>
        </p>
      )}
      <form
        className="reader__form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="field">
          <span className="field__label">Lectura con pistola UHF</span>
          <input
            className="mono"
            value={value}
            placeholder="Lea el tag o escriba el EPC"
            spellCheck={false}
            onChange={(event) => setValue(event.target.value)}
            aria-label={`Lectura con pistola UHF de la etiqueta ${item.line}`}
          />
        </label>
        <button type="submit" className="button button--secondary button--small" disabled={saving || !normalizeEpc(value)}>
          {saving ? 'Guardando…' : 'Verificar EPC'}
        </button>
      </form>
      {error && <ErrorAlert title="No se pudo registrar la lectura" error={error} />}
    </div>
  );
}

/** Lectura de cualquier tag del lote: la estación busca su línea por el EPC. */
function ScanCheck({ job, onChange }: Props) {
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [last, setLast] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);

  const submit = async () => {
    if (!normalizeEpc(value)) return;
    setSaving(true);
    setError(null);
    setLast(null);
    try {
      const result = await api.scanJob(job.id, value);
      onChange(result.job);
      const item = result.job.items.find((candidate) => candidate.line === result.line);
      setLast(`Línea ${result.line}${item ? ` · ${itemTitle(result.job, item)}` : ''}: coincide.`);
      setValue('');
    } catch (caught) {
      setError(asApiError(caught));
      setValue('');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="reader__form scan"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label className="field">
        <span className="field__label">Verificar con pistola UHF: lea cualquier tag del lote</span>
        <input
          className="mono"
          value={value}
          placeholder="Lea un tag"
          spellCheck={false}
          onChange={(event) => setValue(event.target.value)}
          aria-label="Lectura con pistola UHF de un tag del lote"
        />
      </label>
      <button type="submit" className="button button--secondary button--small" disabled={saving || !normalizeEpc(value)}>
        {saving ? 'Buscando…' : 'Verificar'}
      </button>
      <div className="scan__result" aria-live="polite">
        {last && (
          <span className="reader__result reader__result--ok">
            <span aria-hidden="true">✓ </span>
            {last}
          </span>
        )}
      </div>
      {error && <ErrorAlert title="Lectura no válida para este lote" error={error} />}
    </form>
  );
}

export function JobPanel({ job, onChange }: Props) {
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState<ApiError | null>(null);
  const [stopErrorTitle, setStopErrorTitle] = useState('No se pudo detener el lote');
  const [onlyIssues, setOnlyIssues] = useState(false);

  const running = job.status === 'queued' || job.status === 'processing';
  const total = job.items.length;
  const finished = job.items.filter((item) => item.status !== 'pending' && item.status !== 'sending').length;
  const verified = job.items.filter((item) => item.status === 'printer_verified').length;
  const readerOk = job.items.filter((item) => item.reader?.match).length;
  const issues = job.items.filter(
    (item) => !['printer_verified', 'pending', 'sending'].includes(item.status) || (item.reader && !item.reader.match),
  ).length;
  const compact = total >= COMPACT_FROM;

  const stop = async () => {
    setStopping(true);
    setStopError(null);
    try {
      onChange(await api.stopJob(job.id));
    } catch (caught) {
      setStopErrorTitle('No se pudo detener el lote');
      setStopError(asApiError(caught));
    } finally {
      setStopping(false);
    }
  };

  const tableItems = (onlyIssues
    ? job.items.filter((item) => !['printer_verified', 'pending', 'sending'].includes(item.status) || (item.reader && !item.reader.match))
    : job.items
  ).slice(0, MAX_TABLE_ROWS);

  return (
    <section className="panel" aria-labelledby="job-title" aria-busy={running}>
      <header className="panel__header">
        <div>
          <h2 id="job-title">
            Trabajo {job.id} · {job.statusText}
            {running && <span className="spinner" aria-hidden="true" />}
          </h2>
          <p className="muted small">
            {job.sourceName ? `Excel «${job.sourceName}»` : job.templateKind === 'encode' ? 'Solo modificar EPC' : 'Imprimir y grabar'} ·{' '}
            {job.printerLabel}
            {job.printerSerial ? ` · serie ${job.printerSerial}` : ''} · {job.mode === 'real' ? 'impresora real' : 'simulador'} ·{' '}
            {formatTime(job.createdAt)}
            {job.replayed ? ' · solicitud repetida: se muestra el trabajo ya creado' : ''}
          </p>
        </div>
        <div className="actions">
          {running && (
            <button type="button" className="button button--danger button--small" disabled={stopping || job.stopRequested} onClick={stop}>
              {job.stopRequested ? 'Deteniendo…' : 'Detener lote'}
            </button>
          )}
          <button
            type="button"
            className="button button--secondary button--small"
            onClick={() =>
              api.downloadResults(job.id).catch((caught: unknown) => {
                setStopErrorTitle('No se pudo generar el Excel de resultados');
                setStopError(asApiError(caught));
              })
            }
          >
            Descargar resultado (Excel)
          </button>
        </div>
      </header>

      <div className="progress" aria-live="polite">
        <div
          className="progress__bar"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={finished}
          aria-label="Etiquetas procesadas"
        >
          <span style={{ width: `${total ? (finished / total) * 100 : 0}%` }} />
        </div>
        <p className="job-counts">
          {finished}/{total} procesadas · {verified} verificadas por la impresora · {readerOk} con lector
          {issues > 0 ? ` · ${issues} con incidencias` : ''}
        </p>
        {job.stopRequested && running && <p className="muted small">Terminando la etiqueta en curso; las siguientes no se enviarán.</p>}
      </div>
      {stopError && <ErrorAlert title={stopErrorTitle} error={stopError} />}

      {compact && <ScanCheck job={job} onChange={onChange} />}

      {compact ? (
        <>
          <label className="checkbox">
            <input type="checkbox" checked={onlyIssues} onChange={(event) => setOnlyIssues(event.target.checked)} /> Mostrar sólo las
            etiquetas con incidencias
          </label>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Línea</th>
                  <th scope="col">Estado</th>
                  <th scope="col">EPC</th>
                  <th scope="col">QR / referencia</th>
                  <th scope="col">TID</th>
                  <th scope="col">Lector</th>
                </tr>
              </thead>
              <tbody>
                {tableItems.map((item) => {
                  const look = ITEM_TONE[item.status];
                  return (
                    <tr key={item.line} className={look.tone === 'error' ? 'table__row--error' : ''}>
                      <td>{item.line}</td>
                      <td>
                        <span className={`badge badge--${look.tone}`} title={item.message ?? undefined}>
                          <span aria-hidden="true">{look.icon}</span> {item.statusText}
                        </span>
                        {item.message && <div className="small table__message">{item.message}</div>}
                      </td>
                      <td className="mono">{groupEpc(item.expectedEpc)}</td>
                      <td className="table__wrap">{itemTitle(job, item)}</td>
                      <td className="mono small">{item.printerTid ?? '—'}</td>
                      <td>
                        <ReaderResult item={item} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {(onlyIssues ? issues : total) > MAX_TABLE_ROWS && (
            <p className="muted small">Se muestran las primeras {MAX_TABLE_ROWS}. El detalle completo está en el Excel de resultados.</p>
          )}
        </>
      ) : (
        <ol className="items">
          {job.items.map((item) => {
            const look = ITEM_TONE[item.status];
            return (
              <li key={item.line} className={`item item--${look.tone}`}>
                <div className="item__head">
                  <span className={`badge badge--${look.tone}`}>
                    <span aria-hidden="true">{look.icon}</span> {item.statusText}
                  </span>
                  <span className="item__title">
                    {item.line}. {itemTitle(job, item)}
                  </span>
                </div>
                <dl className="item__facts">
                  <div>
                    <dt>EPC esperado{item.epcSource === 'test' ? ' (de prueba)' : ''}</dt>
                    <dd className="mono">{groupEpc(item.expectedEpc)}</dd>
                  </div>
                  <div>
                    <dt>EPC leído por la impresora</dt>
                    <dd className="mono">{item.printerEpc ? groupEpc(item.printerEpc) : '—'}</dd>
                  </div>
                  <div>
                    <dt>TID del chip</dt>
                    <dd className="mono">{item.printerTid ?? '—'}</dd>
                  </div>
                </dl>
                {item.message && <p className="item__message">{item.message}</p>}
                <ReaderCheck jobId={job.id} item={item} onChange={onChange} />
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
