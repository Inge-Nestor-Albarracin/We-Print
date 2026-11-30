// Portado desde apps/api/src/jobs/excel.service.ts. El archivo se lee en el navegador: no se sube a ningún servidor.
import type ExcelJSNamespace from 'exceljs';
import { checkItem } from './item-validation';
import { ITEM_STATUS_TEXT } from './job-types';
import { MAX_ITEMS_PER_JOB } from './jobs';
import { BULK_TEMPLATE, findTemplate, type LabelTemplate } from './label-layout';
import { StationError } from './station-error';
import type { JobRecord } from './store';

type ExcelJS = typeof ExcelJSNamespace;
type Worksheet = ExcelJSNamespace.Worksheet;
type Cell = ExcelJSNamespace.Cell;

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const HEADER_SEARCH_ROWS = 10;

/** Encabezados aceptados (en minúsculas y sin tildes). */
const HEADER_ALIASES: Record<string, string[]> = {
  epc: ['epc', 'epc nuevo', 'nuevo epc', 'epc a grabar', 'epc (hex)'],
  qr: ['qr', 'codigo qr', 'contenido qr', 'contenido del qr', 'texto qr', 'url', 'enlace'],
  reference: ['referencia', 'ref', 'descripcion', 'nombre'],
};

export interface ImportRowView {
  /** Fila en la hoja de Excel (1 = primera fila). */
  rowNumber: number;
  epc: string;
  fields: Record<string, string>;
  errors: string[];
}

export interface ImportView {
  fileName: string;
  sheetName: string;
  templateId: string;
  total: number;
  valid: number;
  invalid: number;
  rows: ImportRowView[];
}

export interface ExcelFile {
  fileName: string;
  data: ArrayBuffer;
}

/** exceljs pesa ≈1 MB: se carga sólo cuando se usa la carga masiva o se descarga un Excel. */
let excelModule: Promise<ExcelJS> | undefined;
function loadExcel(): Promise<ExcelJS> {
  excelModule ??= import('exceljs').then((module) => ((module as { default?: ExcelJS }).default ?? (module as unknown as ExcelJS)));
  return excelModule;
}

