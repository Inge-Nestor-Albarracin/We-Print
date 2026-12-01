import { Dstp2xAdapter } from './adapter';
import { Dstp2xClient, type Transport } from './client';
import type { PrinterMode, StationConfig } from './config';
import { fnv1a64 } from './hash';
import type { DetectedDevice, PrinterAdapter } from './printer-adapter';
import { SimulatorAdapter } from './simulator';
import { StationError } from './station-error';
import { type TranslatedStatus, translateStatusCode } from './translations';

export interface ModeView {
  mode: PrinterMode;
  serviceUrl: string;
  networkPrinters: string[];
  simulatorScenario: string;
}

export interface PrinterSummary {
  id: string;
  position: number;
  label: string;
  port: DetectedDevice['port'];
}

export interface PrinterListView {
  mode: PrinterMode;
  printers: PrinterSummary[];
  searchedAt: string;
}

export interface PrinterStatusView extends PrinterSummary {
  mode: PrinterMode;
  model: string | null;
  serialNumber: string | null;
  firmware: string | null;
  ready: boolean;
  summary: string;
  statuses: TranslatedStatus[];
  vendorDescription: string | null;
  checkedAt: string;
}

interface RegistryEntry extends PrinterSummary {
  deviceName: string;
}

/** Impresora resuelta para una operación: modo vigente, adaptador y cadena interna. */
export interface ResolvedPrinter {
  mode: PrinterMode;
  adapter: PrinterAdapter;
  deviceName: string;
  summary: PrinterSummary;
}

export type AdapterSet = Record<PrinterMode, PrinterAdapter>;

export function createAdapters(config: StationConfig, transport?: Transport): AdapterSet {
  return {
    simulator: new SimulatorAdapter(config.simulatorScenario),
    real: new Dstp2xAdapter(new Dstp2xClient(config.dstpServiceUrl, config.dstpTimeoutMs, transport), {
      emulation: config.emulation,
      dpi: config.dpi,
      printTimeoutMs: config.printTimeoutMs,
      networkPrinters: config.networkPrinters,
    }),
  };
}

/**
 * Modo de trabajo y registro de impresoras. La pantalla sólo maneja un id opaco que caduca al
 * volver a buscar o al cambiar de modo; la cadena del fabricante no sale de este módulo.
 */
export class PrintersRegistry {
  private registry = new Map<string, RegistryEntry>();

  constructor(
    private readonly config: StationConfig,
    private readonly adapters: AdapterSet,
    private mode: PrinterMode,
  ) {}

  getMode(): ModeView {
    return {
      mode: this.mode,
      serviceUrl: this.config.dstpServiceUrl,
      networkPrinters: [...this.config.networkPrinters],
      simulatorScenario: this.config.simulatorScenario,
    };
  }

  setMode(mode: unknown): ModeView {
    if (mode !== 'simulator' && mode !== 'real') {
      throw new StationError('INVALID_REQUEST', 'El modo debe ser "simulator" o "real".');
    }
    if (mode !== this.mode) {
      this.mode = mode;
      this.registry = new Map();
    }
    return this.getMode();
  }

  async list(): Promise<PrinterListView> {
    const mode = this.mode;
    const devices = await this.adapters[mode].enumerate();
    const registry = new Map<string, RegistryEntry>();
    devices.forEach((device, index) => {
      const id = fnv1a64(`${mode}:${device.deviceName}`);
      registry.set(id, { id, position: index + 1, label: device.label, port: device.port, deviceName: device.deviceName });
    });
    // Si el operario cambió de modo durante la búsqueda, el resultado ya no aplica.
    if (mode === this.mode) this.registry = registry;
    return {
      mode,
      printers: [...registry.values()].map(({ deviceName: _internal, ...summary }) => summary),
      searchedAt: new Date().toISOString(),
    };
  }

  /** Devuelve la impresora elegida por el operario en la última búsqueda del modo vigente. */
  resolve(id: unknown): ResolvedPrinter {
    const entry = typeof id === 'string' ? this.registry.get(id) : undefined;
    if (!entry) {
      throw new StationError('PRINTER_NOT_FOUND', 'La impresora seleccionada no está en la lista actual. Vuelva a buscar impresoras.');
    }
    const { deviceName, ...summary } = entry;
    return { mode: this.mode, adapter: this.adapters[this.mode], deviceName, summary };
  }

  async status(id: string): Promise<PrinterStatusView> {
    const { mode, adapter, deviceName, summary: summaryFields } = this.resolve(id);
    const info = await adapter.getInfo(deviceName);
    const statuses = [
      ...info.errorCodes.map(translateStatusCode),
      ...info.warningCodes.map(translateStatusCode),
      ...info.mainStatusCodes.map(translateStatusCode),
    ];
    const problems = statuses.filter((status) => status.severity !== 'info').map((status) => status.text);
    const summary = info.ready
      ? problems.length > 0
        ? `Lista para imprimir, con avisos: ${problems.join('; ')}`
        : 'Lista para imprimir'
      : problems.length > 0
        ? `No está lista: ${problems.join('; ')}`
        : 'No está lista: la impresora está ocupada o informa una anomalía';

    return {
      ...summaryFields,
      mode,
      model: info.model ?? null,
      serialNumber: info.serialNumber ?? null,
      firmware: info.firmware ?? null,
      ready: info.ready,
      summary,
      statuses,
      vendorDescription: info.vendorDescription ?? null,
      checkedAt: new Date().toISOString(),
    };
  }
}
