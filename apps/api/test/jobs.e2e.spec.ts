import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { configureApp } from '../src/app.factory';
import { AppModule } from '../src/app.module';
import { loadConfig, type StationConfig } from '../src/config';
import { openDatabase } from '../src/jobs/database';
import { JobsRepository } from '../src/jobs/jobs.repository';
import { JobsService } from '../src/jobs/jobs.service';
import { EPC_ONLY_30X15, TAG_30X15 } from '../src/labels/label-layout';
import { type FakeDstp2x, fakeModule } from './helpers/fake-dstp2x';

const TEMPLATE = TAG_30X15.id;
const EPC_ONLY = EPC_ONLY_30X15.id;
const EPC_A = '7E5700000000000000000001';
const EPC_B = '7E5700000000000000000002';

async function createApp(overrides: Partial<StationConfig> = {}): Promise<INestApplication> {
  const config: StationConfig = { ...loadConfig({}), dstpTimeoutMs: 2000, dbPath: ':memory:', ...overrides };
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(config, { serveWeb: false })] }).compile();
  const app = configureApp(moduleRef.createNestApplication({ logger: false }), config);
  await app.init();
  return app;
}

async function firstPrinterId(app: INestApplication, index = 0): Promise<string> {
  const res = await request(app.getHttpServer()).get('/api/printers').expect(200);
  return res.body.printers[index].id as string;
}

function job(printerId: string, items: Array<{ reference: string; epc: string }>, key = `clave-${Math.random()}`) {
  return {
    idempotencyKey: key,
    printerId,
    templateId: TEMPLATE,
    items: items.map((item) => ({ fields: { reference: item.reference }, epc: item.epc })),
  };
}

async function settle(app: INestApplication, id: number) {
  await app.get(JobsService).whenIdle();
  return (await request(app.getHttpServer()).get(`/api/jobs/${id}`).expect(200)).body;
}

