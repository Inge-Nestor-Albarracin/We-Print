import { isAbsolute, join } from 'node:path';

export type PrinterMode = 'simulator' | 'real';
export type SimulatorScenario = 'normal' | 'no-printers' | 'service-down';
export type PrinterEmulation = 'zpl' | 'tspl';
export type PrinterDpi = 203 | 300 | 600;

export interface StationConfig {
  host: string;
  port: number;
  initialMode: PrinterMode;
  dstpServiceUrl: string;
  dstpTimeoutMs: number;
  simulatorScenario: SimulatorScenario;
  /** Ruta del archivo SQLite, o ":memory:" para pruebas. */
  dbPath: string;
  /** Emulación configurada en la impresora (la DLR-753Pro-300Z de la estación usa ZPL). */
  emulation: PrinterEmulation;
  dpi: PrinterDpi;
  /** Longitudes de EPC admitidas, en caracteres hexadecimales (24 = 96 bits). */
  epcHexLengths: number[];
  /** Tiempo máximo que la impresora puede tardar en imprimir y grabar una etiqueta. */
  printTimeoutMs: number;
}

export const STATION_CONFIG = Symbol('STATION_CONFIG');

function parseMode(value: string | undefined): PrinterMode {
  return value === 'real' ? 'real' : 'simulator';
}

function parseScenario(value: string | undefined): SimulatorScenario {
  return value === 'no-printers' || value === 'service-down' ? value : 'normal';
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseDpi(value: string | undefined): PrinterDpi {
  const dpi = Number.parseInt(value ?? '', 10);
  return dpi === 203 || dpi === 600 ? dpi : 300;
}

function parseHexLengths(value: string | undefined): number[] {
  const lengths = (value ?? '24')
    .split(',')
    .map((item) => Number.parseInt(item.trim(), 10))
    // El SDK exige múltiplos de 4 caracteres hex; 128 bits (32 hex) es el máximo del Monza R6-P.
    .filter((item) => Number.isFinite(item) && item > 0 && item % 4 === 0 && item <= 32);
  return lengths.length > 0 ? [...new Set(lengths)].sort((a, b) => a - b) : [24];
}

function resolveDbPath(value: string | undefined): string {
  if (value === ':memory:') return value;
  const path = value || join('data', 'estacion.db');
  return isAbsolute(path) ? path : join(process.cwd(), path);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): StationConfig {
  return {
    // Nombres propios (no HOST/PORT) para no heredar variables genéricas de otras herramientas.
    host: env.API_HOST || '127.0.0.1',
    port: parsePositiveInt(env.API_PORT, 4100),
    initialMode: parseMode(env.PRINTER_MODE),
    dstpServiceUrl: env.DSTP_SERVICE_URL || 'http://127.0.0.1:9001/',
    dstpTimeoutMs: parsePositiveInt(env.DSTP_TIMEOUT_MS, 10000),
    simulatorScenario: parseScenario(env.SIMULATOR_SCENARIO),
    dbPath: resolveDbPath(env.DB_PATH),
    emulation: env.PRINTER_EMULATION === 'tspl' ? 'tspl' : 'zpl',
    dpi: parseDpi(env.PRINTER_DPI),
    epcHexLengths: parseHexLengths(env.EPC_HEX_LENGTHS),
    printTimeoutMs: parsePositiveInt(env.PRINT_TIMEOUT_MS, 30000),
  };
}
