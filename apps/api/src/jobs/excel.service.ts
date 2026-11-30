import { Injectable } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { StationError } from '../errors/station-error';
import { findTemplate, type LabelTemplate, BULK_TEMPLATE } from '../labels/label-layout';
import { checkItem } from './item-validation';
import { ITEM_STATUS_TEXT } from './job-types';
import { MAX_ITEMS_PER_JOB, JobsService } from './jobs.service';

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** ~10 MB de archivo (en base64 ocupa un tercio más). */
const MAX_BASE64_LENGTH = 14_000_000;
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

function cellText(cell: ExcelJS.Cell): string {
  return (cell.text ?? '').toString().trim();
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/**
 * Carga masiva desde Excel: lee la primera hoja, localiza la fila de encabezados
 * (EPC, QR y opcionalmente Referencia) y valida todas las filas con las mismas reglas
 * que la impresión manual, sin crear ningún trabajo.
 */
@Injectable()
export class ExcelService {
  constructor(private readonly jobs: JobsService) {}

  async parseImport(body: unknown): Promise<ImportView> {
    const input = asRecord(body);
    const fileName = typeof input.fileName === 'string' && input.fileName.trim() ? input.fileName.trim().slice(0, 200) : 'archivo.xlsx';
    const template = this.template(input.templateId);
    const base64 = typeof input.contentBase64 === 'string' ? input.contentBase64 : '';
    if (!base64) throw new StationError('INVALID_REQUEST', 'No se recibió ningún archivo.');
    if (base64.length > MAX_BASE64_LENGTH) throw new StationError('INVALID_REQUEST', 'El archivo es demasiado grande (máximo 10 MB).');

    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.load(Buffer.from(base64, 'base64') as unknown as ExcelJS.Buffer);
    } catch {
      throw new StationError('INVALID_REQUEST', 'No se pudo leer el archivo. Guárdelo como libro de Excel (.xlsx) y vuelva a cargarlo.');
    }
    // Si se vuelve a cargar un Excel de resultados, se usa su hoja «No grabadas»; si no, la
    // hoja «Carga masiva» de la plantilla; y si tampoco existe, la primera hoja.
    const byName = (name: string) => workbook.worksheets.find((item) => normalizeHeader(item.name) === name);
    const sheet = byName('no grabadas') ?? byName('carga masiva') ?? workbook.worksheets[0];
    if (!sheet) throw new StationError('INVALID_REQUEST', 'El archivo no tiene ninguna hoja.');

    const { headerRow, columns } = this.findHeader(sheet);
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
      const checked = checkItem(template, { qr: raw.qr, reference: raw.reference }, raw.epc, this.jobs.epcHexLengths());
      const errors = [...checked.errors];
      if (epcCell.type === ExcelJS.ValueType.Number) {
        errors.unshift('el EPC está guardado como número en Excel y puede haber perdido dígitos: dé formato de texto a la columna EPC y vuelva a escribirlo.');
      }
      rows.push({ rowNumber, epc: checked.epc, fields: checked.fields, errors });
    }
    if (rows.length === 0) throw new StationError('INVALID_REQUEST', 'El archivo no tiene filas con datos debajo de los encabezados.');
    // Los EPC pueden repetirse dentro del archivo y respecto a trabajos anteriores (decisión de la empresa).
    for (const row of rows) row.errors = row.errors.map(capitalize);

    const invalid = rows.filter((row) => row.errors.length > 0).length;
    return { fileName, sheetName: sheet.name, templateId: template.id, total: rows.length, valid: rows.length - invalid, invalid, rows };
  }

  async templateWorkbook(): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Estación de etiquetas RFID';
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
      `EPC (obligatorio): el EPC nuevo en hexadecimal, ${this.jobs.epcHexLengths().join(' o ')} caracteres (0-9 y A-F). La columna ya tiene formato de texto: no la cambie a número.`,
      `QR (obligatorio): el texto o la URL del código QR, que es lo único que se imprime en el tag. Máximo ${BULK_TEMPLATE.fields[0]!.maxLength} caracteres; cuanto más corto, más grandes salen los cuadros del QR y mejor se lee.`,
      `Referencia (opcional): sólo para su control; no se imprime. Máximo ${BULK_TEMPLATE.fields[1]!.maxLength} caracteres.`,
      '',
      'Se admiten EPC repetidos.',
      `Máximo ${MAX_ITEMS_PER_JOB} filas por archivo.`,
      '',
      'Ejemplo de fila:  EPC = 7E5700000000000000000001   QR = https://ejemplo.com/activo/0001   Referencia = Activo 0001',
    ].forEach((line) => help.addRow([line]));
    help.getRow(1).font = { bold: true };

    return Buffer.from(await workbook.xlsx.writeBuffer());
  }

  async resultsWorkbook(jobId: number): Promise<{ fileName: string; buffer: Buffer }> {
    const { job, rows } = this.jobs.exportRows(jobId);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Estación de etiquetas RFID';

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

    for (const row of rows) {
      const fields = JSON.parse(row.fields_json) as Record<string, string>;
      sheet.addRow({
        line: row.line,
        epc: row.expected_epc,
        qr: fields.qr ?? '',
        reference: fields.reference ?? '',
        status: ITEM_STATUS_TEXT[row.status],
        printerEpc: row.printer_epc ?? '',
        tid: row.printer_tid ?? '',
        readerEpc: row.reader_epc ?? '',
        readerMatch: row.reader_match === null ? '' : row.reader_match === 1 ? 'Sí' : 'No',
        message: row.message ?? '',
        sentAt: row.sent_at ?? '',
        finishedAt: row.finished_at ?? '',
      });
      // Sólo lo que con seguridad no se grabó: se puede volver a cargar tal cual.
      if (row.status === 'failed' || row.status === 'cancelled') {
        pending.addRow({ epc: row.expected_epc, qr: fields.qr ?? '', reference: fields.reference ?? '' });
      }
    }
    for (const target of [sheet, pending]) {
      target.getRow(1).font = { bold: true };
      target.views = [{ state: 'frozen', ySplit: 1 }];
    }

    return { fileName: `resultado-trabajo-${job.id}.xlsx`, buffer: Buffer.from(await workbook.xlsx.writeBuffer()) };
  }

  private template(id: unknown): LabelTemplate {
    const template = typeof id === 'string' ? findTemplate(id) : BULK_TEMPLATE;
    if (!template) throw new StationError('INVALID_REQUEST', 'La plantilla indicada no existe.');
    if (template.retired) throw new StationError('INVALID_REQUEST', 'La plantilla indicada ya no se usa. Recargue la pantalla.');
    return template;
  }

  private findHeader(sheet: ExcelJS.Worksheet): { headerRow: number; columns: { epc: number; qr: number; reference?: number } } {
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
}
