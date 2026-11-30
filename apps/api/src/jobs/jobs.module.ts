import { Module } from '@nestjs/common';
import { STATION_CONFIG, type StationConfig } from '../config';
import { PrintersModule } from '../printers/printers.module';
import { openDatabase } from './database';
import { ExcelService } from './excel.service';
import { JobsController } from './jobs.controller';
import { PaperController } from './paper.controller';
import { PaperStateService } from './paper-state.service';
import { JobsService } from './jobs.service';
import { SettingsService } from './settings.service';
import { JOBS_DB } from './tokens';

@Module({
  imports: [PrintersModule],
  controllers: [JobsController, PaperController],
  providers: [
    JobsService,
    ExcelService,
    SettingsService,
    PaperStateService,
    {
      provide: JOBS_DB,
      inject: [STATION_CONFIG],
      useFactory: (config: StationConfig) => openDatabase(config.dbPath),
    },
  ],
})
export class JobsModule {}
