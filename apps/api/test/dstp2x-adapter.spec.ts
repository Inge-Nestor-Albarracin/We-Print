import { Logger } from '@nestjs/common';
import { StationError } from '../src/errors/station-error';
import { Dstp2xAdapter } from '../src/printers/dstp2x/dstp2x-adapter';
import { Dstp2xClient } from '../src/printers/dstp2x/dstp2x-client';
import { closedPortUrl, type FakeDstp2x, fakeModule } from './helpers/fake-dstp2x';

describe('Dstp2xAdapter contra el servicio DSTP2x falso', () => {
  let fake: FakeDstp2x;
  let adapter: Dstp2xAdapter;

  beforeAll(() => {
    Logger.overrideLogger(false);
  });

  beforeEach(async () => {
    fake = fakeModule.createFakeDstp2x();
    const { url } = await fake.start();
    adapter = new Dstp2xAdapter(new Dstp2xClient(url, 2000));
  });

  afterEach(async () => {
    await fake.stop();
  });

  it('enumera las dos impresoras USB con una etiqueta legible', async () => {
    const devices = await adapter.enumerate();
    expect(devices.map((device) => device.label)).toEqual(['DASCOM DLR-753Pro', 'DASCOM DLR-753Pro']);
    expect(devices.every((device) => device.port === 'USB')).toBe(true);
    expect(fake.state.calls.map((call) => call.funcName)).toEqual(['web_DSTP2x_SetLibLang', 'web_DSTP2x_EnumDev']);
    expect(fake.state.calls[0]?.inParams).toEqual({ language: '1' });
  });

  it('respeta la elección: con dos equipos conecta exactamente al seleccionado', async () => {
    const devices = await adapter.enumerate();
    const second = devices[1]!;

    const info = await adapter.getInfo(second.deviceName);

    const connect = fake.state.calls.find((call) => call.funcName === 'web_DSTP2x_ConnEnumeratedDev');
    expect(connect?.inParams).toEqual({ devName: second.deviceName });
    expect(info.serialNumber).toBe('FAKE-753-0002');
    expect(info.model).toBe('DLR-753Pro');
    expect(info.firmware).toBe('FAKE 2.0.1');
    expect(info.ready).toBe(false);
    expect(info.errorCodes).toEqual([2003]);
    expect(info.warningCodes).toEqual([1000]);
    expect(fake.state.handles.size).toBe(0);
  });

  it('desconecta aunque falle la consulta de estado y conserva el error original', async () => {
    const [first] = await adapter.enumerate();
    fake.state.failFunctions['web_DSTP2x_GetPrtStatus'] = String(0x1804005);

    const error = await adapter.getInfo(first!.deviceName).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(StationError);
    expect((error as StationError).code).toBe('SDK_ERROR');
    expect((error as StationError).message).toBe('La impresora no respondió por USB (código 25182213).');
    expect(fake.state.calls.at(-1)?.funcName).toBe('web_DSTP2x_DisconnDev');
    expect(fake.state.handles.size).toBe(0);
  });

  it('si el servicio se reinició, vuelve a enumerar y reintenta la conexión una vez', async () => {
    const [first] = await adapter.enumerate();
    // Un servicio nuevo no tiene la lista interna de enumeración.
    const restarted = fakeModule.createFakeDstp2x();
    const { url } = await restarted.start();
    const freshAdapter = new Dstp2xAdapter(new Dstp2xClient(url, 2000));
    try {
      const info = await freshAdapter.getInfo(first!.deviceName);
      expect(info.serialNumber).toBe('FAKE-753-0001');
      expect(restarted.state.calls.map((call) => call.funcName).slice(0, 4)).toEqual([
        'web_DSTP2x_ConnEnumeratedDev',
        'web_DSTP2x_SetLibLang',
        'web_DSTP2x_EnumDev',
        'web_DSTP2x_ConnEnumeratedDev',
      ]);
    } finally {
      await restarted.stop();
    }
  });

  it('sin impresoras conectadas devuelve una lista vacía en lugar de un error', async () => {
    fake.state.devices.length = 0;
    await expect(adapter.enumerate()).resolves.toEqual([]);
  });

  it('nunca envía dos peticiones a la vez al servicio del fabricante', async () => {
    fake.state.delayMs = 30;
    const devices = await adapter.enumerate();
    await Promise.all([
      adapter.getInfo(devices[0]!.deviceName),
      adapter.getInfo(devices[1]!.deviceName),
      adapter.enumerate(),
    ]);
    expect(fake.state.maxConcurrent).toBe(1);
  });

  it('informa en español cuando el servicio no está en marcha', async () => {
    const downAdapter = new Dstp2xAdapter(new Dstp2xClient(await closedPortUrl(), 2000));
    const error = (await downAdapter.enumerate().catch((caught: unknown) => caught)) as StationError;
    expect(error.code).toBe('SERVICE_UNAVAILABLE');
    expect(error.message).toMatch(/^No se pudo contactar con el servicio de impresión DSTP2x en http:\/\/127\.0\.0\.1:\d+\/\. Compruebe que DSTP2xWebPrtServer\.exe está en ejecución/);
  });

  it('informa en español cuando el servicio no responde a tiempo', async () => {
    const slow = fakeModule.createFakeDstp2x({ delayMs: 400 });
    const { url } = await slow.start();
    try {
      const timeoutAdapter = new Dstp2xAdapter(new Dstp2xClient(url, 100));
      const error = (await timeoutAdapter.enumerate().catch((caught: unknown) => caught)) as StationError;
      expect(error.code).toBe('SERVICE_TIMEOUT');
      expect(error.message).toContain('El servicio de impresión no respondió');
    } finally {
      await slow.stop();
    }
  });
});
