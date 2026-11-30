import { createServer } from 'node:net';
import { join } from 'node:path';

export interface FakeDevice {
  devName: string;
  name: string;
  sn: string;
  fw: string;
  status: Record<string, string>;
}

export interface FakePrintedLabel {
  devName: string;
  epc: string;
  texts: string[];
  barcodes: Array<{ codeType: string; data: string }>;
}

export interface FakeOptions {
  devices?: FakeDevice[];
  delayMs?: number;
  printDelayMs?: number;
  failFunctions?: Record<string, string>;
  rfid?: 'ok' | 'mismatch' | 'void' | 'no-read' | 'stuck' | 'no-chip';
}

export interface FakeDstp2x {
  state: {
    devices: FakeDevice[];
    delayMs: number;
    printDelayMs: number;
    failFunctions: Record<string, string>;
    rfid: NonNullable<FakeOptions['rfid']>;
    calls: Array<{ funcName: string; inParams: Record<string, string> }>;
    handles: Map<string, string>;
    printed: FakePrintedLabel[];
    paperMoves: Array<{ devName: string; direction: 'forward' | 'backward'; distance: number }>;
    calibrations: Array<{ devName: string; target: 'label' | 'rfid' }>;
    restarts: string[];
    maxConcurrent: number;
  };
  start(port?: number, host?: string): Promise<{ url: string; port: number }>;
  stop(): Promise<void>;
}

interface FakeModule {
  createFakeDstp2x(options?: FakeOptions): FakeDstp2x;
  defaultDevices(): FakeDevice[];
}

// El servicio falso es JavaScript puro para poder ejecutarlo también con `npm run servicio-falso`.
// eslint-disable-next-line @typescript-eslint/no-require-imports
export const fakeModule = require(join(__dirname, '..', '..', '..', '..', 'tools', 'fake-dstp2x', 'fake-dstp2x.cjs')) as FakeModule;

/** Un puerto local en el que no escucha nadie: simula el servicio del fabricante caído. */
export async function closedPortUrl(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return `http://127.0.0.1:${port}/`;
}
