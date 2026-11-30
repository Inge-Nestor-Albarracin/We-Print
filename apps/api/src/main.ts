import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { configureApp } from './app.factory';
import { AppModule } from './app.module';
import { loadConfig } from './config';

async function bootstrap(): Promise<void> {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const config = loadConfig();
  const app = configureApp(await NestFactory.create(AppModule.forRoot(config)), config);
  await app.listen(config.port, config.host);

  const logger = new Logger('Estación');
  logger.log(`API local escuchando en http://${config.host}:${config.port}/api`);
  logger.log(`Modo inicial: ${config.initialMode === 'real' ? 'equipo real' : 'simulador'} · Servicio DSTP2x: ${config.dstpServiceUrl}`);
  if (!['127.0.0.1', 'localhost', '::1'].includes(config.host)) {
    logger.warn(`API_HOST=${config.host} no es loopback: la API quedaría accesible desde otros equipos.`);
  }
}

void bootstrap();
