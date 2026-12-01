import { useRef, useState } from 'react';
import type { ModeView, PrinterMode } from '../api/types';

interface Props {
  mode: ModeView | null;
  busy: boolean;
  onChange: (mode: PrinterMode) => void;
  onConnectionChange: (url: string, networkPrinters: string) => void;
}

/**
 * El simulador es el modo por defecto. Pasar a impresoras reales pide una
 * confirmación explícita del operario.
 */
export function ModeBar({ mode, busy, onChange, onConnectionChange }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const urlDialogRef = useRef<HTMLDialogElement>(null);
  const [url, setUrl] = useState('');
  const [network, setNetwork] = useState('');
  const isReal = mode?.mode === 'real';

  return (
    <section className={`mode-bar ${isReal ? 'mode-bar--real' : 'mode-bar--sim'}`} aria-label="Modo de trabajo">
      <div className="mode-bar__state">
        <span className="mode-bar__badge">{isReal ? 'Impresoras reales' : 'Simulador'}</span>
        <span className="mode-bar__hint">
          {mode === null
            ? 'Consultando el modo de trabajo…'
            : isReal
              ? `Las operaciones se envían al servicio DSTP2x en ${mode.serviceUrl}${
                  mode.networkPrinters.length > 0 ? ` · impresoras de red: ${mode.networkPrinters.join(', ')}` : ''
                }.`
              : 'Ninguna operación llega a una impresora física.'}
        </span>
      </div>
      {mode !== null &&
        (isReal ? (
          <div className="actions">
            <button
              type="button"
              className="button button--secondary button--small"
              disabled={busy}
              onClick={() => {
                setUrl(mode.serviceUrl);
                setNetwork(mode.networkPrinters.join(', '));
                urlDialogRef.current?.showModal();
              }}
            >
              Conexión…
            </button>
            <button type="button" className="button button--secondary" disabled={busy} onClick={() => onChange('simulator')}>
              Volver al simulador
            </button>
          </div>
        ) : (
          <button type="button" className="button button--secondary" disabled={busy} onClick={() => dialogRef.current?.showModal()}>
            Usar impresoras reales…
          </button>
        ))}

      <dialog ref={dialogRef} className="dialog" aria-labelledby="dialog-real-title">
        <form method="dialog">
          <h2 id="dialog-real-title">¿Trabajar con las impresoras reales?</h2>
          <p>
            La estación se comunicará con las impresoras conectadas a este equipo mediante el servicio del fabricante
            {mode ? ` (${mode.serviceUrl})` : ''}.
          </p>
          <p>Antes de continuar, cierre los programas de demostración y el editor de etiquetas: el SDK necesita uso exclusivo de la impresora.</p>
          <div className="dialog__actions">
            <button type="submit" value="cancel" className="button button--secondary">
              Cancelar
            </button>
            <button
              type="submit"
              value="confirm"
              className="button button--primary"
              onClick={() => onChange('real')}
            >
              Usar impresoras reales
            </button>
          </div>
        </form>
      </dialog>
      <dialog ref={urlDialogRef} className="dialog" aria-labelledby="dialog-url-title">
        <form
          method="dialog"
          onSubmit={(event) => {
            const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
            if (submitter?.value === 'confirm') onConnectionChange(url, network);
          }}
        >
          <h2 id="dialog-url-title">Conexión con las impresoras</h2>
          <p>
            Debe coincidir con <code>Http_ListenPort</code> del archivo <code>ServerCfg.ini</code> de DSTP2xWebPrtServer. Sólo se admite este
            mismo equipo (127.0.0.1 o localhost).
          </p>
          <label className="field">
            <span className="field__label">Dirección</span>
            <input value={url} onChange={(event) => setUrl(event.target.value)} spellCheck={false} placeholder="http://127.0.0.1:9001/" />
          </label>
          <p>
            Impresoras conectadas por cable de red: su IP (la de la página de autoprueba) y, si no es 9100, el puerto. Varias, separadas
            por comas. Las conectadas por USB se buscan solas.
          </p>
          <label className="field">
            <span className="field__label">Impresoras de red</span>
            <input
              value={network}
              onChange={(event) => setNetwork(event.target.value)}
              spellCheck={false}
              inputMode="url"
              placeholder="192.168.1.50 o 192.168.1.50:9100"
            />
          </label>
          <div className="dialog__actions">
            <button type="submit" value="cancel" className="button button--secondary">
              Cancelar
            </button>
            <button type="submit" value="confirm" className="button button--primary">
              Guardar
            </button>
          </div>
        </form>
      </dialog>
    </section>
  );
}
