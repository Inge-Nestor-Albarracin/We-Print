import { Module } from '@nestjs/common';
import { STATION_CONFIG, type StationConfig } from '../config';
import { PrintersController } from './printers.controller';
import { createAdapters, PRINTER_ADAPTERS, PrintersService } from './printers.service';

@Module({
  controllers: [PrintersController],
  providers: [
    PrintersService,
    {
      provide: PRINTER_ADAPTERS,
      inject: [STATION_CONFIG],
      useFactory: (config: StationConfig) => createAdapters(config),
    },
  ],
  exports: [PrintersService],
})
export class PrintersModule {}