function normalizeHeader(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[:*]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function cellText(cell: Cell): string {
  return (cell.text ?? '').toString().trim();
}

function template(id: unknown): LabelTemplate {
  const found = typeof id === 'string' ? findTemplate(id) : BULK_TEMPLATE;
  if (!found) throw new StationError('INVALID_REQUEST', 'La plantilla indicada no existe.');
  if (found.retired) throw new StationError('INVALID_REQUEST', 'La plantilla indicada ya no se usa. Recargue la pantalla.');
  return found;
}

function findHeader(sheet: Worksheet): { headerRow: number; columns: { epc: number; qr: number; reference?: number } } {
  for (let rowNumber = 1; rowNumber <= Math.min(HEADER_SEARCH_ROWS, sheet.rowCount); rowNumber += 1) {
    const found: Record<string, number> = {};
    sheet.getRow(rowNumber).eachCell((cell, column) => {
      const name = normalizeHeader(cellText(cell));
      for (const [key, aliases] of Object.entries(HEADER_ALIASES)) {
        if (aliases.includes(name) && found[key] === undefined) found[key] = column;
      }
    });
    if (found.epc !== undefined && found.qr !== undefined) {
      return { headerRow: rowNumber, columns: { epc: found.epc, qr: found.qr, reference: found.reference } };
    }
  }
  throw new StationError(
    'INVALID_REQUEST',
    'No se encontró la fila de encabezados. La primera hoja debe tener las columnas «EPC» y «QR» (y opcionalmente «Referencia»). Descargue la plantilla para ver el formato.',
  );
}

/**
 * Carga masiva desde Excel: localiza la fila de encabezados (EPC, QR y opcionalmente
 * Referencia) y valida todas las filas con las mismas reglas que la impresión manual,
 * sin crear ningún trabajo.
 */
export async function parseImport(file: ExcelFile, templateId: unknown, epcHexLengths: number[]): Promise<ImportView> {
  const fileName = file.fileName.trim().slice(0, 200) || 'archivo.xlsx';
  const bulkTemplate = template(templateId);
  if (file.data.byteLength === 0) throw new StationError('INVALID_REQUEST', 'No se recibió ningún archivo.');
  if (file.data.byteLength > MAX_FILE_BYTES) throw new StationError('INVALID_REQUEST', 'El archivo es demasiado grande (máximo 10 MB).');

  const Excel = await loadExcel();
  const workbook = new Excel.Workbook();
  try {
    await workbook.xlsx.load(file.data as unknown as ExcelJSNamespace.Buffer);
  } catch {
    throw new StationError('INVALID_REQUEST', 'No se pudo leer el archivo. Guárdelo como libro de Excel (.xlsx) y vuelva a cargarlo.');
  }
  // Si se vuelve a cargar un Excel de resultados, se usa su hoja «No grabadas»; si no, la
  // hoja «Carga masiva» de la plantilla; y si tampoco existe, la primera hoja.
  const byName = (name: string) => workbook.worksheets.find((item) => normalizeHeader(item.name) === name);
  const sheet = byName('no grabadas') ?? byName('carga masiva') ?? workbook.worksheets[0];
  if (!sheet) throw new StationError('INVALID_REQUEST', 'El archivo no tiene ninguna hoja.');

  const { headerRow, columns } = findHeader(sheet);
  const rows: ImportRowView[] = [];
  for (let rowNumber = headerRow + 1; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    const epcCell = row.getCell(columns.epc);
    const raw = {
      epc: cellText(epcCell),
      qr: cellText(row.getCell(columns.qr)),
      reference: columns.reference ? cellText(row.getCell(columns.reference)) : '',
    };
    if (!raw.epc && !raw.qr && !raw.reference) continue;
    if (rows.length >= MAX_ITEMS_PER_JOB) {
      throw new StationError('INVALID_REQUEST', `El archivo tiene más de ${MAX_ITEMS_PER_JOB} filas. Divídalo en varios archivos.`);
    }
    const checked = checkItem(bulkTemplate, { qr: raw.qr, reference: raw.reference }, raw.epc, epcHexLengths);
    const errors = [...checked.errors];
    if (epcCell.type === Excel.ValueType.Number) {
      errors.unshift('el EPC está guardado como número en Excel y puede haber perdido dígitos: dé formato de texto a la columna EPC y vuelva a escribirlo.');
    }
    rows.push({ rowNumber, epc: checked.epc, fields: checked.fields, errors });
  }
  if (rows.length === 0) throw new StationError('INVALID_REQUEST', 'El archivo no tiene filas con datos debajo de los encabezados.');
  // Los EPC pueden repetirse dentro del archivo y respecto a trabajos anteriores (decisión de la empresa).
  for (const row of rows) row.errors = row.errors.map(capitalize);

  const invalid = rows.filter((row) => row.errors.length > 0).length;
  return { fileName, sheetName: sheet.name, templateId: bulkTemplate.id, total: rows.length, valid: rows.length - invalid, invalid, rows };
}

export async function templateWorkbook(epcHexLengths: number[]): Promise<ExcelFile> {
  const Excel = await loadExcel();
  const workbook = new Excel.Workbook();
  workbook.creator = 'WeTracking · Estación de etiquetas RFID';
  const sheet = workbook.addWorksheet('Carga masiva');
  sheet.columns = [
    { header: 'EPC', key: 'epc', width: 32, style: { numFmt: '@' } },
    { header: 'QR', key: 'qr', width: 48, style: { numFmt: '@' } },
    { header: 'Referencia', key: 'reference', width: 24, style: { numFmt: '@' } },
  ];
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];

  const help = workbook.addWorksheet('Instrucciones');
  help.columns = [{ width: 110 }];
  [
    'Carga masiva de tags UHF 30 × 15 mm: una fila por tag en la hoja «Carga masiva».',
    '',
    `EPC (obligatorio): el EPC nuevo en hexadecimal, ${epcHexLengths.join(' o ')} caracteres (0-9 y A-F). La columna ya tiene formato de texto: no la cambie a número.`,
    `QR (obligatorio): el texto o la URL del código QR, que es lo único que se imprime en el tag. Máximo ${BULK_TEMPLATE.fields[0]!.maxLength} caracteres; cuanto más corto, más grandes salen los cuadros del QR y mejor se lee.`,
    `Referencia (opcional): sólo para su control; no se imprime. Máximo ${BULK_TEMPLATE.fields[1]!.maxLength} caracteres.`,
    '',
    'Se admiten EPC repetidos.',
    `Máximo ${MAX_ITEMS_PER_JOB} filas por archivo.`,
    '',
    'Ejemplo de fila:  EPC = 7E5700000000000000000001   QR = https://ejemplo.com/activo/0001   Referencia = Activo 0001',
  ].forEach((line) => help.addRow([line]));
  help.getRow(1).font = { bold: true };

  return { fileName: 'plantilla-carga-masiva.xlsx', data: (await workbook.xlsx.writeBuffer()) as ArrayBuffer };
}

