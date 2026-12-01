/** Configuración fija de la estación web (antes venía de variables de entorno de la API local). */
export type PrinterMode = 'simulator' | 'real';
export type SimulatorScenario = 'normal' | 'no-printers' | 'service-down';
export type PrinterEmulation = 'zpl' | 'tspl';
export type PrinterDpi = 203 | 300 | 600;

export interface StationConfig {
  /** Dirección del servicio del fabricante en el PC del operario (coincide con ServerCfg.ini). */
  dstpServiceUrl: string;
  /** Impresoras conectadas por cable de red, como "IP:puerto" (puerto 9100 por defecto). */
  networkPrinters: string[];
  dstpTimeoutMs: number;
  simulatorScenario: SimulatorScenario;
  /** Emulación configurada en la impresora (la DLR-753Pro-300Z usa ZPL). */
  emulation: PrinterEmulation;
  dpi: PrinterDpi;
  /** Longitudes de EPC admitidas, en caracteres hexadecimales (24 = 96 bits). */
  epcHexLengths: number[];
  /** Tiempo máximo que la impresora puede tardar en imprimir y grabar una etiqueta. */
  printTimeoutMs: number;
}

export const DEFAULT_SERVICE_URL = 'http://127.0.0.1:9001/';

export const DEFAULT_CONFIG: StationConfig = {
  dstpServiceUrl: DEFAULT_SERVICE_URL,
  networkPrinters: [],
  dstpTimeoutMs: 10000,
  simulatorScenario: 'normal',
  emulation: 'zpl',
  dpi: 300,
  epcHexLengths: [24],
  printTimeoutMs: 30000,
};
