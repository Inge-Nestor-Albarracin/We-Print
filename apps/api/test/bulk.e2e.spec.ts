import type { INestApplication } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import ExcelJS from 'exceljs';
import request from 'supertest';
import { configureApp } from '../src/app.factory';
import { AppModule } from '../src/app.module';
import { loadConfig, type StationConfig } from '../src/config';
import { JobsService } from '../src/jobs/jobs.service';
import { BULK_TEMPLATE } from '../src/labels/label-layout';
import { type FakeDstp2x, fakeModule } from './helpers/fake-dstp2x';

const TEMPLATE = BULK_TEMPLATE.id;
const epc = (n: number) => `7E57${n.toString(16).toUpperCase().padStart(20, '0')}`;

async function createApp(overrides: Partial<StationConfig> = {}): Promise<INestApplication> {
  const config: StationConfig = { ...loadConfig({}), dstpTimeoutMs: 2000, dbPath: ':memory:', ...overrides };
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(config, { serveWeb: false })] }).compile();
  const app = configureApp(moduleRef.createNestApplication({ logger: false }), config);
  await app.init();
  return app;
}

/** Construye un .xlsx en memoria. `rows` son valores de celda; un número se guarda como número. */
async function workbook(rows: Array<Array<string | number | null>>, sheetName = 'Hoja1'): Promise<string> {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet(sheetName);
  rows.forEach((row) => sheet.addRow(row));
  return Buffer.from(await book.xlsx.writeBuffer()).toString('base64');
}

async function readWorkbook(buffer: Buffer): Promise<ExcelJS.Workbook> {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  return book;
}

