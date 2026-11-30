import { StationError } from './station-error';
import { translateSdkCode } from './translations';

export type Dstp2xParams = Record<string, string>;
export type Dstp2xOutParams = Record<string, unknown>;

interface Dstp2xResponse {
  seqNo?: unknown;
  rtnCode?: unknown;
  rsltMsg?: unknown;
  outParams?: unknown;
}

/** Respuesta HTTP mínima que necesita el cliente. */
export interface TransportResponse {
  status: number;
  body: string;
}

/**
 * Envía el cuerpo al servicio y devuelve la respuesta. En el navegador es `fetch`; en las
 * pruebas, una función que atiende la petición en memoria con el servicio falso.
 */
export type Transport = (url: string, body: string, timeoutMs: number) => Promise<TransportResponse>;

/** Error de red del transporte (sin respuesta HTTP). */
export class TransportFailure extends Error {
  constructor(
    readonly kind: 'timeout' | 'connection',
    message: string,
  ) {
    super(message);
    this.name = 'TransportFailure';
  }
}

/**
 * Transporte del navegador. El cuerpo JSON viaja como `application/x-www-form-urlencoded`, igual
 * que en el ejemplo oficial del fabricante: es una petición «simple» y el navegador no envía
 * petición previa (preflight) de CORS. `targetAddressSpace` es la indicación de Chrome/Edge para
 * el permiso «acceso a la red local»; los navegadores que no la conocen la ignoran.
 *
 * El defecto del servicio que obligó a la estación local a usar un socket propio (doble
 * Content-Length) no afecta a Chrome ni a Edge: así lo confirmó la prueba del 30/11/2026.
 */
export const browserTransport: Transport = async (url, body, timeoutMs) => {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      body,
      signal: AbortSignal.timeout(timeoutMs),
      cache: 'no-store',
      targetAddressSpace: 'loopback',
    } as RequestInit);
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    if (name === 'TimeoutError' || name === 'AbortError') throw new TransportFailure('timeout', `sin respuesta en ${timeoutMs} ms`);
    throw new TransportFailure('connection', error instanceof Error ? error.message : String(error));
  }
  return { status: response.status, body: await response.text() };
};

function newSeqNo(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
}

/**
 * Cliente de DSTP2xWebPrtServer (contrato en WebApiDef-US.html).
 * Cada llamada es un POST con {version, seqNo, funcName, inParams}; éxito es rtnCode "0".
 * Todos los parámetros se envían como cadenas, igual que el ejemplo del fabricante.
 */
export class Dstp2xClient {
  constructor(
    readonly serviceUrl: string,
    private readonly timeoutMs: number,
    private readonly transport: Transport = browserTransport,
  ) {
    let target: URL;
    try {
      target = new URL(serviceUrl);
    } catch {
      throw new StationError('INVALID_REQUEST', `La dirección del servicio de impresión no es válida: ${serviceUrl}`);
    }
    if (target.protocol !== 'http:') {
      throw new StationError('INVALID_REQUEST', `La dirección del servicio de impresión debe empezar por http:// (recibido ${serviceUrl}).`);
    }
  }

  /** `timeoutMs` permite ampliar la espera en llamadas largas como la impresión síncrona. */
  async call(funcName: string, inParams?: Dstp2xParams, options: { timeoutMs?: number } = {}): Promise<Dstp2xOutParams> {
    const seqNo = newSeqNo();
    const payload: Record<string, unknown> = { version: '1.0', seqNo, funcName };
    if (inParams) payload.inParams = inParams;
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;

    let response: TransportResponse;
    try {
      response = await this.transport(this.serviceUrl, JSON.stringify(payload), timeoutMs);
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

  private transportError(funcName: string, error: unknown, timeoutMs: number): StationError {
    const failure = error instanceof TransportFailure ? error : new TransportFailure('connection', String(error));
    if (failure.kind === 'timeout') {
      return new StationError(
        'SERVICE_TIMEOUT',
        `El servicio de impresión no respondió en ${Math.round(timeoutMs / 1000)} s. Compruebe que la impresora está encendida y que ningún otro programa la está usando.`,
        `${funcName} en ${this.serviceUrl}: ${failure.message}`,
      );
    }
    return new StationError(
      'SERVICE_UNAVAILABLE',
      `No se pudo contactar con el servicio de impresión en ${this.serviceUrl}. Compruebe que DSTP2xWebPrtServer.exe está abierto en este equipo y que el navegador tiene permiso de «acceso a la red local» para esta página (icono a la izquierda de la dirección).`,
      `${funcName}: ${failure.message}`,
    );
  }
}
