import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StationConfig } from './config';
import { StationExceptionFilter } from './errors/http-exception.filter';
import { defaultAllowedOrigins, localOnly } from './security/local-only.middleware';

/** Configuración común para el arranque real y para las pruebas. */
export function configureApp(app: INestApplication, config: StationConfig): INestApplication {
  app.use(localOnly(defaultAllowedOrigins(config.port, process.env.ALLOWED_ORIGINS)));
  // La carga masiva envía el Excel en base64 y trabajos de hasta 1000 etiquetas.
  (app as NestExpressApplication).useBodyParser('json', { limit: '15mb' });
  app.setGlobalPrefix('api');
  app.useGlobalFilters(new StationExceptionFilter());
  app.enableShutdownHooks();
  return app;
}
