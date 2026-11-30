import type { PrinterSummary } from '../api/types';

interface Props {
  printers: PrinterSummary[] | null;
  selectedId: string | null;
  searching: boolean;
  onSearch: () => void;
  onSelect: (id: string) => void;
}

export function PrinterList({ printers, selectedId, searching, onSearch, onSelect }: Props) {
  return (
    <section className="panel" aria-labelledby="printers-title">
      <header className="panel__header">
        <h2 id="printers-title">Impresoras</h2>
        <button type="button" className="button button--primary" onClick={onSearch} disabled={searching}>
          {searching ? 'Buscando…' : 'Buscar impresoras'}
        </button>
      </header>

      {printers === null ? (
        <p className="muted">Pulse «Buscar impresoras» para detectar los equipos conectados por USB.</p>
      ) : printers.length === 0 ? (
        <p className="muted" role="status">
          No se detectó ninguna impresora. Compruebe que está encendida y conectada por USB, y vuelva a buscar.
        </p>
      ) : (
        <fieldset className="printer-list">
          <legend className="visually-hidden">Seleccione una impresora</legend>
          {printers.map((printer) => (
            <label key={printer.id} className={`printer-option ${printer.id === selectedId ? 'printer-option--selected' : ''}`}>
              <input
                type="radio"
                name="printer"
                value={printer.id}
                checked={printer.id === selectedId}
                onChange={() => onSelect(printer.id)}
              />
              <span className="printer-option__body">
                <span className="printer-option__title">
                  Impresora {printer.position} · {printer.label}
                </span>
                <span className="printer-option__meta">Conexión {printer.port}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
    </section>
  );
}
