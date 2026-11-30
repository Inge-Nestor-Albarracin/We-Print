import { useRef, useState } from 'react';
import { ApiError, api } from '../api/client';
import type { PrinterMode, PrinterSummary } from '../api/types';
import { ErrorAlert } from './ErrorAlert';

interface Props {
  printer: PrinterSummary | null;
  mode: PrinterMode | null;
  /** Hay un lote imprimiéndose: no se puede mover el papel. */
  busy: boolean;
}

type Calibration = 'label' | 'rfid' | 'restart';

const CALIBRATION_TEXT: Record<Calibration, { title: string; body: string; button: string }> = {
  restart: {
    title: '¿Reiniciar la impresora?',
    body: 'Equivale a apagarla y encenderla: borra lo que tenga pendiente, por ejemplo una reimpresión atascada después de un tag «VOID». No imprime nada. Retire antes los tags VOID que hayan salido.',
    button: 'Reiniciar impresora',
  },
  label: {
    title: '¿Calibrar la etiqueta?',
    body: 'La impresora avanzará el rollo para localizar el hueco entre tags y fijar dónde empieza cada uno. Puede sacar uno o varios tags sin imprimir.',
    button: 'Calibrar etiqueta',
  },
  rfid: {
    title: '¿Calibrar la posición RFID?',
    body: 'La impresora avanzará despacio para localizar el chip y ajustar la potencia de grabación. Puede tardar hasta un minuto y usar varios tags. Hágalo al cambiar de tipo de tag.',
    button: 'Calibrar RFID',
  },
};

/** Retroceder/avanzar el rollo y calibrar, sin abrir la impresora. */
export function PaperControls({ printer, mode, busy }: Props) {
  const [distance, setDistance] = useState('15');
  const [working, setWorking] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [pending, setPending] = useState<Calibration>('label');
  const dialogRef = useRef<HTMLDialogElement>(null);

  const disabledReason = !printer
    ? 'Seleccione una impresora en la lista.'
    : busy
      ? 'Espere a que termine el lote en curso (o deténgalo) para mover el papel.'
      : null;

  const run = async (label: string, action: () => Promise<{ message: string }>) => {
    setWorking(label);
    setError(null);
    setMessage(null);
    try {
      setMessage((await action()).message);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught : new ApiError('ERROR', String(caught)));
    } finally {
      setWorking(null);
    }
  };

  const move = (direction: 'forward' | 'backward') => {
    if (!printer) return;
    const value = Number(distance.replace(',', '.'));
    void run(direction, () => api.movePaper(printer.id, direction, value));
  };

  const askCalibration = (target: Calibration) => {
    setPending(target);
    dialogRef.current?.showModal();
  };

  const disabled = !!disabledReason || working !== null;

  return (
    <section className="panel" aria-labelledby="paper-title">
      <header className="panel__header">
        <div>
          <h2 id="paper-title">Control del papel</h2>
          <p className="muted small">
            {mode === 'real' ? 'Mueve el rollo de la impresora real.' : 'En el simulador no se mueve ninguna impresora.'}
          </p>
        </div>
      </header>

      {disabledReason && <p className="muted">{disabledReason}</p>}

      <div className="paper">
        <label className="field paper__distance">
          <span className="field__label">Distancia (mm)</span>
          <input
            type="number"
            inputMode="decimal"
            min="0.5"
            max="30"
            step="0.5"
            value={distance}
            onChange={(event) => setDistance(event.target.value)}
          />
        </label>
        <button type="button" className="button button--secondary" disabled={disabled} onClick={() => move('backward')}>
          {working === 'backward' ? 'Retrocediendo…' : 'Retroceder (hacia dentro)'}
        </button>
        <button type="button" className="button button--secondary" disabled={disabled} onClick={() => move('forward')}>
          {working === 'forward' ? 'Avanzando…' : 'Avanzar (hacia fuera)'}
        </button>
        <span className="actions__spacer" />
        <button type="button" className="button button--secondary" disabled={disabled} onClick={() => askCalibration('label')}>
          {working === 'label' ? 'Calibrando…' : 'Calibrar etiqueta'}
        </button>
        <button type="button" className="button button--secondary" disabled={disabled} onClick={() => askCalibration('rfid')}>
          {working === 'rfid' ? 'Calibrando RFID…' : 'Calibrar RFID'}
        </button>
        <button type="button" className="button button--secondary" disabled={disabled} onClick={() => askCalibration('restart')}>
          {working === 'restart' ? 'Reiniciando…' : 'Reiniciar impresora'}
        </button>
      </div>
      <p className="muted small">
        Un tag de 30 × 15 mm con su separación ocupa unos 15–18 mm. Se puede retroceder como máximo 30 mm en total hasta la siguiente
        impresión o calibración: la impresora no rebobina la bobina y lo retrocedido queda suelto dentro, descolocando los tags respecto
        a la antena RFID. Los tags que ya salieron no se recuperan retrocediendo; para recolocar el rollo, hágalo a mano con el cabezal
        abierto y después calibre la etiqueta y el RFID.
      </p>

      {message && (
        <p className="ok-text small" role="status">
          ✓ {message}
        </p>
      )}
      {error && <ErrorAlert title="No se pudo completar la operación" error={error} />}

      <dialog ref={dialogRef} className="dialog" aria-labelledby="calibration-title">
        <form method="dialog">
          <h2 id="calibration-title">{CALIBRATION_TEXT[pending].title}</h2>
          <p>{CALIBRATION_TEXT[pending].body}</p>
          <div className="dialog__actions">
            <button type="submit" value="cancel" className="button button--secondary">
              Cancelar
            </button>
            <button
              type="submit"
              value="confirm"
              className="button button--primary"
              onClick={() => {
                if (!printer) return;
                const target = pending;
                void run(target, () => (target === 'restart' ? api.restartPrinter(printer.id) : api.calibrate(printer.id, target)));
              }}
            >
              {CALIBRATION_TEXT[pending].button}
            </button>
          </div>
        </form>
      </dialog>
    </section>
  );
}
