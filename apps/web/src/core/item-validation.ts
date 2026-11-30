// Portado desde apps/api (estación local). La web estática lo ejecuta en el navegador.
import type { LabelTemplate } from './label-layout';
import { describeLengths, isHex, normalizeEpc } from './epc';

export interface CheckedItem {
  fields: Record<string, string>;
  epc: string;
  /** Errores en español, sin el prefijo de línea (p. ej. "falta el EPC."). */
  errors: string[];
}

/**
 * Reglas comunes a la impresión manual y a la carga desde Excel: campos de la plantilla
 * (obligatorios y longitud) y EPC en hexadecimal con una longitud admitida.
 */
export function checkItem(template: LabelTemplate, rawFields: Record<string, unknown>, rawEpc: unknown, epcHexLengths: number[]): CheckedItem {
  const errors: string[] = [];
  const fields: Record<string, string> = {};
  for (const field of template.fields) {
    const value = typeof rawFields[field.key] === 'string' ? (rawFields[field.key] as string) : '';
    // eslint-disable-next-line no-control-regex
    const clean = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (field.required && !clean) errors.push(`falta «${field.label}».`);
    else if (clean.length > field.maxLength) errors.push(`«${field.label}» admite como máximo ${field.maxLength} caracteres (tiene ${clean.length}).`);
    fields[field.key] = clean;
  }
  const epc = normalizeEpc(rawEpc);
  if (!epc) errors.push('falta el EPC.');
  else if (!isHex(epc)) errors.push('el EPC sólo puede contener 0-9 y A-F.');
  else if (!epcHexLengths.includes(epc.length)) {
    errors.push(`el EPC tiene ${epc.length} caracteres; debe tener ${describeLengths(epcHexLengths)}.`);
  }
  return { fields, epc, errors };
}
