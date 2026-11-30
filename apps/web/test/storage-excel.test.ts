import 'fake-indexeddb/auto';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { Station } from '../src/core/station';
import { IndexedDbStore, MemoryStore } from '../src/core/store';
import { BULK, EPC_A, EPC_B, fakeTransport, fakeModule, job, printerId, realStation, settle, TEMPLATE } from './helpers';

async function workbookFile(rows: unknown[][], sheetName = 'Carga masiva'): Promise<{ fileName: string; data: ArrayBuffer }> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName);
  rows.forEach((row) => sheet.addRow(row));
  const buffer = await workbook.xlsx.writeBuffer();
  return { fileName: 'lote.xlsx', data: buffer as ArrayBuffer };
}

describe('historial en el navegador (IndexedDB)', () => {
  it('conserva trabajos y ajustes al volver a abrir la estación', async () => {
    const name = `prueba-${Date.now()}`;
    const fake = fakeModule.createFakeDstp2x();
    const first = await Station.open({ store: await IndexedDbStore.open(name), transport: fakeTransport(fake) });
    await first.setMode('real');
    await first.setPrintOffset({ xMm: 1, yMm: 0 });
    const created = await first.createJob(job(await printerId(first), [{ reference: 'A', epc: EPC_A }]));
    await settle(first, created.id);

    const second = await Station.open({ store: await IndexedDbStore.open(name), transport: fakeTransport(fake) });
    expect(second.getMode().mode).toBe('real');
    expect(second.getPrintOffset()).toEqual({ xMm: 1, yMm: 0 });
    expect(second.getJob(created.id).items[0]!.status).toBe('printer_verified');
    // Los id siguen la numeración: no se reutilizan.
    const next = await second.createJob(job(await printerId(second), [{ reference: 'B', epc: EPC_B }]));
    expect(next.id).toBe(created.id + 1);
    await second.whenIdle();
  });

  it('si la pestaña se cerró a mitad de lote: lo que se enviaba queda «requiere revisión» y lo pendiente se cancela', async () => {
    const store = new MemoryStore();
    const at = new Date().toISOString();
    const item = (line: number, epc: string, status: 'sending' | 'pending') => ({
      line,
      fields: { reference: `R${line}` },
      expectedEpc: epc,
      epcSource: 'manual' as const,
      status,
      sdkCode: null,
      message: null,
      printerEpc: null,
      printerTid: null,
      sentAt: status === 'sending' ? at : null,
      finishedAt: null,
      readerEpc: null,
      readerMatch: null,
      readerVerifiedAt: null,
      events: [],
    });
    await store.putJob({
      id: 7,
      idempotencyKey: 'clave-cierre',
      payloadHash: 'x',
      mode: 'real',
      printerLabel: 'Impresora 1',
      printerSerial: null,
      templateId: TEMPLATE,
      sourceName: null,
      status: 'processing',
      createdAt: at,
      finishedAt: null,
      items: [item(1, EPC_A, 'sending'), item(2, EPC_B, 'pending')],
    });
    const station = await Station.open({ store });
    expect(station.recovered).toBe(2);
    const view = station.getJob(7);
    expect(view.status).toBe('needs_review');
    expect(view.items.map((entry) => entry.status)).toEqual(['needs_review', 'cancelled']);
    expect((await store.loadJobs())[0]!.status).toBe('needs_review');
  });
});

describe('carga masiva desde Excel en el navegador', () => {
  it('la plantilla descargable se vuelve a leer y tiene la columna EPC como texto', async () => {
    const station = await Station.open({ store: new MemoryStore() });
    const file = await station.importTemplate();
    expect(file.fileName).toBe('plantilla-carga-masiva.xlsx');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(file.data as unknown as ExcelJS.Buffer);
    expect(workbook.getWorksheet('Carga masiva')!.getRow(1).values).toEqual([undefined, 'EPC', 'QR', 'Referencia']);
    expect(workbook.getWorksheet('Carga masiva')!.getColumn(1).numFmt).toBe('@');
  });

  it('lee las filas con alias y tildes, y marca cada error con su fila', async () => {
    const station = await Station.open({ store: new MemoryStore() });
    const parsed = await station.parseImport(
      await workbookFile([
        ['Título del lote'],
        ['EPC nuevo', 'Código QR', 'Descripción'],
        [EPC_A.toLowerCase(), 'https://ejemplo.com/1', 'Uno'],
        ['', '', ''],
        ['7E57', 'https://ejemplo.com/2', ''],
        [123, 'https://ejemplo.com/3', ''],
      ]),
      BULK,
    );
    expect(parsed).toMatchObject({ sheetName: 'Carga masiva', total: 3, valid: 1, invalid: 2 });
    expect(parsed.rows[0]).toMatchObject({ rowNumber: 3, epc: EPC_A, fields: { qr: 'https://ejemplo.com/1', reference: 'Uno' }, errors: [] });
    expect(parsed.rows[1]!.rowNumber).toBe(5);
    expect(parsed.rows[2]!.errors[0]).toMatch(/^El EPC está guardado como número/);
  });

  it('explica en español un archivo que no es Excel o sin encabezados', async () => {
    const station = await Station.open({ store: new MemoryStore() });
    await expect(station.parseImport({ fileName: 'x.xlsx', data: new TextEncoder().encode('hola').buffer as ArrayBuffer }, BULK)).rejects.toThrow(
      'No se pudo leer el archivo',
    );
    await expect(station.parseImport(await workbookFile([['A', 'B']]), BULK)).rejects.toThrow('No se encontró la fila de encabezados');
  });

  it('el Excel de resultados lleva el TID y su hoja «No grabadas» se puede volver a cargar', async () => {
    const { station } = await realStation({ rfid: 'void' });
    const created = await station.createJob({
      idempotencyKey: 'clave-resultados',
      printerId: await printerId(station),
      templateId: BULK,
      items: [
        { fields: { qr: 'q1' }, epc: EPC_A, epcSource: 'import' },
        { fields: { qr: 'q2' }, epc: EPC_B, epcSource: 'import' },
      ],
    });
    await settle(station, created.id);
    const results = await station.exportResults(created.id);
    expect(results.fileName).toBe(`resultado-trabajo-${created.id}.xlsx`);

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(results.data as unknown as ExcelJS.Buffer);
    expect(workbook.getWorksheet('Resultado')!.rowCount).toBe(3);
    expect(workbook.getWorksheet('No grabadas')!.rowCount).toBe(3);

    const reloaded = await station.parseImport({ fileName: results.fileName, data: results.data }, BULK);
    expect(reloaded).toMatchObject({ sheetName: 'No grabadas', total: 2, valid: 2 });
    expect(reloaded.rows.map((row) => row.epc)).toEqual([EPC_A, EPC_B]);
  });
});
