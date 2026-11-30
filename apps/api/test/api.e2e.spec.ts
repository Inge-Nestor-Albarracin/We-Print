import type { INestApplication } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { configureApp } from '../src/app.factory';
import { AppModule } from '../src/app.module';
import { loadConfig, type StationConfig } from '../src/config';
import { closedPortUrl, type FakeDstp2x, fakeModule } from './helpers/fake-dstp2x';

async function createApp(overrides: Partial<StationConfig> = {}): Promise<INestApplication> {
  const config: StationConfig = { ...loadConfig({}), dstpTimeoutMs: 2000, dbPath: ':memory:', ...overrides };
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(config, { serveWeb: false })] }).compile();
  const app = configureApp(moduleRef.createNestApplication({ logger: false }), config);
  await app.init();
  return app;
}

describe('API local de la estación', () => {
  let app: INestApplication;

  beforeAll(() => Logger.overrideLogger(false));
  afterEach(async () => {
    await app?.close();
  });

  it('arranca en modo simulador por defecto', async () => {
    app = await createApp();
    const res = await request(app.getHttpServer()).get('/api/mode').expect(200);
    expect(res.body.mode).toBe('simulator');
  });

  it('lista impresoras sin exponer la cadena interna del dispositivo', async () => {
    app = await createApp();
    const res = await request(app.getHttpServer()).get('/api/printers').expect(200);
    expect(res.body.printers).toHaveLength(2);
    expect(JSON.stringify(res.body)).not.toContain('usb://');
    expect(res.body.printers[0]).toEqual({
      id: expect.stringMatching(/^[0-9a-f]{16}$/),
      position: 1,
      label: 'DASCOM DLR-753Pro',
      port: 'USB',
    });
  });

  it('consulta el estado de la impresora elegida y lo traduce al español', async () => {
    app = await createApp();
    const server = app.getHttpServer();
    const list = await request(server).get('/api/printers').expect(200);
    const second = list.body.printers[1];

    const res = await request(server).get(`/api/printers/${second.id}/status`).expect(200);

    expect(res.body.serialNumber).toBe('SIM-753-0002');
    expect(res.body.position).toBe(2);
    expect(res.body.ready).toBe(false);
    expect(res.body.summary).toBe('No está lista: Sin papel');
    expect(res.body.statuses).toContainEqual({ code: 2003, severity: 'error', text: 'Sin papel' });
  });

  it('responde 404 en español si la impresora no está en la lista actual', async () => {
    app = await createApp();
    const res = await request(app.getHttpServer()).get('/api/printers/desconocida/status').expect(404);
    expect(res.body).toEqual({
      code: 'PRINTER_NOT_FOUND',
      message: 'La impresora seleccionada no está en la lista actual. Vuelva a buscar impresoras.',
    });
  });

  it('rechaza un modo no válido con un mensaje en español', async () => {
    app = await createApp();
    const res = await request(app.getHttpServer()).put('/api/mode').send({ mode: 'produccion' }).expect(400);
    expect(res.body.message).toBe('El modo debe ser "simulator" o "real".');
  });

  it('en modo real con el servicio caído muestra el error en español (503)', async () => {
    app = await createApp({ dstpServiceUrl: await closedPortUrl() });
    const server = app.getHttpServer();
    await request(server).put('/api/mode').send({ mode: 'real' }).expect(200);

    const res = await request(server).get('/api/printers').expect(503);

    expect(res.body.code).toBe('SERVICE_UNAVAILABLE');
    expect(res.body.message).toContain('No se pudo contactar con el servicio de impresión DSTP2x');
    expect(res.body.message).toContain('DSTP2xWebPrtServer.exe');
  });

  describe('modo real contra el servicio DSTP2x falso', () => {
    let fake: FakeDstp2x;

    beforeEach(async () => {
      fake = fakeModule.createFakeDstp2x();
    });
    afterEach(async () => {
      await fake.stop();
    });

    it('con dos equipos devuelve los datos del que eligió el operario', async () => {
      const { url } = await fake.start();
      app = await createApp({ dstpServiceUrl: url });
      const server = app.getHttpServer();
      await request(server).put('/api/mode').send({ mode: 'real' }).expect(200);
      const list = await request(server).get('/api/printers').expect(200);
      expect(list.body.printers).toHaveLength(2);

      const first = await request(server).get(`/api/printers/${list.body.printers[0].id}/status`).expect(200);
      const second = await request(server).get(`/api/printers/${list.body.printers[1].id}/status`).expect(200);

      expect(first.body.serialNumber).toBe('FAKE-753-0001');
      expect(first.body.summary).toBe('Lista para imprimir');
      expect(second.body.serialNumber).toBe('FAKE-753-0002');
      expect(second.body.summary).toBe('No está lista: Sin papel; Papel casi agotado');
    });

    it('al cambiar de modo invalida la lista anterior', async () => {
      const { url } = await fake.start();
      app = await createApp({ dstpServiceUrl: url });
      const server = app.getHttpServer();
      const list = await request(server).get('/api/printers').expect(200);
      await request(server).put('/api/mode').send({ mode: 'real' }).expect(200);
      await request(server).get(`/api/printers/${list.body.printers[0].id}/status`).expect(404);
      expect(fake.state.calls).toHaveLength(0);
    });
  });

  describe('acceso restringido a la propia estación', () => {
    it('rechaza peticiones con un Origin ajeno', async () => {
      app = await createApp();
      const res = await request(app.getHttpServer()).get('/api/printers').set('Origin', 'https://pagina-ajena.example').expect(403);
      expect(res.body.message).toBe('Origen no autorizado para operar la estación.');
    });

    it('acepta el origen del servidor de desarrollo', async () => {
      app = await createApp();
      await request(app.getHttpServer()).get('/api/mode').set('Origin', 'http://localhost:5173').expect(200);
    });

    it('rechaza un Host que no es loopback', async () => {
      app = await createApp();
      const res = await request(app.getHttpServer()).get('/api/mode').set('Host', 'estacion.example:4100').expect(403);
      expect(res.body.message).toBe('La estación sólo acepta conexiones desde este mismo equipo.');
    });
  });
});
