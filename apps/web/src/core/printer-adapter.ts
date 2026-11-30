// Portado desde apps/api (estación local). La web estática lo ejecuta en el navegador.
import type { StationError } from './station-error';
import type { LabelSpec } from './label-layout';

/**
 * Contrato interno entre los servicios y cada implementación (simulador o servicio DSTP2x
 * del fabricante). El navegador nunca recibe `deviceName`: sólo el identificador opaco que
 * asigna el registro de impresoras.
 */
export interface DetectedDevice {
  /** Cadena de dispositivo del fabricante (p. ej. "usb://...$...."). Uso interno. */
  deviceName: string;
  port: 'USB' | 'RED';
  /** Texto legible extraído de la cadena del fabricante, si se pudo interpretar. */
  label: string;
}

export interface PrinterInfo {
  model?: string;
  serialNumber?: string;
  firmware?: string;
  ready: boolean;
  mainStatusCodes: number[];
  warningCodes: number[];
  errorCodes: number[];
  /** Descripción del estado tal como la devuelve el fabricante (inglés). */
  vendorDescription?: string;
}

export interface RfidPrintRequest {
  label: LabelSpec;
  /** EPC en hexadecimal, en mayúsculas y sin espacios. */
  epcHex: string;
}

export interface RfidPrintResult {
  printerSerial?: string;
  /** EPC y TID leídos por la propia impresora tras grabar (hexadecimal en mayúsculas). */
  readEpc?: string;
  readTid?: string;
  rawRfid?: string;
}

export interface LabelPreview {
  mimeType: string;
  base64: string;
}

/**
 * Error durante una impresión. `sent` indica si la orden de imprimir llegó a enviarse:
 * si es false no salió nada de la impresora; si es true el resultado físico puede ser incierto.
 */
export class PrintAttemptError extends Error {
  constructor(
    readonly sent: boolean,
    readonly error: StationError,
  ) {
    super(error.message);
    this.name = 'PrintAttemptError';
  }
}

export type PaperDirection = 'forward' | 'backward';
export type CalibrationTarget = 'label' | 'rfid';

export interface PrinterAdapter {
  readonly kind: 'simulator' | 'real';
  enumerate(): Promise<DetectedDevice[]>;
  getInfo(deviceName: string): Promise<PrinterInfo>;
  /** Imprime una etiqueta y graba su EPC. Lanza PrintAttemptError si falla. */
  printRfidLabel(deviceName: string, request: RfidPrintRequest): Promise<RfidPrintResult>;
  /** Genera la imagen de la etiqueta sin imprimir. */
  preview(deviceName: string, label: LabelSpec): Promise<LabelPreview>;
  /** Avanza o retrocede el rollo los milímetros indicados (SDK: MovePaper). */
  movePaper(deviceName: string, direction: PaperDirection, distanceMm: number): Promise<void>;
  /** Calibra la posición de la etiqueta (LocateLabel) o del chip RFID (RFID_LocateLabel). */
  calibrate(deviceName: string, target: CalibrationTarget): Promise<void>;
  /** Reinicia la impresora y borra lo pendiente (SDK: RestartPrt). */
  restart(deviceName: string): Promise<void>;
}

/** "TID:E2801190...|EPC:7E57..." → { tid, epc } en mayúsculas. */
export function parseOutRfid(outRfid: unknown): { epc?: string; tid?: string } {
  if (typeof outRfid !== 'string') return {};
  const result: { epc?: string; tid?: string } = {};
  for (const part of outRfid.split('|')) {
    const index = part.indexOf(':');
    if (index < 0) continue;
    const key = part.slice(0, index).trim().toUpperCase();
    const value = part.slice(index + 1).replace(/\s+/g, '').toUpperCase();
    // Según el FAQ del SDK, una lectura fallida llega como "Error!" (hex 4572726F7221).
    if (!value || value === 'ERROR!' || value === '4572726F7221') continue;
    if (key === 'EPC') result.epc = value;
    if (key === 'TID') result.tid = value;
  }
  return result;
}
