import { useRef, useState } from 'react';
import { ApiError, api } from '../api/client';
import type { ImportView, JobView, LabelPreview, PrinterMode, PrinterSummary, TemplateView } from '../api/types';
import { groupEpc } from '../epc';
import { ErrorAlert } from './ErrorAlert';

interface Props {
  template: TemplateView | null;
  printer: PrinterSummary | null;
  mode: PrinterMode | null;
  busy: boolean;
  onJobCreated: (job: JobView) => void;
}

const MAX_SHOWN = 200;

function asApiError(error: unknown): ApiError {
  return error instanceof ApiError ? error : new ApiError('ERROR', 'Se produjo un error inesperado en la pantalla.', String(error));
}

/**
 * Carga masiva: el operario sube un Excel con EPC + QR (+ Referencia), revisa la validación
 * fila a fila y lanza un único trabajo con todas las filas.
 */
export function BulkImport({ template, printer, mode, busy, onJobCreated }: Props) {
  const [result, setResult] = useState<ImportView | null>(null);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [preview, setPreview] = useState<LabelPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [errorTitle, setErrorTitle] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLDialogElement>(null);
  /** Una clave por archivo validado: reintentar el envío no crea un segundo lote. */
  const keyRef = useRef('');

  const showError = (title: string, caught: unknown) => {
    setErrorTitle(title);
    setError(asApiError(caught));
  };

  const load = async (file: File | undefined) => {
    if (!file || !template) return;
    setParsing(true);
    setError(null);
    setResult(null);
    setPreview(null);
    try {
      const parsed = await api.parseImport(file, template.id);
      keyRef.current = crypto.randomUUID();
      setResult(parsed);
      setOnlyErrors(parsed.invalid > 0);
    } catch (caught) {
      showError('No se pudo cargar el archivo', caught);
    } finally {
      setParsing(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const doPreview = async () => {
    const first = result?.rows[0];
    if (!printer || !template || !first) return;
    setPreviewing(true);
    setError(null);
    try {
      setPreview(await api.preview({ printerId: printer.id, templateId: template.id, fields: first.fields, epc: first.epc }));
    } catch (caught) {
      showError('No se pudo generar la vista previa', caught);
    } finally {
      setPreviewing(false);
    }
  };

  const submit = async () => {
    if (!printer || !template || !result || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const job = await api.createJob({
        idempotencyKey: keyRef.current,
        printerId: printer.id,
        templateId: template.id,
        sourceName: result.fileName,
        items: result.rows.map((row) => ({ fields: row.fields, epc: row.epc, epcSource: 'import' as const })),
      });
      onJobCreated(job);
      setResult(null);
      setPreview(null);
    } catch (caught) {
      showError('No se pudo enviar el lote', caught);
    } finally {
      setSubmitting(false);
    }
  };

  const disabledReason = !printer
    ? 'Seleccione una impresora en la lista.'
    : !template
      ? 'Cargando la plantilla…'
      : busy
        ? 'Espere a que termine el trabajo en curso.'
        : null;
  const ready = !!result && result.invalid === 0 && !disabledReason;
  const shown = (onlyErrors && result ? result.rows.filter((row) => row.errors.length > 0) : (result?.rows ?? [])).slice(0, MAX_SHOWN);
  const hasReference = result?.rows.some((row) => row.fields.reference) ?? false;

  return (
    <div className="stack">
      <header className="panel__header">
        <div>
          <h2 id="print-title">Carga masiva desde Excel</h2>
          <p className="muted small">{template ? `${template.name} · una fila por tag` : 'Cargando plantilla…'}</p>
        </div>
        <button
          type="button"
          className="button button--secondary button--small"
          onClick={() => api.downloadImportTemplate().catch((caught: unknown) => showError('No se pudo generar la plantilla', caught))}
        >
          Descargar plantilla Excel
        </button>
      </header>

      <p className="note">
        El Excel debe tener las columnas <strong>EPC</strong> (el EPC nuevo, {template?.epcHexLengths.join(' o ') ?? 24} caracteres hex; puede
        repetirse), <strong>QR</strong> (el texto o URL del código, máximo{' '}
        {template?.fields.find((field) => field.key === 'qr')?.maxLength ?? 60} caracteres) y, si quiere, <strong>Referencia</strong> (sólo
        para el registro). En cada tag del rollo se imprime <strong>solo el QR</strong>, centrado, y se graba el EPC en el chip.
      </p>

      {disabledReason && <p className="muted">{disabledReason}</p>}

      <label className="file-drop">
        <input
          ref={fileRef}
          type="file"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          disabled={parsing || !template}
          onChange={(event) => void load(event.target.files?.[0])}
        />
        <span className="file-drop__text">{parsing ? 'Leyendo y validando el archivo…' : 'Elegir archivo Excel (.xlsx)'}</span>
      </label>

      {result && (
        <>
          <div className={`import-summary ${result.invalid > 0 ? 'import-summary--error' : 'import-summary--ok'}`} role="status">
            <strong>{result.fileName}</strong> · hoja «{result.sheetName}» · {result.total} filas:{' '}
            {result.invalid > 0 ? (
              <>
                <span aria-hidden="true">✕ </span>
                {result.invalid} con errores y {result.valid} correctas. Corrija el archivo y vuelva a cargarlo.
              </>
            ) : (
              <>
                <span aria-hidden="true">✓ </span>todas correctas.
              </>
            )}
          </div>

          {result.invalid > 0 && (
            <label className="checkbox">
              <input type="checkbox" checked={onlyErrors} onChange={(event) => setOnlyErrors(event.target.checked)} /> Mostrar sólo las filas con errores
            </label>
          )}

          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Fila</th>
                  <th scope="col">EPC</th>
                  <th scope="col">QR</th>
                  {hasReference && <th scope="col">Referencia</th>}
                  <th scope="col">Validación</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((row) => (
                  <tr key={row.rowNumber} className={row.errors.length > 0 ? 'table__row--error' : ''}>
                    <td>{row.rowNumber}</td>
                    <td className="mono">{row.epc ? groupEpc(row.epc) : '—'}</td>
                    <td className="table__wrap">{row.fields.qr || '—'}</td>
                    {hasReference && <td>{row.fields.reference || ''}</td>}
                    <td>
                      {row.errors.length === 0 ? (
                        <span className="ok-text">✓ Correcta</span>
                      ) : (
                        <ul className="error-list">
                          {row.errors.map((message) => (
                            <li key={message}>{message}</li>
                          ))}
                        </ul>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {(onlyErrors ? result.invalid : result.total) > MAX_SHOWN && (
            <p className="muted small">Se muestran las primeras {MAX_SHOWN} filas.</p>
          )}

          <div className="actions">
            <span className="actions__spacer" />
            <button type="button" className="button button--secondary" disabled={!ready || previewing} onClick={doPreview}>
              {previewing ? 'Generando…' : 'Vista previa de la fila 1'}
            </button>
            <button
              type="button"
              className="button button--primary"
              disabled={!ready || submitting}
              onClick={() => (mode === 'real' ? confirmRef.current?.showModal() : void submit())}
            >
              {submitting ? 'Enviando…' : `Imprimir y grabar ${result.total} ${result.total === 1 ? 'tag' : 'tags'}`}
            </button>
          </div>
        </>
      )}

      {preview && (
        <figure className="preview">
          <img src={`data:${preview.mimeType};base64,${preview.base64}`} alt="Vista previa de la primera fila del Excel" />
          <figcaption className="muted small">
            Vista previa de la fila {result?.rows[0]?.rowNumber} ({template?.widthMm} × {template?.heightMm} mm). No se imprimió nada.
          </figcaption>
        </figure>
      )}

      {error && <ErrorAlert title={errorTitle} error={error} />}

      <dialog ref={confirmRef} className="dialog" aria-labelledby="confirm-bulk-title">
        <form method="dialog">
          <h2 id="confirm-bulk-title">¿Imprimir y grabar {result?.total} tags?</h2>
          <p>
            Se imprimirá en <strong>{printer ? `Impresora ${printer.position} · ${printer.label}` : ''}</strong> el QR de cada fila de{' '}
            <strong>{result?.fileName}</strong> y se grabará su EPC. La impresora usará {result?.total} tags del rollo.
          </p>
          <p className="muted small">Puede detener el lote en cualquier momento; la etiqueta en curso termina y las demás no se envían.</p>
          <div className="dialog__actions">
            <button type="submit" value="cancel" className="button button--secondary">
              Cancelar
            </button>
            <button type="submit" value="confirm" className="button button--primary" onClick={() => void submit()}>
              Imprimir y grabar
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
