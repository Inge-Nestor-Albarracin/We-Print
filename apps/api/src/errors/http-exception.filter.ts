import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { StationError } from './station-error';

export interface ErrorBody {
  code: string;
  message: string;
  detail?: string;
}

const GENERIC_MESSAGES: Record<number, string> = {
  400: 'La solicitud no es válida.',
  404: 'El recurso solicitado no existe.',
  405: 'Operación no permitida.',
  413: 'La solicitud es demasiado grande.',
};

/** Convierte cualquier error en una respuesta JSON con mensaje en español. */
@Catch()
export class StationExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Errores');

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    let status = 500;
    let body: ErrorBody = {
      code: 'INTERNAL_ERROR',
      message: 'Error interno de la estación. Consulte el registro del servicio.',
    };

    if (exception instanceof StationError) {
      status = exception.httpStatus;
      body = { code: exception.code, message: exception.message, detail: exception.detail };
      this.logger.warn(`${exception.code}: ${exception.message}${exception.detail ? ` | ${exception.detail}` : ''}`);
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      body = {
        code: status === 404 ? 'NOT_FOUND' : 'HTTP_ERROR',
        message: GENERIC_MESSAGES[status] ?? 'No se pudo completar la solicitud.',
        detail: exception.message,
      };
    } else {
      this.logger.error(exception instanceof Error ? exception.stack ?? exception.message : String(exception));
    }

    response.status(status).json(body);
  }
}
