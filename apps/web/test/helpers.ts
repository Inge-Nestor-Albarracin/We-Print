import { createRequire } from 'node:module';
import { TransportFailure, type Transport } from '../src/core/client';
import type { StationConfig } from '../src/core/config';
import { Station } from '../src/core/station';
import { MemoryStore, type StationStore } from '../src/core/store';

const require = createRequire(import.meta.url);

export interface FakeDstp2x {
  state: {
    devices: Array<{ devName: string; status: Record<string, string> }>;
    rfid: string;
    printDelayMs: number;
    failFunctions: Record<string, string>;
    calls: Array<{ funcName: string; inParams: Record<string, string> }>;
    printed: Array<{ devName: string; epc: string; texts: string[]; barcodes: Array<{ codeType: string; data: string }> }>;
    paperMoves: Array<{ devName: string; direction: 'forward' | 'backward'; distance: number }>;
    calibrations: Array<{ devName: string; target: 'label' | 'rfid' }>;
    restarts: string[];
    maxConcurrent: number;
  };
  call(body: string): Promise<string>;
}

export const fakeModule = require('../../../tools/fake-dstp2x/fake-dstp2x.cjs') as {
  createFakeDstp2x(options?: Record<string, unknown>): FakeDstp2x;
};

export const TEMPLATE = 'tag-uhf-30x15-v1';
export const EPC_ONLY = 'epc-only-30x15-v1';
export const BULK = 'qr-30x15-v2';
export const EPC_A = '7E5700000000000000000001';
export const EPC_B = '7E5700000000000000000002';

/** Transporte en memoria contra el servicio falso, con el mismo tiempo de espera que fetch. */
export function fakeTransport(fake: FakeDstp2x): Transport {
  return (_url, body, timeoutMs) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new TransportFailure('timeout', `sin respuesta en ${timeoutMs} ms`)), timeoutMs);
      fake.call(body).then(
        (text) => {
          clearTimeout(timer);
          resolve({ status: 200, body: text });
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
}

export const downTransport: Transport = async () => {
  throw new TransportFailure('connection', 'Failed to fetch');
};

export async function simulatorStation(store: StationStore = new MemoryStore(), config: Partial<StationConfig> = {}) {
  return Station.open({ store, config });
}

export async function realStation(
  fakeOptions: Record<string, unknown> = {},
  config: Partial<StationConfig> = {},
  store: StationStore = new MemoryStore(),
) {
  const fake = fakeModule.createFakeDstp2x(fakeOptions);
  const station = await Station.open({ store, config, transport: fakeTransport(fake) });
  await station.setMode('real');
  return { fake, station };
}

export async function printerId(station: Station, index = 0): Promise<string> {
  const list = await station.listPrinters();
  return list.printers[index]!.id;
}

let keyCounter = 0;
export function job(printer: string, rows: Array<{ reference?: string; epc: string }>, templateId = TEMPLATE) {
  keyCounter += 1;
  return {
    idempotencyKey: `clave-prueba-${keyCounter}-${Date.now()}`,
    printerId: printer,
    templateId,
    items: rows.map((row) => ({ fields: row.reference === undefined ? {} : { reference: row.reference }, epc: row.epc })),
  };
}

export async function settle(station: Station, id: number) {
  await station.whenIdle();
  return station.getJob(id);
}
