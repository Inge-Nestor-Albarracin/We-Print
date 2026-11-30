// Portado desde apps/api (estación local). La web estática lo ejecuta en el navegador.
/** Normaliza un EPC tecleado o leído con la pistola: quita separadores y pasa a mayúsculas. */
export function normalizeEpc(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .trim()
    .replace(/^EPC\s*[:=]\s*/i, '')
    .replace(/[\s\-:.]/g, '')
    .toUpperCase();
}

export function isHex(value: string): boolean {
  return /^[0-9A-F]+$/.test(value);
}

/** Describe las longitudes admitidas: [24] → "24 caracteres hexadecimales (96 bits)". */
export function describeLengths(lengths: number[]): string {
  return lengths.map((length) => `${length} caracteres hexadecimales (${length * 4} bits)`).join(' o ');
}
