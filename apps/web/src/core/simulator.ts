// Portado desde apps/api (estación local). La web estática lo ejecuta en el navegador.
import type { SimulatorScenario } from './config';
import { StationError } from './station-error';
import type { LabelSpec } from './label-layout';
import {
  type DetectedDevice,
  type LabelPreview,
  PrintAttemptError,
  type PrinterAdapter,
  type PrinterInfo,
  type RfidPrintRequest,
  type RfidPrintResult,
} from './printer-adapter';
import { describeDevice } from './device-name';
import { fnv1a64 } from './hash';

interface SimulatedPrinter {
  deviceName: string;
  info: PrinterInfo;
}

/**
 * Dos impresoras del mismo modelo (DLR-753 Pro), como en el caso real en que sólo
 * el número de serie las distingue. La segunda simula falta de papel.
 */
const SIMULATED_PRINTERS: SimulatedPrinter[] = [
  {
    deviceName: 'usb://MC1@DASCOM DLR-753Pro$V0000P0000MC$SIM-753-0001.',
    info: {
      model: 'DLR-753Pro (simulada)',
      serialNumber: 'SIM-753-0001',
      firmware: 'SIM 1.0.0',
      ready: true,
      mainStatusCodes: [1],
      warningCodes: [],
      errorCodes: [],
      vendorDescription: 'Device is idle',
    },
  },
  {
    deviceName: 'usb://MC2@DASCOM DLR-753Pro$V0000P0000MC$SIM-753-0002.',
    info: {
      model: 'DLR-753Pro (simulada)',
      serialNumber: 'SIM-753-0002',
      firmware: 'SIM 1.0.0',
      ready: false,
      mainStatusCodes: [1],
      warningCodes: [],
      errorCodes: [2003],
      vendorDescription: 'Device is idle | | Out of paper',
    },
  },
];

const DELAY_MS = 250;
const PRINT_DELAY_MS = 700;

/**
 * Prefijos de EPC que provocan fallos en el simulador, para ensayar la pantalla:
 * BAD0… → la grabación falla (la impresora marcaría la etiqueta como VOID).
 * DEAD… → la impresora lee un EPC distinto del enviado.
 */
export const SIMULATOR_FAIL_PREFIX = 'BAD0';
export const SIMULATOR_MISMATCH_PREFIX = 'DEAD';

function escapeXml(value: string): string {
  return value.replace(/[<>&"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

export class SimulatorAdapter implements PrinterAdapter {
  readonly kind = 'simulator' as const;

  constructor(private readonly scenario: SimulatorScenario) {}

  async enumerate(): Promise<DetectedDevice[]> {
    await this.pause();
    if (this.scenario === 'no-printers') return [];
    return SIMULATED_PRINTERS.map((printer, index) => describeDevice(printer.deviceName, index));
  }

  async getInfo(deviceName: string): Promise<PrinterInfo> {
    await this.pause();
    return structuredClone(this.find(deviceName).info);
  }

  async printRfidLabel(deviceName: string, request: RfidPrintRequest): Promise<RfidPrintResult> {
    let printer: SimulatedPrinter;
    try {
      await this.pause();
      printer = this.find(deviceName);
    } catch (error) {
      throw new PrintAttemptError(false, error as StationError);
    }
    if (!printer.info.ready) {
      throw new PrintAttemptError(
        false,
        new StationError('PRINTER_NOT_READY', 'La impresora no está lista: Sin papel. No se envió la etiqueta.'),
      );
    }
    await new Promise((resolve) => setTimeout(resolve, PRINT_DELAY_MS));
    if (request.epcHex.startsWith(SIMULATOR_FAIL_PREFIX)) {
      throw new PrintAttemptError(
        true,
        new StationError('SDK_ERROR', `La impresora informó un error (código ${0x2850000}).`, 'Simulador: grabación fallida (VOID)', String(0x2850000)),
      );
    }
    const tid = `E2801190${fnv1a64(request.epcHex).toUpperCase()}`;
    const readEpc = request.epcHex.startsWith(SIMULATOR_MISMATCH_PREFIX) ? `${request.epcHex.slice(0, -4)}FFFF` : request.epcHex;
    return { printerSerial: printer.info.serialNumber, readEpc, readTid: tid, rawRfid: `TID:${tid}|EPC:${readEpc}` };
  }

  async preview(deviceName: string, label: LabelSpec): Promise<LabelPreview> {
    await this.pause();
    this.find(deviceName);
    const scale = 12;
    const parts = label.elements.map((element) => {
      const [x, y, w, h] = [element.x, element.y, element.w, element.h].map((value) => value * scale);
      if (element.kind === 'datamatrix' || element.kind === 'qr') {
        return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="url(#dm)" stroke="#000" stroke-width="2"/>`;
      }
      const size = element.fontSize * 0.3528 * scale; // puntos → mm → px
      return `<text x="${x}" y="${y! + size}" font-family="Arial" font-size="${size.toFixed(1)}" font-weight="${element.bold ? 700 : 400}">${escapeXml(element.text)}</text>`;
    });
    const width = label.widthMm * scale;
    const height = label.heightMm * scale;
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
      '<defs><pattern id="dm" width="12" height="12" patternUnits="userSpaceOnUse"><rect width="6" height="6"/><rect x="6" y="6" width="6" height="6"/></pattern></defs>' +
      `<rect width="${width}" height="${height}" fill="#fff"/>${parts.join('')}` +
      `<text x="${width - 4}" y="${height - 4}" font-family="Arial" font-size="12" text-anchor="end" fill="#b00">SIMULADA</text></svg>`;
    return { mimeType: 'image/svg+xml', base64: utf8ToBase64(svg) };
  }

  async movePaper(deviceName: string): Promise<void> {
    await this.pause();
    this.find(deviceName);
  }

  async restart(deviceName: string): Promise<void> {
    await this.pause();
    this.find(deviceName);
  }

  async calibrate(deviceName: string): Promise<void> {
    await this.pause();
    this.find(deviceName);
    await new Promise((resolve) => setTimeout(resolve, PRINT_DELAY_MS));
  }

  private find(deviceName: string): SimulatedPrinter {
    const printer = SIMULATED_PRINTERS.find((item) => item.deviceName === deviceName);
    if (!printer || this.scenario === 'no-printers') {
      throw new StationError('PRINTER_NOT_FOUND', 'La impresora seleccionada ya no está conectada. Vuelva a buscar impresoras.');
    }
    return printer;
  }

  private async pause(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, DELAY_MS));
    if (this.scenario === 'service-down') {
      throw new StationError(
        'SERVICE_UNAVAILABLE',
        'No se pudo contactar con el servicio de impresión DSTP2x. Compruebe que DSTP2xWebPrtServer.exe está en ejecución en este equipo.',
        'Simulador: escenario service-down',
      );
    }
  }
}


export function utf8ToBase64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
