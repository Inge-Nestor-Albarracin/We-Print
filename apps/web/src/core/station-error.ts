// Portado desde apps/api (estación local). La web estática lo ejecuta en el navegador.
/**
 * Error de negocio de la estación. `message` siempre está en español y es apto
 * para mostrarse al operario; `detail` conserva el dato técnico original.
 */
export type StationErrorCode =
  | 'SERVICE_UNAVAILABLE'
  | 'SERVICE_TIMEOUT'
  | 'INVALID_RESPONSE'
  | 'SDK_ERROR'
  | 'PRINTER_NOT_FOUND'
  | 'PRINTER_NOT_READY'
  | 'JOB_NOT_FOUND'
  | 'CONFLICT'
  | 'INVALID_REQUEST';

const HTTP_STATUS: Record<StationErrorCode, number> = {
  SERVICE_UNAVAILABLE: 503,
  SERVICE_TIMEOUT: 504,
  INVALID_RESPONSE: 502,
  SDK_ERROR: 502,
  PRINTER_NOT_FOUND: 404,
  PRINTER_NOT_READY: 409,
  JOB_NOT_FOUND: 404,
  CONFLICT: 409,
  INVALID_REQUEST: 400,
};

export class StationError extends Error {
  constructor(
    readonly code: StationErrorCode,
    message: string,
    readonly detail?: string,
    /** rtnCode original del SDK cuando code === 'SDK_ERROR'. */
    readonly sdkCode?: string,
  ) {
    super(message);
    this.name = 'StationError';
  }

  get httpStatus(): number {
    return HTTP_STATUS[this.code];
  }
}
