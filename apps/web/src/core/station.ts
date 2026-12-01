import type { Transport } from './client';
import { DEFAULT_CONFIG, type PrinterMode, type StationConfig } from './config';
import { type ExcelFile, type ImportView, parseImport, resultsWorkbook, templateWorkbook } from './excel';
import type { JobSummaryView, JobView } from './job-types';
import { JobsEngine, type PrintOffset, type TemplateView } from './jobs';
import type { CalibrationTarget, LabelPreview, PaperDirection } from './printer-adapter';
import { createAdapters, type ModeView, type PrinterListView, PrintersRegistry, type PrinterStatusView } from './printers';
import { StationError } from './station-error';
import type { StationStore } from './store';

export const MIN_MOVE_MM = 0.5;
export const MAX_MOVE_MM = 30;
/**
 * Retroceso acumulado máximo por impresora desde la última impresión, calibración o reinicio.
 * La impresora no rebobina la bobina: lo retrocedido queda suelto dentro y descoloca los tags
 * respecto a la antena RFID. El 23/11/2026 se retrocedieron 1.245 mm y dejó de leer los chips.
 */
export const MAX_BACKWARD_TOTAL_MM = 30;
const OFFSET_LIMIT_MM = 5;

const SETTING_MODE = 'mode';
const SETTING_OFFSET = 'print-offset';
const SETTING_SERVICE_URL = 'service-url';
const SETTING_NETWORK_PRINTERS = 'network-printers';
const MAX_NETWORK_PRINTERS = 10;
const DEFAULT_PRINTER_PORT = 9100;
/** IPv4 o nombre de equipo, con puerto opcional (9100 por defecto, el de la DLR-753 Pro). */
const NETWORK_PRINTER = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)(?::(\d{1,5}))?$/i;

/** Sólo se admite el propio PC: la web nunca habla con otra máquina (las impresoras de red las conecta el servicio). */
const LOOPBACK_URL = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?\/?$/i;

const formatMm = (value: number) => value.toLocaleString('es-ES', { maximumFractionDigits: 1 });

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function parseOffset(value: unknown, axis: string): number {
  const number = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.replace(',', '.')) : Number.NaN;
  if (!Number.isFinite(number) || Math.abs(number) > OFFSET_LIMIT_MM) {
    throw new StationError('INVALID_REQUEST', `El ajuste ${axis} debe ser un número entre -${OFFSET_LIMIT_MM} y ${OFFSET_LIMIT_MM} mm.`);
  }
  // Décimas de milímetro, redondeando lejos de cero (-1,25 → -1,3) y sin "-0".
  const rounded = (Math.sign(number) * Math.round(Math.abs(number) * 10)) / 10;
  return rounded === 0 ? 0 : rounded;
}

/** "192.168.1.50, impresora-2:9101" → ["192.168.1.50:9100", "impresora-2:9101"]. Lanza si algo no es válido. */
export function parseNetworkPrinters(value: unknown): string[] {
  const entries = Array.isArray(value) ? value.map(String) : typeof value === 'string' ? value.split(/[,;\s]+/) : [];
  const result: string[] = [];
  for (const raw of entries.map((entry) => entry.trim()).filter(Boolean)) {
    const match = NETWORK_PRINTER.exec(raw);
    const port = Number(match?.[2] ?? DEFAULT_PRINTER_PORT);
    const host = match?.[1]?.toLowerCase();
    const looksIpv4 = host !== undefined && /^[\d.]+$/.test(host);
    const validIpv4 = looksIpv4 && /^(\d{1,3}\.){3}\d{1,3}$/.test(host) && host.split('.').every((part) => Number(part) <= 255);
    if (!host || port < 1 || port > 65535 || (looksIpv4 && !validIpv4)) {
      throw new StationError('INVALID_REQUEST', `«${raw}» no es una dirección de impresora válida. Use IP o IP:puerto, por ejemplo 192.168.1.50:9100.`);
    }
    const ipPort = `${host}:${port}`;
    if (!result.includes(ipPort)) result.push(ipPort);
  }
  if (result.length > MAX_NETWORK_PRINTERS) {
    throw new StationError('INVALID_REQUEST', `Se admiten como máximo ${MAX_NETWORK_PRINTERS} impresoras de red.`);
  }
  return result;
}

export interface StationOptions {
  store: StationStore;
  config?: Partial<StationConfig>;
  /** Transporte HTTP hacia el servicio del fabricante (las pruebas usan uno en memoria). */
  transport?: Transport;
}

/**
 * La estación completa dentro del navegador: modo, impresoras, trabajos, ajustes y papel.
 * Expone las mismas operaciones que antes ofrecía la API local.
 */
export class Station {
  private config: StationConfig;
  private printers!: PrintersRegistry;
  private jobs!: JobsEngine;
  private offset: PrintOffset = { xMm: 0, yMm: 0 };
  private readonly backward = new Map<string, number>();
  /** Etiquetas interrumpidas que se marcaron al abrir (para avisar al operario). */
  recovered = 0;

  private constructor(private readonly options: StationOptions) {
    this.config = { ...DEFAULT_CONFIG, ...options.config };
  }

