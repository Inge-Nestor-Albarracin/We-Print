// Portado desde apps/api (estación local). La web estática lo ejecuta en el navegador.
import type { DetectedDevice } from './printer-adapter';

/**
 * Interpreta la cadena de dispositivo de DSTP2x_EnumDev. Formato observado en el
 * manual y en libDSThermal.dll: "usb://MC<n>@<fabricante+modelo>$V<vid>P<pid>M..C..$<id>."
 * Si el formato cambia, se conserva la cadena completa para uso interno y se
 * muestra una etiqueta genérica.
 */
export function describeDevice(deviceName: string, index: number): DetectedDevice {
  const lower = deviceName.toLowerCase();
  const port: DetectedDevice['port'] = lower.startsWith('usb://') ? 'USB' : 'RED';
  const match = /^[a-z]+:\/\/[^@]*@([^$]+)\$/i.exec(deviceName);
  const label = match?.[1]?.trim() || `Impresora ${port} ${index + 1}`;
  return { deviceName, port, label };
}

/** El SDK separa varios dispositivos con comas. */
export function splitEnumList(enumList: unknown): string[] {
  if (typeof enumList !== 'string') return [];
  return enumList
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** "1,2,3" → [1,2,3]; ignora vacíos y valores no numéricos. */
export function parseCodeList(value: unknown): number[] {
  if (typeof value !== 'string' && typeof value !== 'number') return [];
  return String(value)
    .split(',')
    .map((item) => Number.parseInt(item.trim(), 10))
    .filter((item) => Number.isFinite(item));
}
