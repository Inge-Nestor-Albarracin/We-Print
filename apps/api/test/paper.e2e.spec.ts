import type { INestApplication } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { configureApp } from '../src/app.factory';
import { AppModule } from '../src/app.module';
import { loadConfig, type StationConfig } from '../src/config';
import { JobsService } from '../src/jobs/jobs.service';
import { BULK_TEMPLATE } from '../src/labels/label-layout';
import { type FakeDstp2x, fakeModule } from './helpers/fake-dstp2x';

async function createApp(overrides: Partial<StationConfig> = {}): Promise<INestApplication> {
  const config: StationConfig = { ...loadConfig({}), dstpTimeoutMs: 2000, dbPath: ':memory:', ...overrides };
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(config, { serveWeb: false })] }).compile();
  const app = configureApp(moduleRef.createNestApplication({ logger: false }), config);
  await app.init();
  return app;
}

describe('Control del papel', () => {
  let app: INestApplication | undefined;
  let fake: FakeDstp2x | undefined;

  beforeAll(() => Logger.overrideLogger(false));
  afterEach(async () => {
    await app?.close();
    await fake?.stop();
    app = undefined;
    fake = undefined;
  });

  async function realApp(options: Parameters<typeof fakeModule.createFakeDstp2x>[0] = {}) {
    fake = fakeModule.createFakeDstp2x(options);
    const { url } = await fake.start();
    app = await createApp({ dstpServiceUrl: url });
    await request(app.getHttpServer()).put('/api/mode').send({ mode: 'real' }).expect(200);
    const res = await request(app.getHttpServer()).get('/api/printers').expect(200);
    return { server: app.getHttpServer(), printerId: res.body.printers[0].id as string };
  }

  it('retrocede y avanza el rollo los milímetros indicados', async () => {
    const { server, printerId } = await realApp();
    const back = await request(server).post(`/api/printers/${printerId}/paper/move`).send({ direction: 'backward', distanceMm: '15' }).expect(201);
    expect(back.body.message).toBe('Papel retrocedido 15 mm.');
    const forward = await request(server).post(`/api/printers/${printerId}/paper/move`).send({ direction: 'forward', distanceMm: 2.5 }).expect(201);
    expect(forward.body.message).toBe('Papel avanzado 2,5 mm.');

    expect(fake!.state.paperMoves).toEqual([
      expect.objectContaining({ direction: 'backward', distance: 15 }),
      expect.objectContaining({ direction: 'forward', distance: 2.5 }),
    ]);
    const call = fake!.state.calls.find((item) => item.funcName === 'web_DSTP2x_MovePaper');
    expect(call?.inParams).toMatchObject({ direction: '1', distance: '15' });
    expect(fake!.state.handles.size).toBe(0);
  });

  it.each([
    [{ direction: 'backward', distanceMm: 31 }, 'La distancia debe estar entre 0,5 y 30 mm.'],
    [{ direction: 'backward', distanceMm: 0 }, 'La distancia debe estar entre 0,5 y 30 mm.'],
    [{ direction: 'arriba', distanceMm: 5 }, 'Indique si el papel debe avanzar o retroceder.'],
  ])('valida la dirección y la distancia (%#)', async (body, message) => {
    const { server, printerId } = await realApp();
    const res = await request(server).post(`/api/printers/${printerId}/paper/move`).send(body).expect(400);
    expect(res.body.message).toBe(message);
    expect(fake!.state.paperMoves).toHaveLength(0);
  });

  it('calibra la etiqueta y la posición RFID', async () => {
    const { server, printerId } = await realApp();
    const label = await request(server).post(`/api/printers/${printerId}/paper/calibrate`).send({ target: 'label' }).expect(201);
    expect(label.body.message).toBe('Calibración de la etiqueta terminada.');
    const rfid = await request(server).post(`/api/printers/${printerId}/paper/calibrate`).send({ target: 'rfid' }).expect(201);
    expect(rfid.body.message).toBe('Calibración RFID terminada.');
    expect(fake!.state.calibrations.map((item) => item.target)).toEqual(['label', 'rfid']);
    await request(server).post(`/api/printers/${printerId}/paper/calibrate`).send({ target: 'cabezal' }).expect(400);
  });

  it('no deja mover el papel mientras se imprime un lote en esa impresora', async () => {
    const { server, printerId } = await realApp({ printDelayMs: 300 });
    await request(server)
      .post('/api/jobs')
      .send({
        idempotencyKey: 'clave-papel-ocupada',
        printerId,
        templateId: BULK_TEMPLATE.id,
        items: [{ fields: { qr: 'QR-1' }, epc: '7E5700000000000000000001' }],
      })
      .expect(201);

    const busy = await request(server).post(`/api/printers/${printerId}/paper/move`).send({ direction: 'backward', distanceMm: 5 }).expect(409);
    expect(busy.body.message).toContain('La impresora está imprimiendo un lote');
    await app!.get(JobsService).whenIdle();

    await request(server).post(`/api/printers/${printerId}/paper/move`).send({ direction: 'backward', distanceMm: 5 }).expect(201);
  });

  it('en el simulador responde sin tocar ninguna impresora', async () => {
    app = await createApp();
    const server = app.getHttpServer();
    const printerId = (await request(server).get('/api/printers').expect(200)).body.printers[0].id;
    const res = await request(server).post(`/api/printers/${printerId}/paper/move`).send({ direction: 'backward', distanceMm: 15 }).expect(201);
    expect(res.body.message).toBe('Papel retrocedido 15 mm (simulado).');
  });
});

