// Portado desde apps/api (estación local). La web estática lo ejecuta en el navegador.
/**
 * Traducción al español de los códigos del SDK DSTP2x 1.3.0.0.
 * Fuentes: doc/chapters/PrtStatusCode-US.html y doc/chapters/ApiRtnCode-US.html.
 * Los códigos de retorno llegan en decimal ("25182210"); aquí se escriben en
 * hexadecimal porque el manual los agrupa por prefijo.
 */

export type StatusSeverity = 'info' | 'warning' | 'error';

export interface TranslatedStatus {
  code: number;
  severity: StatusSeverity;
  text: string;
}

const MAIN_STATUS: Record<number, string> = {
  1: 'Impresora en reposo',
  2: 'Impresora ocupada',
  3: 'Hay datos de impresión pendientes en la impresora',
  4: 'Sin datos de impresión pendientes',
  5: 'Falló la comunicación USB en modo antipulso',
  6: 'Lectura y escritura de etiqueta completadas',
  7: 'Cancelación de reintento en curso',
  8: 'Reimpresión en curso',
  9: 'Verificación automática RFID en curso',
  10: 'Instrucción RFID personalizada en curso',
  11: 'La impresora no tiene módulo RFID',
};

const WARNING_STATUS: Record<number, string> = {
  1000: 'Papel casi agotado',
};

const ERROR_STATUS: Record<number, string> = {
  2000: 'Error de posicionamiento de etiqueta o marca negra',
  2001: 'Atasco de papel',
  2002: 'Error de rasgado del papel',
  2003: 'Sin papel',
  2004: 'Error de la cuchilla',
  2005: 'Error de carga de papel',
  2006: 'Error de cinta (ribbon)',
  2007: 'Cabezal levantado',
  2008: 'Cabezal sobrecalentado',
  2009: 'Faltan datos EPC en la impresión',
  2010: 'Falló la reimpresión RFID',
  2011: 'Falló la calibración RFID',
  2012: 'La impresora informó un error RFID',
  2013: 'Impresora en pausa o fuera de línea',
  2014: 'Error del despegador',
};

export function translateStatusCode(code: number): TranslatedStatus {
  if (code >= 2000 && code <= 2999) {
    return { code, severity: 'error', text: ERROR_STATUS[code] ?? `Error de impresora no documentado (código ${code})` };
  }
  if (code >= 1000 && code <= 1999) {
    return { code, severity: 'warning', text: WARNING_STATUS[code] ?? `Aviso de impresora no documentado (código ${code})` };
  }
  return { code, severity: 'info', text: MAIN_STATUS[code] ?? `Estado de impresora no documentado (código ${code})` };
}

const SDK_CODES = new Map<number, string>([
  [0x1800001, 'Parámetro de entrada no válido'],
  [0x1804000, 'No se pudo abrir el puerto USB de la impresora. Puede estar en uso por otro programa o por la cola de impresión de Windows'],
  [0x1804002, 'Falló el envío de datos por USB'],
  [0x1804005, 'La impresora no respondió por USB'],
  [0x1804009, 'La impresora USB se desconectó'],
  [0x1808004, 'No se pudo conectar con la impresora por red'],
  [0x1808005, 'Falló el envío de datos por red'],
  [0x180800c, 'La impresora de red no respondió'],
  [0x2800004, 'No hay ninguna impresora seleccionada en el SDK'],
  [0x280000c, 'Se agotó el tiempo de espera dentro del SDK'],
  [0x280000d, 'La impresora no admite esta función'],
  [0x280000e, 'No se pudo conectar con la impresora'],
  [0x2808006, 'El SDK no pudo interpretar la petición'],
  [0x281000d, 'El campo indicado no existe en la plantilla'],
  [0x281000f, 'No se pudo descifrar la plantilla'],
  [0x2850000, 'La impresora informó un error'],
  [0x2850001, 'Falló la lectura del TID'],
  [0x2850002, 'Falló la lectura del EPC'],
  [0x2850005, 'Falló la operación de lectura RFID'],
  [0x5000001, 'No se encontró la impresora USB'],
  [0x5010001, 'La impresora ya no figura en la lista del SDK. Vuelva a buscar impresoras'],
  [0x5010004, 'No hay ninguna impresora seleccionada en el SDK'],
  [0x501000c, 'No se pudo obtener acceso exclusivo a la impresora; puede estar en uso'],
]);

const SDK_CATEGORIES = new Map<number, string>([
  [0x180, 'Error de comunicación con la impresora'],
  [0x181, 'Error de comunicación con la impresora'],
  [0x280, 'Error interno del SDK del fabricante'],
  [0x281, 'Error en los datos de impresión o en la plantilla'],
  [0x282, 'Error de complemento o de autorización del SDK'],
  [0x284, 'Error al procesar el PDF'],
  [0x285, 'Error de la impresora o de la operación RFID'],
  [0x480, 'Error del registro interno del SDK'],
  [0x481, 'Error del registro interno del SDK'],
  [0x500, 'Error de selección o de puerto de la impresora'],
  [0x501, 'Error de selección o de puerto de la impresora'],
  [0x580, 'Error al generar la imagen de la etiqueta'],
]);

/** Devuelve un mensaje en español para un `rtnCode` del SDK (cadena decimal). */
export function translateSdkCode(rtnCode: string): string {
  const code = Number.parseInt(rtnCode, 10);
  if (!Number.isFinite(code)) {
    return `El SDK del fabricante devolvió un error (código ${rtnCode})`;
  }
  const text = SDK_CODES.get(code) ?? SDK_CATEGORIES.get(code >>> 16) ?? 'El SDK del fabricante devolvió un error';
  return `${text} (código ${rtnCode})`;
}
