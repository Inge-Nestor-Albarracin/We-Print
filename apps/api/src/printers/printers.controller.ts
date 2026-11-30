import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { PrintersService } from './printers.service';

@Controller()
export class PrintersController {
  constructor(private readonly printers: PrintersService) {}

  @Get('mode')
  getMode() {
    return this.printers.getMode();
  }

  /** Cambiar a "real" es una acción explícita del operario desde la pantalla. */
  @Put('mode')
  setMode(@Body() body: { mode?: unknown } | undefined) {
    return this.printers.setMode(body?.mode);
  }

  @Get('printers')
  list() {
    return this.printers.list();
  }

  @Get('printers/:id/status')
  status(@Param('id') id: string) {
    return this.printers.status(id);
  }
}
