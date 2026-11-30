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
import { JobsService } from '../src/jobs/jobs.service';
import { BULK_TEMPLATE } from '../src/labels/label-layout';
import { type FakeDstp2x, fakeModule } from './helpers/fake-dstp2x';

const EPC = '7E5700000000000000000001';

async function createApp(overrides: Partial<StationConfig> = {}): Promise<INestApplication> {
  const config: StationConfig = { ...loadConfig({}), dstpTimeoutMs: 2000, dbPath: ':memory:', ...overrides };
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(config, { serveWeb: false })] }).compile();
  const app = configureApp(moduleRef.createNestApplication({ logger: false }), config);
  await app.init();
  return app;
}

describe('Ajuste de posición de impresión', () => {
  let app: INestApplication | undefined;
  let fake: FakeDstp2x | undefined;

  beforeAll(() => Logger.overrideLogger(false));
  afterEach(async () => {
    await app?.close();
    await fake?.stop();
    app = undefined;
    fake = undefined;
  });

  it('desplaza el QR los milímetros indicados al imprimir y en la vista previa', async () => {
    fake = fakeModule.createFakeDstp2x();
    const { url } = await fake.start();
    app = await createApp({ dstpServiceUrl: url });
    const server = app.getHttpServer();
    await request(server).put('/api/mode').send({ mode: 'real' }).expect(200);
    const saved = await request(server).put('/api/settings/print-offset').send({ xMm: '2,5', yMm: 1 }).expect(200);
    expect(saved.body).toEqual({ xMm: 2.5, yMm: 1 });

    const printerId = (await request(server).get('/api/printers').expect(200)).body.printers[0].id;
    await request(server)
      .post('/api/preview')
      .send({ printerId, templateId: BULK_TEMPLATE.id, fields: { qr: 'QR-1' }, epc: EPC })
      .expect(201);
    await request(server)
      .post('/api/jobs')
      .send({ idempotencyKey: 'clave-ajuste', printerId, templateId: BULK_TEMPLATE.id, items: [{ fields: { qr: 'QR-1' }, epc: EPC }] })
      .expect(201);
    await app.get(JobsService).whenIdle();

    const draws = fake.state.calls.filter((call) => call.funcName === 'web_DSTP2x_Lbl_DrawBarCode');
    // Centrado en 9,5 / 2 mm más el ajuste: 12 / 3 mm, tanto en la vista previa como en la impresión.
    expect(draws.map((call) => [call.inParams.x, call.inParams.y])).toEqual([
      ['12', '3'],
      ['12', '3'],
    ]);
  });

  it.each([
    [{ xMm: 6, yMm: 0 }, 'El ajuste horizontal debe ser un número entre -5 y 5 mm.'],
    [{ xMm: 0, yMm: 'abajo' }, 'El ajuste vertical debe ser un número entre -5 y 5 mm.'],
  ])('rechaza valores fuera de rango (%#)', async (body, message) => {
    app = await createApp();
    const res = await request(app.getHttpServer()).put('/api/settings/print-offset').send(body).expect(400);
    expect(res.body.message).toBe(message);
  });

  it('se conserva al reiniciar la estación', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'we-print-ajuste-'));
    try {
      app = await createApp({ dbPath: join(dir, 'estacion.db') });
      expect((await request(app.getHttpServer()).get('/api/settings/print-offset').expect(200)).body).toEqual({ xMm: 0, yMm: 0 });
      await request(app.getHttpServer()).put('/api/settings/print-offset').send({ xMm: -1.25, yMm: 0.5 }).expect(200);
      await app.close();

      app = await createApp({ dbPath: join(dir, 'estacion.db') });
      expect((await request(app.getHttpServer()).get('/api/settings/print-offset').expect(200)).body).toEqual({ xMm: -1.3, yMm: 0.5 });
    } finally {
      await app?.close();
      app = undefined;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