  static async open(options: StationOptions): Promise<Station> {
    const station = new Station(options);
    await station.load();
    return station;
  }

  private async load(): Promise<void> {
    const { store } = this.options;
    const serviceUrl = await store.getSetting<string>(SETTING_SERVICE_URL);
    if (serviceUrl && LOOPBACK_URL.test(serviceUrl)) this.config = { ...this.config, dstpServiceUrl: serviceUrl };
    try {
      const network = await store.getSetting<string[]>(SETTING_NETWORK_PRINTERS);
      if (network) this.config = { ...this.config, networkPrinters: parseNetworkPrinters(network) };
    } catch {
      // Un ajuste guardado inválido se ignora: la estación arranca sólo con USB.
    }
    const mode = (await store.getSetting<PrinterMode>(SETTING_MODE)) === 'real' ? 'real' : 'simulator';
    const offset = await store.getSetting<PrintOffset>(SETTING_OFFSET);
    if (offset && Number.isFinite(offset.xMm) && Number.isFinite(offset.yMm)) this.offset = { xMm: offset.xMm, yMm: offset.yMm };
    this.printers = new PrintersRegistry(this.config, createAdapters(this.config, this.options.transport), mode);
    this.jobs = new JobsEngine(
      store,
      this.printers,
      { getPrintOffset: () => ({ ...this.offset }), resetPaper: (deviceName) => this.backward.delete(deviceName) },
      this.config.epcHexLengths,
    );
    this.recovered = await this.jobs.load();
  }

  // ── Modo e impresoras ────────────────────────────────────────────────

  getMode(): ModeView {
    return this.printers.getMode();
  }

  async setMode(mode: unknown): Promise<ModeView> {
    const view = this.printers.setMode(mode);
    await this.options.store.setSetting(SETTING_MODE, view.mode);
    return view;
  }

  /**
   * Cambia la dirección del servicio del fabricante (por defecto http://127.0.0.1:9001/). Sólo se
   * admite el propio PC. Se rechaza con trabajos en curso porque se rehacen los adaptadores.
   */
  async setServiceUrl(value: unknown): Promise<ModeView> {
    const url = typeof value === 'string' ? value.trim() : '';
    const normalized = url.endsWith('/') ? url : `${url}/`;
    if (!LOOPBACK_URL.test(normalized)) {
      throw new StationError('INVALID_REQUEST', 'La dirección debe ser del propio equipo, por ejemplo http://127.0.0.1:9001/.');
    }
    this.assertIdle('la dirección del servicio');
    await this.options.store.setSetting(SETTING_SERVICE_URL, normalized);
    return this.reconfigure({ dstpServiceUrl: normalized });
  }

  /**
   * Impresoras conectadas por cable de red ("IP" o "IP:puerto", separadas por comas). El servicio
   * del fabricante sigue en este equipo y es él quien abre la conexión TCP con la impresora.
   */
  async setNetworkPrinters(value: unknown): Promise<ModeView> {
    const networkPrinters = parseNetworkPrinters(value);
    this.assertIdle('las impresoras de red');
    await this.options.store.setSetting(SETTING_NETWORK_PRINTERS, networkPrinters);
    return this.reconfigure({ networkPrinters });
  }

  private assertIdle(what: string): void {
    if (this.jobs.hasActiveJobs()) {
      throw new StationError('CONFLICT', `Hay un lote imprimiéndose. Espere a que termine o deténgalo antes de cambiar ${what}.`);
    }
  }

  /** Rehace los adaptadores con la nueva configuración; el registro de impresoras se vacía. */
  private async reconfigure(change: Partial<StationConfig>): Promise<ModeView> {
    const mode = this.printers.getMode().mode;
    this.config = { ...this.config, ...change };
    this.printers = new PrintersRegistry(this.config, createAdapters(this.config, this.options.transport), mode);
    const jobs = new JobsEngine(
      this.options.store,
      this.printers,
      { getPrintOffset: () => ({ ...this.offset }), resetPaper: (deviceName) => this.backward.delete(deviceName) },
      this.config.epcHexLengths,
    );
    await jobs.load();
    this.jobs = jobs;
    return this.printers.getMode();
  }

  listPrinters(): Promise<PrinterListView> {
    return this.printers.list();
  }

  printerStatus(id: string): Promise<PrinterStatusView> {
    return this.printers.status(id);
  }

  // ── Plantillas y trabajos ────────────────────────────────────────────

  templates(): TemplateView[] {
    return this.jobs.templates();
  }

  preview(body: unknown): Promise<LabelPreview> {
    return this.jobs.preview(body);
  }

  async createJob(body: unknown): Promise<JobView & { replayed: boolean }> {
    const { job, replayed } = await this.jobs.create(body);
    return { ...job, replayed };
  }

  getJob(id: number): JobView {
    return this.jobs.get(id);
  }

  listJobs(limit = 10): JobSummaryView[] {
    return this.jobs.list(limit);
  }

  verifyItem(jobId: number, line: number, epc: string): Promise<JobView> {
    return this.jobs.verify(jobId, line, { epc });
  }

