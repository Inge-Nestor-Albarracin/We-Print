import { describe, expect, it } from 'vitest';
import { Dstp2xClient } from '../src/core/client';
import { Station } from '../src/core/station';
import { MemoryStore } from '../src/core/store';
import { BULK, downTransport, EPC_A, EPC_B, EPC_ONLY, fakeTransport, fakeModule, job, printerId, realStation, settle, TEMPLATE } from './helpers';

describe('estación en el navegador · servicio DSTP2x (falso)', () => {
  it('graba el EPC en el banco EPC en hexadecimal, dibuja la etiqueta y lee TID y EPC', async () => {
    const { fake, station } = await realStation();
    const created = await station.createJob(job(await printerId(station), [{ reference: 'Caja 01', epc: EPC_A }]));
    const done = await settle(station, created.id);

    expect(done.items[0]!.status).toBe('printer_verified');
    expect(done.items[0]!.printerTid).toMatch(/^E280B12A/);
    expect(done.printerSerial).toBe('FAKE-753-0001');
    expect(fake.state.calls.find((call) => call.funcName === 'web_DSTP2x_LcRfid_SetData')?.inParams).toMatchObject({
      rfidRgnType: '1',
      rfidDataFmt: '2',
      data: EPC_A,
    });
    expect(fake.state.calls.find((call) => call.funcName === 'web_DSTP2x_PrintLc')?.inParams).toMatchObject({ outFileType: '0', rfidReadType: '3' });
    const settings = fake.state.calls.filter((call) =>
      ['web_DSTP2x_SetPrnEmulation', 'web_DSTP2x_SetImgDpi', 'web_DSTP2x_CreateLabelContext'].includes(call.funcName),
    );
    expect(settings.map((call) => call.inParams)).toEqual([
      expect.objectContaining({ emulation: '1' }),
      expect.objectContaining({ dpi: '2' }),
      { width: '30', height: '15' },
    ]);
    expect(fake.state.printed).toHaveLength(1);
    expect(fake.state.printed[0]!.barcodes).toEqual([{ codeType: '71', data: EPC_A }]);
    expect(fake.state.calls.slice(-2).map((call) => call.funcName)).toEqual(['web_DSTP2x_DeleteLabelContext', 'web_DSTP2x_DisconnDev']);
  });

  it('la carga masiva imprime sólo el QR centrado y aplica el ajuste de posición', async () => {
    const { fake, station } = await realStation();
    await station.setPrintOffset({ xMm: 3, yMm: 0.5 });
    const created = await station.createJob({
      idempotencyKey: 'clave-masiva-qr',
      printerId: await printerId(station),
      templateId: BULK,
      sourceName: 'lote.xlsx',
      items: [{ fields: { qr: 'https://ejemplo.com/a/1', reference: 'No se imprime' }, epc: EPC_A, epcSource: 'import' }],
    });
    const done = await settle(station, created.id);
    expect(done).toMatchObject({ status: 'completed', sourceName: 'lote.xlsx' });
    expect(fake.state.printed[0]).toMatchObject({ texts: [], barcodes: [{ codeType: '58', data: 'https://ejemplo.com/a/1' }] });
    expect(fake.state.calls.find((call) => call.funcName === 'web_DSTP2x_Lbl_DrawBarCode')?.inParams).toMatchObject({ x: '12.5', y: '2.5' });
  });

  it('nunca envía dos peticiones a la vez al servicio del fabricante', async () => {
    const { fake, station } = await realStation({ delayMs: 5 });
    const id = await printerId(station);
    await Promise.all([station.printerStatus(id), station.printerStatus(id), station.listPrinters()]);
    expect(fake.state.maxConcurrent).toBe(1);
  });

  it('si la impresora no confirma a tiempo, marca «requiere revisión» y no reintenta', async () => {
    const { fake, station } = await realStation({ printDelayMs: 1500 }, { printTimeoutMs: 200 });
    const created = await station.createJob(job(await printerId(station), [{ reference: 'A', epc: EPC_A }, { reference: 'B', epc: EPC_B }]));
    const done = await settle(station, created.id);
    expect(done.status).toBe('needs_review');
    expect(done.items[0]!.message).toContain('Compruebe el tag con el lector antes de reimprimir.');
    expect(done.items[1]!.status).toBe('cancelled');
    expect(fake.state.calls.filter((call) => call.funcName === 'web_DSTP2x_PrintLc')).toHaveLength(1);
  });

  it('VOID: informa en español y no marca la etiqueta como impresa', async () => {
    const { station } = await realStation({ rfid: 'void' });
    const created = await station.createJob(job(await printerId(station), [{ reference: 'A', epc: EPC_A }]));
    const done = await settle(station, created.id);
    expect(done.items[0]).toMatchObject({ status: 'failed', sdkCode: String(0x2850000) });
    expect(done.items[0]!.message).toBe(`La impresora informó un error (código ${0x2850000}). Si salió alguna etiqueta marcada «VOID», retírela.`);
  });

  it('si no puede leer el chip tras imprimir, queda «requiere revisión»', async () => {
    const { station } = await realStation({ rfid: 'no-chip' });
    const created = await station.createJob(job(await printerId(station), [{ reference: 'A', epc: EPC_A }]));
    const done = await settle(station, created.id);
    expect(done.items[0]!.status).toBe('needs_review');
    expect(done.items[0]!.message).toContain('Si se repite, calibre el RFID.');
  });

  it('EPC distinto: registra ambos valores y detiene el lote', async () => {
    const { station } = await realStation({ rfid: 'mismatch' });
    const created = await station.createJob(job(await printerId(station), [{ reference: 'A', epc: EPC_A }, { reference: 'B', epc: EPC_B }]));
    const done = await settle(station, created.id);
    expect(done.items[0]!.status).toBe('epc_mismatch');
    expect(done.items[0]!.printerEpc).not.toBe(EPC_A);
    expect(done.items[1]!.status).toBe('cancelled');
  });

  it('no envía la orden si la impresora no está lista', async () => {
    const { fake, station } = await realStation();
    const created = await station.createJob(job(await printerId(station, 1), [{ reference: 'A', epc: EPC_A }]));
    const done = await settle(station, created.id);
    expect(done.items[0]!.message).toContain('La impresora no está lista: Sin papel');
    expect(fake.state.calls.some((call) => call.funcName === 'web_DSTP2x_PrintLc')).toBe(false);
  });

  it('la vista previa usa el modo imagen del SDK y no imprime', async () => {
    const { fake, station } = await realStation();
    const preview = await station.preview({ printerId: await printerId(station), templateId: TEMPLATE, fields: { reference: 'Caja' }, epc: EPC_A });
    expect(preview.mimeType).toBe('image/png');
    expect(fake.state.calls.find((call) => call.funcName === 'web_DSTP2x_SetLcPrnMode')?.inParams).toMatchObject({ prnMode: '3' });
    expect(fake.state.printed).toHaveLength(0);
  });

  it('solo modificar EPC graba el chip imprimiendo sólo el punto mínimo', async () => {
    const { fake, station } = await realStation();
    const created = await station.createJob(job(await printerId(station), [{ epc: EPC_A }], EPC_ONLY));
    const done = await settle(station, created.id);
    expect(done.items[0]!.status).toBe('printer_verified');
    expect(fake.state.printed).toEqual([expect.objectContaining({ epc: EPC_A, texts: ['.'], barcodes: [] })]);
  });

  it('mueve el papel, calibra y reinicia la impresora elegida', async () => {
    const { fake, station } = await realStation();
    const id = await printerId(station);
    await station.movePaper(id, 'backward', 2.5);
    await station.calibrate(id, 'label');
    await station.restartPrinter(id);
    expect(fake.state.paperMoves).toEqual([expect.objectContaining({ direction: 'backward', distance: 2.5 })]);
    expect(fake.state.calibrations).toEqual([expect.objectContaining({ target: 'label' })]);
    expect(fake.state.restarts).toHaveLength(1);
  });

  it('consulta el estado traducido al español', async () => {
    const { station } = await realStation();
    const status = await station.printerStatus(await printerId(station, 1));
    expect(status).toMatchObject({ serialNumber: 'FAKE-753-0002', ready: false });
    expect(status.summary).toContain('Sin papel');
  });

  it('con el servicio cerrado o bloqueado explica qué revisar', async () => {
    const station = await Station.open({ store: new MemoryStore(), transport: downTransport });
    await station.setMode('real');
    await expect(station.listPrinters()).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      message: expect.stringContaining('acceso a la red local'),
    });
  });

  it('rechaza una respuesta que no corresponde a la petición', async () => {
    const client = new Dstp2xClient('http://127.0.0.1:9001/', 1000, async () => ({
      status: 200,
      body: JSON.stringify({ seqNo: 'otro', rtnCode: '0', outParams: {} }),
    }));
    await expect(client.call('web_DSTP2x_GetLibVersion')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('traduce el rtnCode del SDK al español', async () => {
    const fake = fakeModule.createFakeDstp2x({ devices: [] });
    const client = new Dstp2xClient('http://127.0.0.1:9001/', 1000, fakeTransport(fake));
    await expect(client.call('web_DSTP2x_EnumDev', { enumType: '1' })).rejects.toMatchObject({ code: 'SDK_ERROR', sdkCode: String(0x5000001) });
  });

  it('imprime en una impresora por cable de red conectando por IP y puerto', async () => {
    const network = {
      devName: 'tcp://192.168.1.50:9100',
      name: 'DLR-753Pro',
      sn: 'FAKE-753-RED',
      fw: 'FAKE 2.0.1',
      status: { isReady: '1', mainStatusCode: '1', warnCode: '', errorCode: '', prtStatusDesc: 'Device is idle' },
    };
    const { fake, station } = await realStation({ devices: [network] });
    expect((await station.setNetworkPrinters('192.168.1.50')).networkPrinters).toEqual(['192.168.1.50:9100']);

    const list = await station.listPrinters();
    expect(list.printers).toEqual([expect.objectContaining({ port: 'RED', label: 'Impresora de red 192.168.1.50:9100' })]);
    const done = await settle(station, (await station.createJob(job(list.printers[0]!.id, [{ reference: 'Red', epc: EPC_A }]))).id);

    expect(done.items[0]!.status).toBe('printer_verified');
    expect(done.printerSerial).toBe('FAKE-753-RED');
    expect(fake.state.calls.find((call) => call.funcName === 'web_DSTP2x_ConnNetworkDev')?.inParams).toEqual({ ipPort: '192.168.1.50:9100' });
    expect(fake.state.calls.find((call) => call.funcName === 'web_DSTP2x_SetCommTimeout')?.inParams).toMatchObject({ commType: '2' });
    expect(fake.state.calls.some((call) => call.funcName === 'web_DSTP2x_ConnEnumeratedDev')).toBe(false);
  });

  it('si la impresora de red no responde, el estado lo dice en español', async () => {
    const { station } = await realStation({ devices: [] });
    await station.setNetworkPrinters('192.168.1.99:9100');
    const id = await printerId(station);
    await expect(station.printerStatus(id)).rejects.toMatchObject({ code: 'SDK_ERROR', sdkCode: '25198597' });
  });

  it('valida y recuerda las impresoras de red', async () => {
    const store = new MemoryStore();
    const station = await Station.open({ store });
    expect((await station.setNetworkPrinters(' 10.0.0.5:9101, 10.0.0.6 ,10.0.0.5:9101')).networkPrinters).toEqual(['10.0.0.5:9101', '10.0.0.6:9100']);
    for (const bad of ['300.1.1.1', '10.0.0.5:0', '10.0.0.5:70000', 'http://10.0.0.5', '10.0.0.5:9100/x']) {
      await expect(station.setNetworkPrinters(bad)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    }
    expect((await Station.open({ store })).getMode().networkPrinters).toEqual(['10.0.0.5:9101', '10.0.0.6:9100']);
    expect((await station.setNetworkPrinters('')).networkPrinters).toEqual([]);
  });
});