describe('Impresora atascada en «reimpresión en curso»', () => {
  let app: INestApplication | undefined;
  let fake: FakeDstp2x | undefined;

  beforeAll(() => Logger.overrideLogger(false));
  afterEach(async () => {
    await app?.close();
    await fake?.stop();
    app = undefined;
    fake = undefined;
  });

  it('informa el estado, no envía más etiquetas y se recupera con «Reiniciar impresora»', async () => {
    fake = fakeModule.createFakeDstp2x({ rfid: 'stuck' });
    const { url } = await fake.start();
    app = await createApp({ dstpServiceUrl: url });
    const server = app.getHttpServer();
    await request(server).put('/api/mode').send({ mode: 'real' }).expect(200);
    const printerId = (await request(server).get('/api/printers').expect(200)).body.printers[0].id;
    const send = async (key: string) => {
      const created = await request(server)
        .post('/api/jobs')
        .send({ idempotencyKey: key, printerId, templateId: BULK_TEMPLATE.id, items: [{ fields: { qr: 'QR' }, epc: '7E5700000000000000000001' }] })
        .expect(201);
      await app!.get(JobsService).whenIdle();
      return (await request(server).get(`/api/jobs/${created.body.id}`).expect(200)).body.items[0];
    };

    // 1) El primer envío agota la espera del SDK: queda «requiere revisión» con el estado de la impresora.
    const first = await send('clave-atasco-1');
    expect(first.status).toBe('needs_review');
    expect(first.message).toContain('La impresora indica: Reimpresión en curso.');

    // 2) Mientras siga atascada, no se envía nada más.
    const printsBefore = fake.state.calls.filter((call) => call.funcName === 'web_DSTP2x_PrintLc').length;
    const second = await send('clave-atasco-2');
    expect(second.status).toBe('failed');
    expect(second.message).toContain('La impresora no está lista: Reimpresión en curso. No se envió la etiqueta.');
    expect(second.message).toContain('use «Reiniciar impresora» en Control del papel');
    expect(fake.state.calls.filter((call) => call.funcName === 'web_DSTP2x_PrintLc')).toHaveLength(printsBefore);

    // 3) Tras reiniciar (y con el chip respondiendo), vuelve a imprimir.
    const restart = await request(server).post(`/api/printers/${printerId}/paper/restart`).expect(201);
    expect(restart.body.message).toContain('Impresora reiniciada.');
    expect(fake.state.restarts).toHaveLength(1);
    fake.state.rfid = 'ok';
    expect((await send('clave-atasco-3')).status).toBe('printer_verified');
  });
});

describe('Límite de retroceso acumulado', () => {
  let app: INestApplication | undefined;
  let fake: FakeDstp2x | undefined;

  beforeAll(() => Logger.overrideLogger(false));
  afterEach(async () => {
    await app?.close();
    await fake?.stop();
    app = undefined;
    fake = undefined;
  });

  it('no deja retroceder más de 30 mm seguidos; calibrar o imprimir vuelve a permitirlo', async () => {
    fake = fakeModule.createFakeDstp2x();
    const { url } = await fake.start();
    app = await createApp({ dstpServiceUrl: url });
    const server = app.getHttpServer();
    await request(server).put('/api/mode').send({ mode: 'real' }).expect(200);
    const printerId = (await request(server).get('/api/printers').expect(200)).body.printers[0].id;
    const back = (distanceMm: number) => request(server).post(`/api/printers/${printerId}/paper/move`).send({ direction: 'backward', distanceMm });

    await back(15).expect(201);
    await back(15).expect(201);
    const blocked = await back(1).expect(409);
    expect(blocked.body.message).toContain('Ya se retrocedieron 30 mm desde la última impresión o calibración; el máximo es 30 mm.');
    expect(fake.state.paperMoves).toHaveLength(2);

    // Avanzar descuenta lo retrocedido.
    await request(server).post(`/api/printers/${printerId}/paper/move`).send({ direction: 'forward', distanceMm: 10 }).expect(201);
    await back(10).expect(201);
    await back(1).expect(409);

    // Calibrar la etiqueta restablece la referencia.
    await request(server).post(`/api/printers/${printerId}/paper/calibrate`).send({ target: 'label' }).expect(201);
    await back(15).expect(201);

    // Imprimir también.
    await back(15).expect(201);
    await request(server)
      .post('/api/jobs')
      .send({ idempotencyKey: 'clave-retroceso', printerId, templateId: BULK_TEMPLATE.id, items: [{ fields: { qr: 'QR' }, epc: '7E5700000000000000000001' }] })
      .expect(201);
    await app.get(JobsService).whenIdle();
    await back(15).expect(201);
  });
});