describe('Trabajos de impresión RFID', () => {
  let app: INestApplication;

  beforeAll(() => Logger.overrideLogger(false));
  afterEach(async () => {
    await app?.close();
  });

  describe('con el simulador', () => {
    beforeEach(async () => {
      app = await createApp();
    });

    it('imprime dos etiquetas, graba sus EPC y la impresora los verifica', async () => {
      const printerId = await firstPrinterId(app);
      const created = await request(app.getHttpServer())
        .post('/api/jobs')
        .send(job(printerId, [{ reference: 'Caja Ñ-01', epc: EPC_A }, { reference: 'Caja 02', epc: EPC_B.toLowerCase() }]))
        .expect(201);
      expect(created.body.replayed).toBe(false);

      const done = await settle(app, created.body.id);

      expect(done.status).toBe('completed');
      expect(done.printerSerial).toBe('SIM-753-0001');
      expect(done.items.map((item: { status: string }) => item.status)).toEqual(['printer_verified', 'printer_verified']);
      expect(done.items[1].expectedEpc).toBe(EPC_B);
      expect(done.items[1].printerEpc).toBe(EPC_B);
      expect(done.items[0].printerTid).toMatch(/^E2801190[0-9A-F]{16}$/);
      expect(done.items[0].fields).toEqual({ reference: 'Caja Ñ-01' });
    });

    it('un doble envío con la misma clave devuelve el mismo trabajo sin imprimir otra vez', async () => {
      const printerId = await firstPrinterId(app);
      const body = job(printerId, [{ reference: 'Caja', epc: EPC_A }], 'clave-doble-clic');
      const first = await request(app.getHttpServer()).post('/api/jobs').send(body).expect(201);
      const second = await request(app.getHttpServer()).post('/api/jobs').send(body).expect(200);

      expect(second.body.id).toBe(first.body.id);
      expect(second.body.replayed).toBe(true);
      const list = await request(app.getHttpServer()).get('/api/jobs').expect(200);
      expect(list.body).toHaveLength(1);
    });

    it('la misma clave con otros datos devuelve conflicto', async () => {
      const printerId = await firstPrinterId(app);
      await request(app.getHttpServer()).post('/api/jobs').send(job(printerId, [{ reference: 'A', epc: EPC_A }], 'clave-xyz')).expect(201);
      const res = await request(app.getHttpServer())
        .post('/api/jobs')
        .send(job(printerId, [{ reference: 'B', epc: EPC_B }], 'clave-xyz'))
        .expect(409);
      expect(res.body.message).toContain('Esta solicitud ya se usó para otro trabajo con datos distintos');
    });

    it('admite EPC repetidos, en el mismo trabajo y respecto a trabajos anteriores', async () => {
      const printerId = await firstPrinterId(app);
      const first = await request(app.getHttpServer()).post('/api/jobs').send(job(printerId, [{ reference: 'A', epc: EPC_A }])).expect(201);
      await settle(app, first.body.id);

      const second = await request(app.getHttpServer())
        .post('/api/jobs')
        .send(job(printerId, [{ reference: 'B', epc: EPC_A }, { reference: 'C', epc: EPC_A }]))
        .expect(201);
      const done = await settle(app, second.body.id);
      expect(done.items.map((item: { status: string }) => item.status)).toEqual(['printer_verified', 'printer_verified']);
    });

    it.each([
      [[{ reference: 'A', epc: '7E57' }], 'Línea 1: el EPC tiene 4 caracteres; debe tener 24 caracteres hexadecimales (96 bits).'],
      [[{ reference: 'A', epc: '7E57000000000000000000ZZ' }], 'Línea 1: el EPC sólo puede contener 0-9 y A-F.'],
      [[{ reference: '', epc: EPC_A }], 'Línea 1: falta «Referencia».'],
    ])('valida los datos de cada etiqueta (%#)', async (items, message) => {
      const printerId = await firstPrinterId(app);
      const res = await request(app.getHttpServer()).post('/api/jobs').send(job(printerId, items)).expect(400);
      expect(res.body.message).toBe(message);
    });

    it('si falla la grabación detiene el lote y no envía las siguientes', async () => {
      const printerId = await firstPrinterId(app);
      const failing = 'BAD000000000000000000001';
      const created = await request(app.getHttpServer())
        .post('/api/jobs')
        .send(job(printerId, [{ reference: 'A', epc: failing }, { reference: 'B', epc: EPC_B }]))
        .expect(201);
      const done = await settle(app, created.body.id);

      expect(done.status).toBe('stopped');
      expect(done.items[0].status).toBe('failed');
      expect(done.items[0].message).toContain('Si salió alguna etiqueta marcada «VOID», retírela.');
      expect(done.items[1].status).toBe('cancelled');
      expect(done.items[1].message).toBe('No se envió: el lote se detuvo en la línea 1.');
    });

    it('si el EPC leído no coincide, registra ambos valores y detiene el lote', async () => {
      const printerId = await firstPrinterId(app);
      const expected = 'DEAD00000000000000000001';
      const created = await request(app.getHttpServer())
        .post('/api/jobs')
        .send(job(printerId, [{ reference: 'A', epc: expected }, { reference: 'B', epc: EPC_B }]))
        .expect(201);
      const done = await settle(app, created.body.id);

      expect(done.items[0].status).toBe('epc_mismatch');
      expect(done.items[0].printerEpc).toBe('DEAD0000000000000000FFFF');
      expect(done.items[0].message).toContain('Lote detenido');
      expect(done.items[1].status).toBe('cancelled');
    });

    it('no envía nada a una impresora que no está lista', async () => {
      const printerId = await firstPrinterId(app, 1);
      const created = await request(app.getHttpServer()).post('/api/jobs').send(job(printerId, [{ reference: 'A', epc: EPC_A }])).expect(201);
      const done = await settle(app, created.body.id);
      expect(done.items[0].status).toBe('failed');
      expect(done.items[0].message).toBe('La impresora no está lista: Sin papel. No se envió la etiqueta. No salió ninguna etiqueta.');
    });

    it('registra la lectura de la pistola UHF y la contrasta con el EPC esperado', async () => {
      const printerId = await firstPrinterId(app);
      const created = await request(app.getHttpServer())
        .post('/api/jobs')
        .send(job(printerId, [{ reference: 'A', epc: EPC_A }, { reference: 'B', epc: EPC_B }]))
        .expect(201);
      await settle(app, created.body.id);
      const server = app.getHttpServer();

      const ok = await request(server).post(`/api/jobs/${created.body.id}/items/1/verify`).send({ epc: '7e57 0000 0000 0000 0000 0001' }).expect(201);
      expect(ok.body.items[0].reader).toEqual({ epc: EPC_A, match: true, verifiedAt: expect.any(String) });

      const bad = await request(server).post(`/api/jobs/${created.body.id}/items/2/verify`).send({ epc: `EPC:${EPC_A}` }).expect(201);
      expect(bad.body.items[1].reader.match).toBe(false);

      const invalid = await request(server).post(`/api/jobs/${created.body.id}/items/2/verify`).send({ epc: 'hola' }).expect(400);
      expect(invalid.body.message).toBe('La lectura debe ser un EPC en hexadecimal (0-9, A-F).');
    });

    it('genera una vista previa sin imprimir', async () => {
      const printerId = await firstPrinterId(app);
      const res = await request(app.getHttpServer())
        .post('/api/preview')
        .send({ printerId, templateId: TEMPLATE, fields: { reference: 'Caja' }, epc: EPC_A })
        .expect(201);
      expect(res.body.mimeType).toBe('image/svg+xml');
      expect(Buffer.from(res.body.base64, 'base64').toString('utf8')).toContain('Caja');
      const list = await request(app.getHttpServer()).get('/api/jobs').expect(200);
      expect(list.body).toHaveLength(0);
    });

    it('expone la plantilla de impresión y la de solo modificar EPC, con las longitudes admitidas', async () => {
      const res = await request(app.getHttpServer()).get('/api/templates').expect(200);
      expect(res.body).toEqual([
        expect.objectContaining({ id: TEMPLATE, kind: 'print', widthMm: 30, heightMm: 15, epcHexLengths: [24] }),
        expect.objectContaining({ id: EPC_ONLY, kind: 'encode', widthMm: 30, heightMm: 15, epcHexLengths: [24] }),
        expect.objectContaining({ id: 'qr-30x15-v2', kind: 'print', bulk: true }),
      ]);
    });

    it('solo modificar EPC no exige referencia y mantiene las mismas garantías', async () => {
      const printerId = await firstPrinterId(app);
      const body = {
        idempotencyKey: 'clave-solo-epc',
        printerId,
        templateId: EPC_ONLY,
        items: [{ fields: {}, epc: EPC_A }, { fields: { reference: 'Lote 7' }, epc: EPC_B }],
      };
      const created = await request(app.getHttpServer()).post('/api/jobs').send(body).expect(201);
      const done = await settle(app, created.body.id);

      expect(done.templateKind).toBe('encode');
      expect(done.items.map((item: { status: string }) => item.status)).toEqual(['printer_verified', 'printer_verified']);
      expect(done.items[0].fields).toEqual({ reference: '' });
      // Los EPC pueden volver a grabarse en otro trabajo.
      await request(app.getHttpServer()).post('/api/jobs').send({ ...body, idempotencyKey: 'otra-clave-solo-epc' }).expect(201);
      await app.get(JobsService).whenIdle();
      const list = await request(app.getHttpServer()).get('/api/jobs').expect(200);
      expect(list.body[0].templateKind).toBe('encode');
    });
  });

  describe('en modo real contra el servicio DSTP2x falso', () => {
    let fake: FakeDstp2x;

    async function realApp(fakeOptions: Parameters<typeof fakeModule.createFakeDstp2x>[0] = {}, overrides: Partial<StationConfig> = {}) {
      fake = fakeModule.createFakeDstp2x(fakeOptions);
      const { url } = await fake.start();
      app = await createApp({ dstpServiceUrl: url, ...overrides });
      await request(app.getHttpServer()).put('/api/mode').send({ mode: 'real' }).expect(200);
    }

    afterEach(async () => {
      await fake?.stop();
    });

    it('graba el EPC en el banco EPC en hexadecimal, dibuja la etiqueta y lee TID y EPC', async () => {
      await realApp();
      const printerId = await firstPrinterId(app);
      const created = await request(app.getHttpServer())
        .post('/api/jobs')
        .send(job(printerId, [{ reference: 'Caja 01', epc: EPC_A }]))
        .expect(201);
      const done = await settle(app, created.body.id);

      expect(done.items[0].status).toBe('printer_verified');
      expect(done.items[0].printerTid).toMatch(/^E280B12A/);
      expect(done.printerSerial).toBe('FAKE-753-0001');

      const rfidCall = fake.state.calls.find((call) => call.funcName === 'web_DSTP2x_LcRfid_SetData');
      expect(rfidCall?.inParams).toMatchObject({ rfidRgnType: '1', rfidDataFmt: '2', data: EPC_A });
      const printCall = fake.state.calls.find((call) => call.funcName === 'web_DSTP2x_PrintLc');
      expect(printCall?.inParams).toMatchObject({ outFileType: '0', rfidReadType: '3' });
      const settings = fake.state.calls.filter((call) =>
        ['web_DSTP2x_SetPrnEmulation', 'web_DSTP2x_SetImgDpi', 'web_DSTP2x_CreateLabelContext'].includes(call.funcName),
      );
      expect(settings.map((call) => call.inParams)).toEqual([
        expect.objectContaining({ emulation: '1' }),
        expect.objectContaining({ dpi: '2' }),
        { width: '30', height: '15' },
      ]);

      const printed = fake.state.printed;
      expect(printed).toHaveLength(1);
      expect(printed[0]!.texts).toEqual(['Caja 01', '7E57 0000 0000', '0000 0000 0001']);
      expect(printed[0]!.barcodes).toEqual([{ codeType: '71', data: EPC_A }]);
      // Se liberan el lienzo y la conexión.
      expect(fake.state.calls.slice(-2).map((call) => call.funcName)).toEqual(['web_DSTP2x_DeleteLabelContext', 'web_DSTP2x_DisconnDev']);
    });

    it('si la impresora no confirma a tiempo, marca "requiere revisión" y no reintenta', async () => {
      await realApp({ printDelayMs: 1500 }, { printTimeoutMs: 200 });
      const printerId = await firstPrinterId(app);
      const created = await request(app.getHttpServer())
        .post('/api/jobs')
        .send(job(printerId, [{ reference: 'A', epc: EPC_A }, { reference: 'B', epc: EPC_B }]))
        .expect(201);
      const done = await settle(app, created.body.id);

      expect(done.status).toBe('needs_review');
      expect(done.items[0].status).toBe('needs_review');
      expect(done.items[0].message).toContain('Compruebe el tag con el lector antes de reimprimir.');
      expect(done.items[1].status).toBe('cancelled');
      expect(fake.state.calls.filter((call) => call.funcName === 'web_DSTP2x_PrintLc')).toHaveLength(1);
    });

    it('si el chip no se puede grabar (VOID) informa en español y no marca la etiqueta como impresa', async () => {
      await realApp({ rfid: 'void' });
      const printerId = await firstPrinterId(app);
      const created = await request(app.getHttpServer()).post('/api/jobs').send(job(printerId, [{ reference: 'A', epc: EPC_A }])).expect(201);
      const done = await settle(app, created.body.id);
      expect(done.items[0].status).toBe('failed');
      expect(done.items[0].sdkCode).toBe(String(0x2850000));
      expect(done.items[0].message).toBe(
        `La impresora informó un error (código ${0x2850000}). Si salió alguna etiqueta marcada «VOID», retírela.`,
      );
    });

    it('si la impresora no puede leer el chip tras imprimir, queda «requiere revisión» (el tag pudo salir)', async () => {
      await realApp({ rfid: 'no-chip' });
      const printerId = await firstPrinterId(app);
      const created = await request(app.getHttpServer()).post('/api/jobs').send(job(printerId, [{ reference: 'A', epc: EPC_A }])).expect(201);
      const done = await settle(app, created.body.id);
      expect(done.items[0].status).toBe('needs_review');
      expect(done.items[0].message).toContain(`La impresora no pudo leer el chip (Falló la lectura del TID (código ${0x2850001}).`);
      expect(done.items[0].message).toContain('léalo con la pistola antes de reimprimir. Si se repite, calibre el RFID.');
    });

    it('no envía la orden de impresión si la impresora no está lista', async () => {
      await realApp();
      const printerId = await firstPrinterId(app, 1);
      const created = await request(app.getHttpServer()).post('/api/jobs').send(job(printerId, [{ reference: 'A', epc: EPC_A }])).expect(201);
      const done = await settle(app, created.body.id);
      expect(done.items[0].status).toBe('failed');
      expect(done.items[0].message).toContain('La impresora no está lista: Sin papel');
      expect(fake.state.calls.some((call) => call.funcName === 'web_DSTP2x_PrintLc')).toBe(false);
    });

    it('la vista previa usa el modo imagen del SDK y no imprime', async () => {
      await realApp();
      const printerId = await firstPrinterId(app);
      const res = await request(app.getHttpServer())
        .post('/api/preview')
        .send({ printerId, templateId: TEMPLATE, fields: { reference: 'Caja' }, epc: EPC_A })
        .expect(201);
      expect(res.body.mimeType).toBe('image/png');
      expect(fake.state.calls.find((call) => call.funcName === 'web_DSTP2x_SetLcPrnMode')?.inParams).toMatchObject({ prnMode: '3' });
      expect(fake.state.calls.some((call) => call.funcName === 'web_DSTP2x_LcRfid_SetData')).toBe(false);
      expect(fake.state.printed).toHaveLength(0);
    });

    it('solo modificar EPC graba el chip sin imprimir el diseño (sólo el punto mínimo)', async () => {
      await realApp();
      const printerId = await firstPrinterId(app);
      const created = await request(app.getHttpServer())
        .post('/api/jobs')
        .send({ idempotencyKey: 'clave-real-solo-epc', printerId, templateId: EPC_ONLY, items: [{ fields: {}, epc: EPC_A }] })
        .expect(201);
      const done = await settle(app, created.body.id);

      expect(done.items[0].status).toBe('printer_verified');
      expect(done.items[0].printerEpc).toBe(EPC_A);
      expect(fake.state.printed).toEqual([expect.objectContaining({ epc: EPC_A, texts: ['.'], barcodes: [] })]);
      expect(fake.state.calls.find((call) => call.funcName === 'web_DSTP2x_LcRfid_SetData')?.inParams).toMatchObject({
        rfidRgnType: '1',
        rfidDataFmt: '2',
        data: EPC_A,
      });
      expect(fake.state.calls.find((call) => call.funcName === 'web_DSTP2x_LcDraw_SetTextFontSize')?.inParams).toMatchObject({ fontSize: '1.0' });
    });
  });

  describe('tras un reinicio de la estación', () => {
    it('lo que estaba en envío queda "requiere revisión" y lo pendiente se cancela', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'we-print-'));
      const dbPath = join(dir, 'estacion.db');
      try {
        const db = openDatabase(dbPath);
        const repo = new JobsRepository(db);
        const jobId = repo.insertJob({
          idempotencyKey: 'clave-reinicio',
          payloadHash: 'x',
          mode: 'real',
          printerLabel: 'Impresora 1',
          templateId: TEMPLATE,
          items: [
            { fields: { reference: 'A' }, epc: EPC_A, epcSource: 'manual' },
            { fields: { reference: 'B' }, epc: EPC_B, epcSource: 'manual' },
          ],
        });
        repo.updateJob(jobId, 'processing');
        repo.updateItem(repo.item(jobId, 1)!, { status: 'sending', sentAt: new Date().toISOString() });
        db.close();

        app = await createApp({ dbPath });
        const res = await request(app.getHttpServer()).get(`/api/jobs/${jobId}`).expect(200);
        expect(res.body.status).toBe('needs_review');
        expect(res.body.items[0].status).toBe('needs_review');
        expect(res.body.items[0].message).toContain('La estación se detuvo mientras se enviaba esta etiqueta');
        expect(res.body.items[1].status).toBe('cancelled');
      } finally {
        await app?.close();
        app = undefined as unknown as INestApplication;
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});
