import { randomUUID } from 'node:crypto';
import { connect } from 'node:net';
import { StationError } from '../../errors/station-error';
import { translateSdkCode } from '../translations';

export type Dstp2xParams = Record<string, string>;
export type Dstp2xOutParams = Record<string, unknown>;

interface Dstp2xResponse {
  seqNo?: unknown;
  funcName?: unknown;
  rtnCode?: unknown;
  rsltMsg?: unknown;
  outParams?: unknown;
}

interface RawResponse {
  status: number;
  body: string;
}

class TransportError extends Error {
  constructor(
    readonly kind: 'timeout' | 'connection' | 'protocol',
    message: string,
  ) {
    super(message);
  }
}

const HEADER_END = Buffer.from('\r\n\r\n');

/**
 * Cliente HTTP para DSTP2xWebPrtServer (contrato en WebApiDef-US.html).
 * Cada llamada es un POST con {version, seqNo, funcName, inParams}; éxito es rtnCode "0".
 * Todos los parámetros se envían como cadenas, igual que el ejemplo del fabricante.
 *
 * No se usa fetch porque el servicio (v1.2.0.0) tiene dos defectos observados en la estación:
 * - Copia en la respuesta las cabeceras de la petición, incluida su Content-Length, de modo que
 *   la respuesta puede llevar dos Content-Length distintas (fetch la rechaza).
 * - Responde "Connection: close" pero no cierra el socket.
 * Por eso se habla HTTP/1.1 directamente: cabeceras mínimas en mayúscula canónica, se toma la
 * primera Content-Length (la del servidor) y se cierra el socket al recibir el cuerpo.
 */
export class Dstp2xClient {
  private readonly target: URL;

  constructor(
    private readonly serviceUrl: string,
    private readonly timeoutMs: number,
  ) {
    this.target = new URL(serviceUrl);
    if (this.target.protocol !== 'http:') {
      throw new Error(`DSTP_SERVICE_URL debe usar http:// (recibido ${serviceUrl})`);
    }
  }

  /** `timeoutMs` permite ampliar la espera en llamadas largas como la impresión síncrona. */
  async call(funcName: string, inParams?: Dstp2xParams, options: { timeoutMs?: number } = {}): Promise<Dstp2xOutParams> {
    const seqNo = randomUUID();
    const payload: Record<string, unknown> = { version: '1.0', seqNo, funcName };
    if (inParams) payload.inParams = inParams;
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;

    let response: RawResponse;
    try {
      response = await this.post(JSON.stringify(payload), timeoutMs);
    } catch (error) {
      throw this.transportError(funcName, error, timeoutMs);
    }

    if (response.status < 200 || response.status >= 300) {
      throw new StationError(
        'INVALID_RESPONSE',
        `El servicio de impresión respondió con un error HTTP ${response.status}.`,
        `${funcName}: ${response.body.slice(0, 300)}`,
      );
    }

    let body: Dstp2xResponse;
    try {
      body = JSON.parse(response.body) as Dstp2xResponse;
    } catch {
      throw new StationError(
        'INVALID_RESPONSE',
        'El servicio de impresión devolvió una respuesta que no se pudo interpretar.',
        `${funcName}: ${response.body.slice(0, 300)}`,
      );
    }

    if (body.seqNo !== undefined && String(body.seqNo) !== seqNo) {
      throw new StationError(
        'INVALID_RESPONSE',
        'La respuesta del servicio de impresión no corresponde a la petición enviada.',
        `${funcName}: seqNo esperado ${seqNo}, recibido ${String(body.seqNo)}`,
      );
    }

    const rtnCode = String(body.rtnCode ?? '');
    if (rtnCode !== '0') {
      throw new StationError(
        'SDK_ERROR',
        `${translateSdkCode(rtnCode || '?')}.`,
        `${funcName}: ${typeof body.rsltMsg === 'string' ? body.rsltMsg : 'sin descripción'}`,
        rtnCode,
      );
    }

    return body.outParams && typeof body.outParams === 'object' ? (body.outParams as Dstp2xOutParams) : {};
  }

