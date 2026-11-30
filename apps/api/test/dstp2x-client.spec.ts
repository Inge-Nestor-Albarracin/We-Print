import { createServer, type Socket } from 'node:net';
import { StationError } from '../src/errors/station-error';
import { Dstp2xClient } from '../src/printers/dstp2x/dstp2x-client';
import { fakeModule } from './helpers/fake-dstp2x';

/** Servidor que responde con los bytes indicados y nunca cierra la conexión. */
async function rawServer(reply: (requestHead: string, requestBody: string) => string) {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    let data = '';
    let answered = false;
    socket.on('data', (chunk) => {
      data += chunk.toString('latin1');
      const end = data.indexOf('\r\n\r\n');
      if (answered || end < 0) return;
      const head = data.slice(0, end);
      const length = Number(/content-length:\s*(\d+)/i.exec(head)?.[1] ?? 0);
      const body = data.slice(end + 4);
      if (body.length < length) return;
      answered = true;
      socket.write(reply(head, body), 'latin1');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}/`,
    stop: () => {
      sockets.forEach((socket) => socket.destroy());
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe('Dstp2xClient frente a los defectos del servicio real', () => {
  it('acepta respuestas con dos Content-Length (eco de la petición) y un socket que no se cierra', async () => {
    const fake = fakeModule.createFakeDstp2x();
    const { url } = await fake.start();
    try {
      const client = new Dstp2xClient(url, 3000);
      const started = Date.now();
      const out = await client.call('web_DSTP2x_EnumDev', { enumType: '1' });
      expect(String(out.devNum)).toBe('2');
      // Debe terminar al recibir el cuerpo, sin esperar a que el servidor cierre.
      expect(Date.now() - started).toBeLessThan(1000);
    } finally {
      await fake.stop();
    }
  });

  it('usa la primera Content-Length aunque la segunda sea mayor', async () => {
    const server = await rawServer((head, requestBody) => {
      const { seqNo } = JSON.parse(requestBody) as { seqNo: string };
      const body = JSON.stringify({ version: '1.0', seqNo, funcName: 'web_DSTP2x_SetLibLang', rtnCode: '0', rsltMsg: 'OK' });
      return `HTTP/1.1 200 OK\r\nContent-Length:${Buffer.byteLength(body)}\r\ncontent-length:9999\r\n${head.split('\r\n').slice(1).join('\r\n')}\r\n\r\n${body}`;
    });
    try {
      const client = new Dstp2xClient(server.url, 3000);
      await expect(client.call('web_DSTP2x_SetLibLang', { language: '1' })).resolves.toEqual({});
    } finally {
      await server.stop();
    }
  });

  it('informa de respuesta no interpretable si la conexión se corta antes del cuerpo completo', async () => {
    const sockets: Socket[] = [];
    const server = createServer((socket) => {
      sockets.push(socket);
      socket.on('error', () => {});
      socket.once('data', () => socket.end('HTTP/1.1 200 OK\r\nContent-Length:100\r\n\r\n{"version"', 'latin1'));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    try {
      const client = new Dstp2xClient(`http://127.0.0.1:${port}/`, 3000);
      const error = (await client.call('web_DSTP2x_GetLibVersion').catch((caught: unknown) => caught)) as StationError;
      expect(error.code).toBe('INVALID_RESPONSE');
      expect(error.message).toBe('El servicio de impresión devolvió una respuesta que no se pudo interpretar.');
      expect(error.detail).toContain('cuerpo incompleto');
    } finally {
      sockets.forEach((socket) => socket.destroy());
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