function binary(res: request.Response, callback: (error: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
}

async function firstPrinterId(app: INestApplication): Promise<string> {
  const res = await request(app.getHttpServer()).get('/api/printers').expect(200);
  return res.body.printers[0].id as string;
}

function jobFromImport(printerId: string, rows: Array<{ epc: string; fields: Record<string, string> }>, key: string, sourceName = 'lote.xlsx') {
  return {
    idempotencyKey: key,
    printerId,
    templateId: TEMPLATE,
    sourceName,
    items: rows.map((row) => ({ fields: row.fields, epc: row.epc, epcSource: 'import' })),
  };
}

describe('Carga masiva desde Excel', () => {
  let app: INestApplication;

  beforeAll(() => Logger.overrideLogger(false));
  afterEach(async () => {
    await app?.close();
  });

  describe('lectura y validación del archivo', () => {
    beforeEach(async () => {
      app = await createApp();
    });

    it('ofrece una plantilla con las columnas EPC, QR y Referencia en formato texto', async () => {
      const res = await request(app.getHttpServer()).get('/api/imports/template').buffer(true).parse(binary).expect(200);
      expect(res.headers['content-type']).toContain('spreadsheetml');
      const book = await readWorkbook(res.body as Buffer);
      const sheet = book.getWorksheet('Carga masiva')!;
      expect(sheet.getRow(1).values).toEqual([undefined, 'EPC', 'QR', 'Referencia']);
      expect(sheet.getColumn(1).numFmt).toBe('@');
      expect(book.getWorksheet('Instrucciones')).toBeDefined();
    });

    it('lee las filas, admite encabezados con tildes o alias y la referencia opcional', async () => {
      const contentBase64 = await workbook([
        ['Listado de activos'],
        [],
        ['Código QR', 'EPC nuevo', 'Descripción'],
        ['https://ejemplo.com/a/1', epc(1).toLowerCase(), 'Activo 1'],
        ['https://ejemplo.com/a/2', `${epc(2).slice(0, 4)} ${epc(2).slice(4)}`, ''],
        [null, null, null],
      ]);
      const res = await request(app.getHttpServer())
        .post('/api/imports/parse')
        .send({ fileName: 'activos.xlsx', contentBase64, templateId: TEMPLATE })
        .expect(201);

      expect(res.body).toMatchObject({ fileName: 'activos.xlsx', total: 2, valid: 2, invalid: 0 });
      expect(res.body.rows).toEqual([
        { rowNumber: 4, epc: epc(1), fields: { qr: 'https://ejemplo.com/a/1', reference: 'Activo 1' }, errors: [] },
        { rowNumber: 5, epc: epc(2), fields: { qr: 'https://ejemplo.com/a/2', reference: '' }, errors: [] },
      ]);
    });

    it('marca cada error con su fila sin crear ningún trabajo', async () => {
      const longQr = `https://ejemplo.com/${'x'.repeat(60)}`;
      const contentBase64 = await workbook([
        ['EPC', 'QR'],
        [epc(1), 'QR-1'],
        ['7E57', 'QR-2'],
        [epc(3), ''],
        [epc(1), 'QR-4'],
        [123456789012, 'QR-5'],
        [epc(6), longQr],
      ]);
      const res = await request(app.getHttpServer()).post('/api/imports/parse').send({ fileName: 'x.xlsx', contentBase64 }).expect(201);

      expect(res.body).toMatchObject({ total: 6, valid: 2, invalid: 4 });
      const errors = Object.fromEntries(res.body.rows.map((row: { rowNumber: number; errors: string[] }) => [row.rowNumber, row.errors]));
      expect(errors[2]).toEqual([]);
      expect(errors[3]).toEqual(['El EPC tiene 4 caracteres; debe tener 24 caracteres hexadecimales (96 bits).']);
      expect(errors[4]).toEqual(['Falta «Contenido del QR».']);
      // EPC repetido: se admite.
      expect(errors[5]).toEqual([]);
      expect(errors[6]?.[0]).toContain('El EPC está guardado como número en Excel');
      expect(errors[7]).toEqual([`«Contenido del QR» admite como máximo 60 caracteres (tiene ${longQr.length}).`]);
      const jobs = await request(app.getHttpServer()).get('/api/jobs').expect(200);
      expect(jobs.body).toHaveLength(0);
    });

    it('admite un EPC que ya se grabó en un trabajo anterior', async () => {
      const printerId = await firstPrinterId(app);
      await request(app.getHttpServer())
        .post('/api/jobs')
        .send(jobFromImport(printerId, [{ epc: epc(9), fields: { qr: 'A' } }], 'clave-previa'))
        .expect(201);
      await app.get(JobsService).whenIdle();

      const contentBase64 = await workbook([['EPC', 'QR'], [epc(9), 'B']]);
      const res = await request(app.getHttpServer()).post('/api/imports/parse').send({ contentBase64 }).expect(201);
      expect(res.body.rows[0].errors).toEqual([]);
    });

    it('con EPC repetidos, la verificación por escaneo marca las líneas en orden', async () => {
      const printerId = await firstPrinterId(app);
      const rows = [1, 2].map((n) => ({ epc: epc(5), fields: { qr: `QR-${n}` } }));
      const created = await request(app.getHttpServer()).post('/api/jobs').send(jobFromImport(printerId, rows, 'clave-repetidos')).expect(201);
      await app.get(JobsService).whenIdle();

      const first = await request(app.getHttpServer()).post(`/api/jobs/${created.body.id}/scan`).send({ epc: epc(5) }).expect(201);
      const second = await request(app.getHttpServer()).post(`/api/jobs/${created.body.id}/scan`).send({ epc: epc(5) }).expect(201);
      expect([first.body.line, second.body.line]).toEqual([1, 2]);
      expect(second.body.job.items.every((item: { reader: { match: boolean } }) => item.reader.match)).toBe(true);
    });

    it.each([
      [async () => workbook([['Código', 'Texto'], ['1', '2']]), 'No se encontró la fila de encabezados'],
      [async () => workbook([['EPC', 'QR']]), 'El archivo no tiene filas con datos debajo de los encabezados.'],
      [async () => Buffer.from('esto no es un excel').toString('base64'), 'No se pudo leer el archivo. Guárdelo como libro de Excel (.xlsx)'],
    ])('rechaza archivos sin el formato esperado (%#)', async (build, message) => {
      const res = await request(app.getHttpServer()).post('/api/imports/parse').send({ contentBase64: await build() }).expect(400);
      expect(res.body.message).toContain(message);
    });

    it('no acepta más de 1000 filas por archivo', async () => {
      const rows: Array<Array<string>> = [['EPC', 'QR']];
      for (let n = 1; n <= 1001; n += 1) rows.push([epc(n), `QR-${n}`]);
      const res = await request(app.getHttpServer()).post('/api/imports/parse').send({ contentBase64: await workbook(rows) }).expect(400);
      expect(res.body.message).toBe('El archivo tiene más de 1000 filas. Divídalo en varios archivos.');
    });
  });

  describe('lote completo', () => {
    it('imprime QR + EPC, verifica por escaneo y exporta el resultado con el TID', async () => {
      app = await createApp();
      const server = app.getHttpServer();
      const printerId = await firstPrinterId(app);
      const parsed = await request(server)
        .post('/api/imports/parse')
        .send({ fileName: 'lote.xlsx', contentBase64: await workbook([['EPC', 'QR', 'Referencia'], [epc(1), 'QR-1', 'R1'], [epc(2), 'QR-2', '']]) })
        .expect(201);

      const created = await request(server).post('/api/jobs').send(jobFromImport(printerId, parsed.body.rows, 'clave-lote')).expect(201);
      await app.get(JobsService).whenIdle();
      const done = (await request(server).get(`/api/jobs/${created.body.id}`).expect(200)).body;
      expect(done).toMatchObject({ status: 'completed', sourceName: 'lote.xlsx', templateId: TEMPLATE });
      expect(done.items[0]).toMatchObject({ epcSource: 'import', status: 'printer_verified', fields: { qr: 'QR-1', reference: 'R1' } });

      const scan = await request(server).post(`/api/jobs/${created.body.id}/scan`).send({ epc: epc(2) }).expect(201);
      expect(scan.body.line).toBe(2);
      expect(scan.body.job.items[1].reader).toMatchObject({ epc: epc(2), match: true });
      const unknown = await request(server).post(`/api/jobs/${created.body.id}/scan`).send({ epc: epc(77) }).expect(404);
      expect(unknown.body.message).toBe(`El EPC leído (${epc(77)}) no corresponde a ninguna etiqueta del trabajo ${created.body.id}.`);

      const exported = await request(server).get(`/api/jobs/${created.body.id}/export`).buffer(true).parse(binary).expect(200);
      expect(exported.headers['content-disposition']).toContain(`resultado-trabajo-${created.body.id}.xlsx`);
      const book = await readWorkbook(exported.body as Buffer);
      const result = book.getWorksheet('Resultado')!;
      expect(result.getRow(2).getCell(2).text).toBe(epc(1));
      expect(result.getRow(2).getCell(5).text).toBe('EPC grabado y verificado por la impresora');
      expect(result.getRow(2).getCell(7).text).toMatch(/^E2801190/);
      expect(result.getRow(3).getCell(9).text).toBe('Sí');
      expect(book.getWorksheet('No grabadas')!.rowCount).toBe(1);
    });

    it('«Detener lote» termina la etiqueta en curso, cancela el resto y permite recargar lo no grabado', async () => {
      const fake: FakeDstp2x = fakeModule.createFakeDstp2x({ printDelayMs: 250 });
      const { url } = await fake.start();
      try {
        app = await createApp({ dstpServiceUrl: url });
        const server = app.getHttpServer();
        await request(server).put('/api/mode').send({ mode: 'real' }).expect(200);
        const printerId = await firstPrinterId(app);
        const rows = [1, 2, 3, 4, 5].map((n) => ({ epc: epc(n), fields: { qr: `QR-${n}`, reference: '' } }));
        const created = await request(server).post('/api/jobs').send(jobFromImport(printerId, rows, 'clave-detener')).expect(201);

        // Se espera a que la primera etiqueta esté imprimiéndose y se pide detener.
        while (!fake.state.calls.some((call) => call.funcName === 'web_DSTP2x_PrintLc')) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const stopping = await request(server).post(`/api/jobs/${created.body.id}/stop`).expect(201);
        expect(stopping.body.stopRequested).toBe(true);
        await app.get(JobsService).whenIdle();

        const done = (await request(server).get(`/api/jobs/${created.body.id}`).expect(200)).body;
        expect(done.status).toBe('stopped');
        expect(done.items[0].status).toBe('printer_verified');
        expect(done.items.slice(1).map((item: { status: string }) => item.status)).toEqual(['cancelled', 'cancelled', 'cancelled', 'cancelled']);
        expect(done.items[1].message).toBe('No se envió: el operario detuvo el lote.');
        expect(fake.state.printed).toHaveLength(1);
        // Solo el QR, centrado: sin texto (ni EPC ni referencia) impreso en el tag.
        expect(fake.state.printed[0]).toMatchObject({ epc: epc(1), texts: [], barcodes: [{ codeType: '58', data: 'QR-1' }] });
        const qrCall = fake.state.calls.find((call) => call.funcName === 'web_DSTP2x_Lbl_DrawBarCode');
        expect(qrCall?.inParams).toMatchObject({ x: '9.5', y: '2', w: '11', h: '11' });
        await request(server).post(`/api/jobs/${created.body.id}/stop`).expect(409);

        // El Excel de resultados, cargado tal cual, propone sólo las 4 no grabadas.
        const exported = await request(server).get(`/api/jobs/${created.body.id}/export`).buffer(true).parse(binary).expect(200);
        const reparsed = await request(server)
          .post('/api/imports/parse')
          .send({ fileName: 'resultado.xlsx', contentBase64: (exported.body as Buffer).toString('base64') })
          .expect(201);
        expect(reparsed.body).toMatchObject({ sheetName: 'No grabadas', total: 4, valid: 4, invalid: 0 });
        expect(reparsed.body.rows.map((row: { epc: string }) => row.epc)).toEqual([epc(2), epc(3), epc(4), epc(5)]);
      } finally {
        await app?.close();
        app = undefined as unknown as INestApplication;
        await fake.stop();
      }
    });

    it('acepta un trabajo de 1000 etiquetas en una sola petición', async () => {
      app = await createApp();
      const printerId = await firstPrinterId(app);
      const rows = Array.from({ length: 1000 }, (_, index) => ({ epc: epc(index + 1), fields: { qr: `https://ejemplo.com/activo/${index + 1}` } }));
      const created = await request(app.getHttpServer()).post('/api/jobs').send(jobFromImport(printerId, rows, 'clave-1000')).expect(201);
      expect(created.body.items).toHaveLength(1000);
      await request(app.getHttpServer()).post(`/api/jobs/${created.body.id}/stop`).expect(201);
      await app.get(JobsService).whenIdle();
    });
  });
});