export async function resultsWorkbook(job: JobRecord): Promise<ExcelFile> {
  const Excel = await loadExcel();
  const workbook = new Excel.Workbook();
  workbook.creator = 'WeTracking · Estación de etiquetas RFID';

  const sheet = workbook.addWorksheet('Resultado');
  sheet.columns = [
    { header: 'Línea', key: 'line', width: 8 },
    { header: 'EPC', key: 'epc', width: 30, style: { numFmt: '@' } },
    { header: 'QR', key: 'qr', width: 40, style: { numFmt: '@' } },
    { header: 'Referencia', key: 'reference', width: 22, style: { numFmt: '@' } },
    { header: 'Estado', key: 'status', width: 42 },
    { header: 'EPC leído por la impresora', key: 'printerEpc', width: 30, style: { numFmt: '@' } },
    { header: 'TID', key: 'tid', width: 30, style: { numFmt: '@' } },
    { header: 'Lectura con lector', key: 'readerEpc', width: 30, style: { numFmt: '@' } },
    { header: '¿Coincide con lector?', key: 'readerMatch', width: 20 },
    { header: 'Mensaje', key: 'message', width: 70 },
    { header: 'Enviada', key: 'sentAt', width: 22 },
    { header: 'Terminada', key: 'finishedAt', width: 22 },
  ];
  const pending = workbook.addWorksheet('No grabadas');
  pending.columns = [
    { header: 'EPC', key: 'epc', width: 30, style: { numFmt: '@' } },
    { header: 'QR', key: 'qr', width: 40, style: { numFmt: '@' } },
    { header: 'Referencia', key: 'reference', width: 22, style: { numFmt: '@' } },
  ];

  for (const item of job.items) {
    sheet.addRow({
      line: item.line,
      epc: item.expectedEpc,
      qr: item.fields.qr ?? '',
      reference: item.fields.reference ?? '',
      status: ITEM_STATUS_TEXT[item.status],
      printerEpc: item.printerEpc ?? '',
      tid: item.printerTid ?? '',
      readerEpc: item.readerEpc ?? '',
      readerMatch: item.readerMatch === null ? '' : item.readerMatch ? 'Sí' : 'No',
      message: item.message ?? '',
      sentAt: item.sentAt ?? '',
      finishedAt: item.finishedAt ?? '',
    });
    // Sólo lo que con seguridad no se grabó: se puede volver a cargar tal cual.
    if (item.status === 'failed' || item.status === 'cancelled') {
      pending.addRow({ epc: item.expectedEpc, qr: item.fields.qr ?? '', reference: item.fields.reference ?? '' });
    }
  }
  for (const target of [sheet, pending]) {
    target.getRow(1).font = { bold: true };
    target.views = [{ state: 'frozen', ySplit: 1 }];
  }

  return { fileName: `resultado-trabajo-${job.id}.xlsx`, data: (await workbook.xlsx.writeBuffer()) as ArrayBuffer };
}
