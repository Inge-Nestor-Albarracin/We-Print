import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { type DynamicModule, Global, Module } from '@nestjs/common';
import { ServeStaticModule } from '@nestjs/serve-static';
import { STATION_CONFIG, type StationConfig } from './config';
import { JobsModule } from './jobs/jobs.module';
import { PrintersModule } from './printers/printers.module';

@Global()
@Module({})
class ConfigHolderModule {
  static register(config: StationConfig): DynamicModule {
    return {
      module: ConfigHolderModule,
      providers: [{ provide: STATION_CONFIG, useValue: config }],
      exports: [STATION_CONFIG],
    };
  }
}

/** Ruta del build de React. En producción la API sirve la interfaz desde el mismo origen. */
export function resolveWebDist(): string {
  return process.env.WEB_DIST || join(__dirname, '..', '..', 'web', 'dist');
}

@Module({})
export class AppModule {
  static forRoot(config: StationConfig, options: { serveWeb?: boolean } = {}): DynamicModule {
    const webDist = resolveWebDist();
    const serveWeb = (options.serveWeb ?? true) && existsSync(join(webDist, 'index.html'));
    return {
      module: AppModule,
      imports: [
        ConfigHolderModule.register(config),
        PrintersModule,
        JobsModule,
        ...(serveWeb ? [ServeStaticModule.forRoot({ rootPath: webDist, exclude: ['/api/{*path}'] })] : []),
      ],
    };
  }
}
