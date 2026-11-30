import { describe, expect, it } from 'vitest';
import { MemoryStore } from '../src/core/store';
import { EPC_A, EPC_B, EPC_ONLY, job, printerId, settle, simulatorStation, TEMPLATE } from './helpers';

function decodeBase64(base64: string): string {
  return new TextDecoder().decode(Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)));
}

describe('estación en el navegador · simulador', () => {
  it('arranca en modo simulador y lista impresoras sin exponer la cadena interna', async () => {
    const station = await simulatorStation();
    expect(station.getMode()).toMatchObject({ mode: 'simulator', serviceUrl: 'http://127.0.0.1:9001/' });
    const list = await station.listPrinters();
    expect(list.printers).toHaveLength(2);
    expect(JSON.stringify(list)).not.toContain('usb://');
    expect(list.printers[0]!.id).toMatch(/^[0-9a-f]{16}$/);
  });

  it('imprime dos etiquetas y la impresora verifica los EPC', async () => {
    const station = await simulatorStation();
    const created = await station.createJob(job(await printerId(station), [{ reference: 'A', epc: EPC_A }, { reference: 'B', epc: EPC_B }]));
    expect(created.replayed).toBe(false);
    const done = await settle(station, created.id);
    expect(done.status).toBe('completed');
    expect(done.items.map((item) => item.status)).toEqual(['printer_verified', 'printer_verified']);
    expect(done.items[0]!.printerTid).toMatch(/^E2801190[0-9A-F]{16}$/);
  });

  it('un doble envío con la misma clave devuelve el mismo trabajo; con otros datos, conflicto', async () => {
    const station = await simulatorStation();
    const body = job(await printerId(station), [{ reference: 'A', epc: EPC_A }]);
    const first = await station.createJob(body);
    const again = await station.createJob(body);
    expect(again).toMatchObject({ id: first.id, replayed: true });
    await expect(station.createJob({ ...body, items: [{ fields: { reference: 'B' }, epc: EPC_B }] })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    await station.whenIdle();
    expect(station.listJobs()).toHaveLength(1);
  });

  it('si falla la grabación detiene el lote y no envía las siguientes', async () => {
    const station = await simulatorStation();
    const created = await station.createJob(
      job(await printerId(station), [{ reference: 'A', epc: 'BAD000000000000000000001' }, { reference: 'B', epc: EPC_B }]),
    );
    const done = await settle(station, created.id);
    expect(done.status).toBe('stopped');
    expect(done.items[0]).toMatchObject({ status: 'failed', sdkCode: String(0x2850000) });
    expect(done.items[1]!.status).toBe('cancelled');
  });

  it('no envía nada a una impresora que no está lista', async () => {
    const station = await simulatorStation();
    const created = await station.createJob(job(await printerId(station, 1), [{ reference: 'A', epc: EPC_A }]));
    const done = await settle(station, created.id);
    expect(done.items[0]!.status).toBe('failed');
    expect(done.items[0]!.message).toContain('No salió ninguna etiqueta.');
  });

  it('valida los datos en español antes de crear el trabajo', async () => {
    const station = await simulatorStation();
    await expect(station.createJob(job(await printerId(station), [{ reference: 'A', epc: 'XYZ' }]))).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
      message: expect.stringMatching(/^Línea 1: /),
    });
    await expect(station.createJob(job('no-existe', [{ reference: 'A', epc: EPC_A }]))).rejects.toMatchObject({ code: 'PRINTER_NOT_FOUND' });
  });

  it('registra la lectura de la pistola y la verificación por escaneo con EPC repetidos', async () => {
    const station = await simulatorStation();
    const created = await station.createJob(
      job(await printerId(station), [{ reference: 'A', epc: EPC_A }, { reference: 'A2', epc: EPC_A }], TEMPLATE),
    );
    await settle(station, created.id);
    const first = await station.scanJob(created.id, EPC_A.toLowerCase());
    const second = await station.scanJob(created.id, EPC_A);
    expect([first.line, second.line]).toEqual([1, 2]);
    const verified = await station.verifyItem(created.id, 1, EPC_B);
    expect(verified.items[0]!.reader).toMatchObject({ epc: EPC_B, match: false });
    await expect(station.scanJob(created.id, EPC_B)).rejects.toMatchObject({ code: 'JOB_NOT_FOUND' });
  });

  it('«Detener lote» termina la etiqueta en curso y cancela el resto', async () => {
    const station = await simulatorStation();
    const rows = Array.from({ length: 5 }, (_, index) => ({ reference: `R${index}`, epc: `7E57${String(index).padStart(20, '0')}` }));
    const created = await station.createJob(job(await printerId(station), rows));
    station.stopJob(created.id);
    expect(station.getJob(created.id).stopRequested).toBe(true);
    const done = await settle(station, created.id);
    expect(done.status).toBe('stopped');
    // La primera puede estar ya en camino cuando llega la orden: se termina; el resto no se envía.
    expect(['printer_verified', 'cancelled']).toContain(done.items[0]!.status);
    expect(done.items.slice(1).every((item) => item.status === 'cancelled')).toBe(true);
    expect(() => station.stopJob(created.id)).toThrow('ya terminó');
  });

  it('solo modificar EPC no exige referencia', async () => {
    const station = await simulatorStation();
    const created = await station.createJob(job(await printerId(station), [{ epc: EPC_A }], EPC_ONLY));
    const done = await settle(station, created.id);
    expect(done).toMatchObject({ templateKind: 'encode', status: 'completed' });
  });

  it('genera la vista previa simulada como SVG', async () => {
    const station = await simulatorStation();
    const preview = await station.preview({ printerId: await printerId(station), templateId: TEMPLATE, fields: { reference: 'Ñandú' }, epc: EPC_A });
    expect(preview.mimeType).toBe('image/svg+xml');
    expect(decodeBase64(preview.base64)).toContain('Ñandú');
  });

  it('guarda modo y ajuste de posición, y valida sus límites', async () => {
    const store = new MemoryStore();
    const station = await simulatorStation(store);
    await station.setMode('real');
    expect(await station.setPrintOffset({ xMm: '2,5', yMm: -1.25 })).toEqual({ xMm: 2.5, yMm: -1.3 });
    await expect(station.setPrintOffset({ xMm: 6, yMm: 0 })).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    await expect(station.setMode('otro')).rejects.toThrow('El modo debe ser');
    const reopened = await simulatorStation(store);
    expect(reopened.getMode().mode).toBe('real');
    expect(reopened.getPrintOffset()).toEqual({ xMm: 2.5, yMm: -1.3 });
  });

  it('sólo admite la dirección del servicio en este mismo equipo', async () => {
    const station = await simulatorStation();
    await expect(station.setServiceUrl('http://192.168.1.20:9001/')).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    await expect(station.setServiceUrl('https://127.0.0.1:9001/')).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect((await station.setServiceUrl('http://localhost:9010')).serviceUrl).toBe('http://localhost:9010/');
  });

  it('control del papel: límites de distancia y de retroceso acumulado', async () => {
    const station = await simulatorStation();
    const id = await printerId(station);
    await expect(station.movePaper(id, 'backward', 0.2)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    await expect(station.movePaper(id, 'up', 5)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect((await station.movePaper(id, 'backward', 20)).message).toBe('Papel retrocedido 20 mm (simulado).');
    await expect(station.movePaper(id, 'backward', 15)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await station.calibrate(id, 'rfid')).message).toBe('Calibración RFID terminada (simulada).');
    await station.movePaper(id, 'backward', 15);
  });

  it('no deja mover el papel mientras se imprime un lote en esa impresora', async () => {
    const station = await simulatorStation();
    const id = await printerId(station);
    const created = await station.createJob(job(id, [{ reference: 'A', epc: EPC_A }]));
    await expect(station.movePaper(id, 'forward', 5)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(station.hasActiveJobs()).toBe(true);
    await settle(station, created.id);
    expect(station.hasActiveJobs()).toBe(false);
  });
});
