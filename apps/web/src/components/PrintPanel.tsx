import { useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../api/client';
import type { JobView, LabelPreview, PrinterMode, PrinterSummary, TemplateKind, TemplateView } from '../api/types';
import { groupEpc, normalizeEpc, testEpc, validateEpc } from '../epc';
import { BulkImport } from './BulkImport';
import { ErrorAlert } from './ErrorAlert';

interface Row {
  key: string;
  reference: string;
  epc: string;
  epcSource: 'manual' | 'test';
}

interface Props {
  templates: TemplateView[];
  printer: PrinterSummary | null;
  mode: PrinterMode | null;
  /** Hay un trabajo imprimiéndose: no se permite enviar otro hasta que termine. */
  busy: boolean;
  onJobCreated: (job: JobView) => void;
}

const MAX_ROWS = 20;
const newRow = (): Row => ({ key: crypto.randomUUID(), reference: '', epc: '', epcSource: 'manual' });

function asApiError(error: unknown): ApiError {
  return error instanceof ApiError ? error : new ApiError('ERROR', 'Se produjo un error inesperado en la pantalla.', String(error));
}

type Tab = TemplateKind | 'bulk';

const TABS: Array<{ kind: Tab; label: string }> = [
  { kind: 'print', label: 'Imprimir y grabar EPC' },
  { kind: 'encode', label: 'Solo modificar EPC' },
  { kind: 'bulk', label: 'Carga masiva (Excel)' },
];

const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

export function PrintPanel({ templates, printer, mode, busy, onJobCreated }: Props) {
  const [kind, setKind] = useState<Tab>('print');
  const template = templates.find((item) => item.kind === kind && !item.bulk) ?? null;
  const bulkTemplate = templates.find((item) => item.bulk) ?? null;
  const encodeOnly = kind === 'encode';
  const [rows, setRows] = useState<Row[]>([newRow()]);
  const [touched, setTouched] = useState(false);
  const [preview, setPreview] = useState<LabelPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [errorTitle, setErrorTitle] = useState('');
  const confirmRef = useRef<HTMLDialogElement>(null);

  // Una clave por contenido: reintentar el mismo envío (doble clic, red caída) no imprime dos veces;
  // cualquier cambio en las etiquetas o la impresora genera una solicitud nueva.
  const signature = JSON.stringify([printer?.id, template?.id, rows.map((row) => [row.reference.trim(), normalizeEpc(row.epc)])]);
  const keyRef = useRef({ signature: '', key: '' });
  if (keyRef.current.signature !== signature) keyRef.current = { signature, key: crypto.randomUUID() };
  const idempotencyKey = keyRef.current.key;

  const lengths = template?.epcHexLengths ?? [24];
  const field = template?.fields[0];
  const maxLength = field?.maxLength ?? 20;

  const rowErrors = rows.map((row) => ({
    reference:
      field?.required !== false && !row.reference.trim()
        ? `Falta «${field?.label ?? 'Referencia'}».`
        : row.reference.trim().length > maxLength
          ? `Máximo ${maxLength} caracteres.`
          : null,
    epc: validateEpc(row.epc, lengths),
  }));
  // Los EPC pueden repetirse (decisión de la empresa).
  const valid = rowErrors.every((item) => !item.reference && !item.epc);

  useEffect(() => setPreview(null), [rows, printer?.id, kind]);

  const update = (key: string, patch: Partial<Row>) => setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));

  const showError = (title: string, caught: unknown) => {
    setErrorTitle(title);
    setError(asApiError(caught));
  };

  const doPreview = async () => {
    if (!printer || !template) return;
    const row = rows[0]!;
    setTouched(true);
    if (rowErrors[0]?.reference || rowErrors[0]?.epc) return;
    setPreviewing(true);
    setError(null);
    try {
      setPreview(
        await api.preview({ printerId: printer.id, templateId: template.id, fields: { reference: row.reference.trim() }, epc: normalizeEpc(row.epc) }),
      );
    } catch (caught) {
      showError('No se pudo generar la vista previa', caught);
    } finally {
      setPreviewing(false);
    }
  };

  const requestPrint = () => {
    setTouched(true);
    if (!valid) return;
    if (mode === 'real') confirmRef.current?.showModal();
    else void submit();
  };

  const submit = async () => {
    if (!printer || !template || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const job = await api.createJob({
        idempotencyKey,
        printerId: printer.id,
        templateId: template.id,
        items: rows.map((row) => ({ fields: { reference: row.reference.trim() }, epc: normalizeEpc(row.epc), epcSource: row.epcSource })),
      });
      onJobCreated(job);
      setRows([newRow()]);
      setTouched(false);
    } catch (caught) {
      showError('No se pudo enviar el trabajo', caught);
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

  return (
    <section className="panel" aria-labelledby="print-title">
      <div className="tabs" role="tablist" aria-label="Tipo de operación">
        {TABS.map((tab) => (
          <button
            key={tab.kind}
            type="button"
            role="tab"
            id={`tab-${tab.kind}`}
            aria-selected={kind === tab.kind}
            aria-controls="print-tabpanel"
            className={`tabs__tab ${kind === tab.kind ? 'tabs__tab--active' : ''}`}
            disabled={submitting}
            onClick={() => {
              setKind(tab.kind);
              setError(null);
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {kind === 'bulk' ? (
        <div id="print-tabpanel" role="tabpanel" aria-labelledby="tab-bulk">
          <BulkImport template={bulkTemplate} printer={printer} mode={mode} busy={busy} onJobCreated={onJobCreated} />
        </div>
      ) : (
      <div id="print-tabpanel" role="tabpanel" aria-labelledby={`tab-${kind}`} className="stack">
      <header className="panel__header">
        <div>
          <h2 id="print-title">{encodeOnly ? 'Solo modificar EPC' : 'Imprimir y grabar EPC'}</h2>
          <p className="muted small">
            {template ? `${template.name} · EPC de ${lengths.map((length) => `${length} hex (${length * 4} bits)`).join(' o ')}` : 'Cargando plantilla…'}
          </p>
        </div>
      </header>

      {encodeOnly && (
        <p className="note">
          La impresora avanza un tag del rollo por cada línea, graba el EPC nuevo y lo lee de vuelta. No se imprime el diseño: sólo
          un punto mínimo en una esquina, porque el SDK no permite grabar sin imprimir algo.
        </p>
      )}

      {disabledReason && <p className="muted">{disabledReason}</p>}

      <ol className="rows">
        {rows.map((row, index) => {
          const errors = rowErrors[index]!;
          const epc = normalizeEpc(row.epc);
          return (
            <li key={row.key} className="row">
              <span className="row__line" aria-hidden="true">
                {index + 1}
              </span>
              <label className="field">
                <span className="field__label">{field?.label ?? 'Referencia'}</span>
                <input
                  value={row.reference}
                  maxLength={maxLength + 10}
                  onChange={(event) => update(row.key, { reference: event.target.value })}
                  aria-invalid={touched && !!errors.reference}
                  aria-label={`${field?.label ?? 'Referencia'} de la etiqueta ${index + 1}`}
                />
                {touched && errors.reference && <span className="field__error">{errors.reference}</span>}
              </label>
              <label className="field field--epc">
                <span className="field__label">EPC (hex){row.epcSource === 'test' ? ' · de prueba' : ''}</span>
                <input
                  className="mono"
                  value={row.epc}
                  spellCheck={false}
                  autoCapitalize="characters"
                  onChange={(event) => update(row.key, { epc: event.target.value, epcSource: 'manual' })}
                  aria-invalid={touched && !!errors.epc}
                  aria-label={`EPC de la etiqueta ${index + 1}`}
                />
                {touched && errors.epc && <span className="field__error">{errors.epc}</span>}
                {!errors.epc && epc && <span className="field__hint mono">{groupEpc(epc)}</span>}
              </label>
              <div className="row__actions">
                <button
                  type="button"
                  className="button button--secondary button--small"
                  onClick={() => update(row.key, { epc: testEpc(lengths[0] ?? 24), epcSource: 'test' })}
                >
                  EPC de prueba
                </button>
                {rows.length > 1 && (
                  <button
                    type="button"
                    className="button button--ghost button--small"
                    onClick={() => setRows((current) => current.filter((item) => item.key !== row.key))}
                    aria-label={`Quitar la etiqueta ${index + 1}`}
                  >
                    Quitar
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ol>

      <div className="actions">
        <button
          type="button"
          className="button button--secondary"
          disabled={rows.length >= MAX_ROWS}
          onClick={() => setRows((current) => [...current, newRow()])}
        >
          {encodeOnly ? 'Añadir tag' : 'Añadir etiqueta'}
        </button>
        <span className="actions__spacer" />
        {!encodeOnly && (
          <button type="button" className="button button--secondary" disabled={!!disabledReason || previewing} onClick={doPreview}>
            {previewing ? 'Generando…' : 'Vista previa'}
          </button>
        )}
        <button type="button" className="button button--primary" disabled={!!disabledReason || submitting} onClick={requestPrint}>
          {submitting
            ? 'Enviando…'
            : encodeOnly
              ? `Grabar EPC en ${count(rows.length, 'tag', 'tags')}`
              : `Imprimir y grabar ${count(rows.length, 'etiqueta', 'etiquetas')}`}
        </button>
      </div>

      {preview && !encodeOnly && (
        <figure className="preview">
          <img src={`data:${preview.mimeType};base64,${preview.base64}`} alt="Vista previa de la primera etiqueta" />
          <figcaption className="muted small">
            Vista previa de la etiqueta 1 ({template?.widthMm} × {template?.heightMm} mm). No se imprimió nada.
          </figcaption>
        </figure>
      )}

      {error && <ErrorAlert title={errorTitle} error={error} />}
      </div>
      )}

      <dialog ref={confirmRef} className="dialog" aria-labelledby="confirm-print-title">
        <form method="dialog">
          <h2 id="confirm-print-title">
            {encodeOnly
              ? `¿Grabar el EPC en ${count(rows.length, 'tag', 'tags')} sin imprimir?`
              : `¿Imprimir y grabar ${count(rows.length, 'etiqueta', 'etiquetas')}?`}
          </h2>
          <p>
            {encodeOnly ? 'La impresora ' : 'Se imprimirá en '}
            <strong>{printer ? `Impresora ${printer.position} · ${printer.label}` : ''}</strong>
            {encodeOnly
              ? ` avanzará ${count(rows.length, 'tag', 'tags')} del rollo y grabará en cada uno el EPC indicado. No se imprime el diseño.`
              : ' y se grabará el EPC de cada tag.'}{' '}
            Esta acción usa tags físicos.
          </p>
          <ul className="confirm-list mono">
            {rows.map((row, index) => (
              <li key={row.key}>
                {index + 1}. {groupEpc(normalizeEpc(row.epc))}
                {row.reference.trim() ? ` · ${row.reference.trim()}` : ''}
              </li>
            ))}
          </ul>
          <div className="dialog__actions">
            <button type="submit" value="cancel" className="button button--secondary">
              Cancelar
            </button>
            <button type="submit" value="confirm" className="button button--primary" onClick={() => void submit()}>
              {encodeOnly ? 'Grabar EPC' : 'Imprimir y grabar'}
            </button>
          </div>
        </form>
      </dialog>
    </section>
  );
}
