import { useEffect, useState } from 'react';
import { ApiError, api } from '../api/client';
import type { PrintOffset } from '../api/types';
import { ErrorAlert } from './ErrorAlert';

const format = (value: number) => `${value > 0 ? '+' : ''}${value.toLocaleString('es-ES', { maximumFractionDigits: 1 })} mm`;

/**
 * Ajuste de posición de la estación. Corrige el desfase entre el origen de impresión y el tag
 * (en la primera prueba real el contenido salió ≈2,5 mm a la izquierda y ≈1 mm arriba).
 */
export function OffsetSettings() {
  const [saved, setSaved] = useState<PrintOffset | null>(null);
  const [x, setX] = useState('0');
  const [y, setY] = useState('0');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);

  useEffect(() => {
    api.getPrintOffset().then(
      (offset) => {
        setSaved(offset);
        setX(String(offset.xMm));
        setY(String(offset.yMm));
      },
      (caught: unknown) => setError(caught instanceof ApiError ? caught : new ApiError('ERROR', String(caught))),
    );
  }, []);

  const save = async () => {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const offset = await api.setPrintOffset({ xMm: Number(x.replace(',', '.')), yMm: Number(y.replace(',', '.')) });
      setSaved(offset);
      setX(String(offset.xMm));
      setY(String(offset.yMm));
      setMessage('Ajuste guardado. Se aplica a partir del próximo trabajo y a la vista previa.');
    } catch (caught) {
      setError(caught instanceof ApiError ? caught : new ApiError('ERROR', String(caught)));
    } finally {
      setSaving(false);
    }
  };

  return (
    <details className="panel offset">
      <summary className="offset__summary">
        <strong>Ajuste de posición de impresión</strong>
        <span className="muted small">
          {saved ? `Horizontal ${format(saved.xMm)} · vertical ${format(saved.yMm)}` : 'Cargando…'}
        </span>
      </summary>
      <p className="small">
        Si lo impreso sale desplazado respecto al tag, mida cuánto con una regla y corríjalo aquí. <strong>Horizontal</strong>: un valor
        positivo mueve el contenido a la derecha. <strong>Vertical</strong>: un valor positivo lo mueve hacia abajo. Rango de −5 a +5 mm.
        Antes, conviene calibrar la etiqueta y la posición RFID desde el panel de la impresora.
      </p>
      <form
        className="offset__form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className="field">
          <span className="field__label">Horizontal (mm)</span>
          <input type="number" inputMode="decimal" step="0.1" min="-5" max="5" value={x} onChange={(event) => setX(event.target.value)} />
        </label>
        <label className="field">
          <span className="field__label">Vertical (mm)</span>
          <input type="number" inputMode="decimal" step="0.1" min="-5" max="5" value={y} onChange={(event) => setY(event.target.value)} />
        </label>
        <button type="submit" className="button button--primary" disabled={saving}>
          {saving ? 'Guardando…' : 'Guardar ajuste'}
        </button>
      </form>
      {message && (
        <p className="ok-text small" role="status">
          ✓ {message}
        </p>
      )}
      {error && <ErrorAlert title="No se pudo guardar el ajuste" error={error} />}
    </details>
  );
}
