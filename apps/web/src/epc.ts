/** Misma normalización que la API: quita separadores y el prefijo "EPC:", pasa a mayúsculas. */
export function normalizeEpc(value: string): string {
  return value
    .trim()
    .replace(/^EPC\s*[:=]\s*/i, '')
    .replace(/[\s\-:.]/g, '')
    .toUpperCase();
}

export function validateEpc(value: string, lengths: number[]): string | null {
  const epc = normalizeEpc(value);
  if (!epc) return 'Falta el EPC.';
  if (!/^[0-9A-F]+$/.test(epc)) return 'Sólo 0-9 y A-F.';
  if (!lengths.includes(epc.length)) return `Tiene ${epc.length} caracteres; debe tener ${lengths.join(' o ')}.`;
  return null;
}

/** EPC de prueba: prefijo 7E57 ("TEST") seguido de dígitos aleatorios. Sólo para ensayos. */
export function testEpc(length: number): string {
  const bytes = new Uint8Array(Math.ceil((length - 4) / 2));
  crypto.getRandomValues(bytes);
  const random = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `7E57${random}`.slice(0, length).toUpperCase();
}

/** "7E5700…01" → "7E57 0000 … 0001" para leerlo con comodidad. */
export function groupEpc(epc: string): string {
  return epc.match(/.{1,4}/g)?.join(' ') ?? epc;
}