  scanJob(jobId: number, epc: string): Promise<{ job: JobView; line: number }> {
    return this.jobs.scan(jobId, { epc });
  }

  stopJob(id: number): JobView {
    return this.jobs.stop(id);
  }

  hasActiveJobs(): boolean {
    return this.jobs.hasActiveJobs();
  }

  /** Espera a que terminen los lotes en curso (pruebas). */
  whenIdle(): Promise<void> {
    return this.jobs.whenIdle();
  }

  // ── Excel ────────────────────────────────────────────────────────────

  parseImport(file: ExcelFile, templateId: string): Promise<ImportView> {
    return parseImport(file, templateId, this.config.epcHexLengths);
  }

  importTemplate(): Promise<ExcelFile> {
    return templateWorkbook(this.config.epcHexLengths);
  }

  exportResults(jobId: number): Promise<ExcelFile> {
    return resultsWorkbook(this.jobs.exportRecord(jobId));
  }

  // ── Ajuste de posición ───────────────────────────────────────────────

  getPrintOffset(): PrintOffset {
    return { ...this.offset };
  }

  async setPrintOffset(body: unknown): Promise<PrintOffset> {
    const input = asRecord(body);
    const offset = { xMm: parseOffset(input.xMm, 'horizontal'), yMm: parseOffset(input.yMm, 'vertical') };
    await this.options.store.setSetting(SETTING_OFFSET, offset);
    this.offset = offset;
    return { ...offset };
  }

  // ── Control del papel ────────────────────────────────────────────────

  async movePaper(printerId: string, direction: unknown, distance: unknown): Promise<{ message: string }> {
    if (direction !== 'forward' && direction !== 'backward') {
      throw new StationError('INVALID_REQUEST', 'Indique si el papel debe avanzar o retroceder.');
    }
    const raw = typeof distance === 'string' ? Number(distance.replace(',', '.')) : Number(distance);
    if (!Number.isFinite(raw) || raw < MIN_MOVE_MM || raw > MAX_MOVE_MM) {
      throw new StationError('INVALID_REQUEST', `La distancia debe estar entre ${formatMm(MIN_MOVE_MM)} y ${MAX_MOVE_MM} mm.`);
    }
    const distanceMm = Math.round(raw * 10) / 10;
    const printer = this.idlePrinter(printerId);
    const already = this.backward.get(printer.deviceName) ?? 0;
    if (direction === 'backward' && already + distanceMm > MAX_BACKWARD_TOTAL_MM) {
      throw new StationError(
        'CONFLICT',
        `Ya se retrocedieron ${formatMm(already)} mm desde la última impresión o calibración; el máximo es ${MAX_BACKWARD_TOTAL_MM} mm. ` +
          'Retroceder más deja el papel suelto dentro de la impresora y descoloca los tags respecto a la antena RFID. ' +
          'Para recolocar el rollo, abra el cabezal y hágalo a mano; después calibre la etiqueta y el RFID.',
      );
    }
    await printer.adapter.movePaper(printer.deviceName, direction as PaperDirection, distanceMm);
    const next = direction === 'backward' ? already + distanceMm : Math.max(0, already - distanceMm);
    if (next > 0) this.backward.set(printer.deviceName, Math.round(next * 10) / 10);
    else this.backward.delete(printer.deviceName);
    return {
      message: `${direction === 'backward' ? 'Papel retrocedido' : 'Papel avanzado'} ${formatMm(distanceMm)} mm${printer.mode === 'simulator' ? ' (simulado)' : ''}.`,
    };
  }

  async calibrate(printerId: string, target: unknown): Promise<{ message: string }> {
    if (target !== 'label' && target !== 'rfid') {
      throw new StationError('INVALID_REQUEST', 'Indique si se calibra la etiqueta o la posición RFID.');
    }
    const printer = this.idlePrinter(printerId);
    await printer.adapter.calibrate(printer.deviceName, target as CalibrationTarget);
    this.backward.delete(printer.deviceName);
    const what = target === 'rfid' ? 'Calibración RFID terminada' : 'Calibración de la etiqueta terminada';
    return { message: `${what}${printer.mode === 'simulator' ? ' (simulada)' : ''}.` };
  }

  /** Reinicio completo de la impresora: borra lo pendiente (p. ej. una reimpresión atascada tras un VOID). */
  async restartPrinter(printerId: string): Promise<{ message: string }> {
    const printer = this.idlePrinter(printerId);
    await printer.adapter.restart(printer.deviceName);
    this.backward.delete(printer.deviceName);
    return {
      message: `Impresora reiniciada${printer.mode === 'simulator' ? ' (simulado)' : ''}. Espere unos segundos a que termine de arrancar antes de imprimir.`,
    };
  }

  private idlePrinter(id: string) {
    const printer = this.printers.resolve(id);
    if (this.jobs.isPrinterBusy(printer.deviceName)) {
      throw new StationError(
        'CONFLICT',
        'La impresora está imprimiendo un lote. Espere a que termine o deténgalo antes de mover el papel o calibrar.',
      );
    }
    return printer;
  }
}