  private post(json: string, timeoutMs: number): Promise<RawResponse> {
    const host = this.target.hostname.replace(/^\[|\]$/g, '');
    const port = Number(this.target.port || 80);
    const body = Buffer.from(json, 'utf8');
    const head =
      `POST ${this.target.pathname || '/'} HTTP/1.1\r\n` +
      `Host: ${this.target.host}\r\n` +
      // El ejemplo oficial (jQuery) envía el JSON con este Content-Type.
      'Content-Type: application/x-www-form-urlencoded; charset=UTF-8\r\n' +
      `Content-Length: ${body.length}\r\n` +
      'Connection: close\r\n\r\n';

    return new Promise<RawResponse>((resolve, reject) => {
      const socket = connect({ host, port });
      const chunks: Buffer[] = [];
      let received = 0;
      let headerEnd = -1;
      let status = 0;
      let contentLength: number | undefined;
      let settled = false;

      const finish = (error: Error | null, result?: RawResponse) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        if (error) reject(error);
        else resolve(result!);
      };

      const timer = setTimeout(() => finish(new TransportError('timeout', `sin respuesta en ${timeoutMs} ms`)), timeoutMs);

      const tryComplete = (connectionClosed: boolean) => {
        const buffer = Buffer.concat(chunks, received);
        if (headerEnd < 0) {
          headerEnd = buffer.indexOf(HEADER_END);
          if (headerEnd < 0) {
            if (connectionClosed) finish(new TransportError('protocol', 'conexión cerrada antes de las cabeceras'));
            return;
          }
          const lines = buffer.subarray(0, headerEnd).toString('latin1').split('\r\n');
          status = Number(/^HTTP\/\d\.\d\s+(\d{3})/.exec(lines[0] ?? '')?.[1] ?? 0);
          // Primera Content-Length: la del servidor. Las siguientes son eco de la petición.
          const lengthLine = lines.slice(1).find((line) => /^content-length\s*:/i.test(line));
          if (lengthLine) {
            const value = Number.parseInt(lengthLine.slice(lengthLine.indexOf(':') + 1).trim(), 10);
            if (Number.isFinite(value) && value >= 0) contentLength = value;
          }
          if (!status) {
            finish(new TransportError('protocol', `línea de estado no válida: ${(lines[0] ?? '').slice(0, 80)}`));
            return;
          }
        }
        const bodyBytes = buffer.subarray(headerEnd + HEADER_END.length);
        if (contentLength !== undefined && bodyBytes.length >= contentLength) {
          finish(null, { status, body: bodyBytes.subarray(0, contentLength).toString('utf8') });
        } else if (connectionClosed) {
          if (contentLength !== undefined) {
            finish(new TransportError('protocol', `cuerpo incompleto: ${bodyBytes.length} de ${contentLength} bytes`));
          } else {
            finish(null, { status, body: bodyBytes.toString('utf8') });
          }
        }
      };

      socket.on('connect', () => socket.write(Buffer.concat([Buffer.from(head, 'latin1'), body])));
      socket.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        received += chunk.length;
        tryComplete(false);
      });
      socket.on('end', () => tryComplete(true));
      socket.on('close', () => tryComplete(true));
      socket.on('error', (error: NodeJS.ErrnoException) =>
        finish(new TransportError('connection', error.code ? `${error.code}: ${error.message}` : error.message)),
      );
    });
  }

  private transportError(funcName: string, error: unknown, timeoutMs: number): StationError {
    const failure = error instanceof TransportError ? error : new TransportError('connection', String(error));
    if (failure.kind === 'timeout') {
      return new StationError(
        'SERVICE_TIMEOUT',
        `El servicio de impresión no respondió en ${Math.round(timeoutMs / 1000)} s. Compruebe que la impresora está encendida y que ningún otro programa la está usando.`,
        `${funcName} en ${this.serviceUrl}: ${failure.message}`,
      );
    }
    if (failure.kind === 'protocol') {
      return new StationError(
        'INVALID_RESPONSE',
        'El servicio de impresión devolvió una respuesta que no se pudo interpretar.',
        `${funcName}: ${failure.message}`,
      );
    }
    return new StationError(
      'SERVICE_UNAVAILABLE',
      `No se pudo contactar con el servicio de impresión DSTP2x en ${this.serviceUrl}. Compruebe que DSTP2xWebPrtServer.exe está en ejecución en este equipo.`,
      `${funcName}: ${failure.message}`,
    );
  }
}
