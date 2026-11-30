import { Body, Controller, Logger, Param, Post } from '@nestjs/common';
import { StationError } from '../errors/station-error';
import type { CalibrationTarget, PaperDirection } from '../printers/printer-adapter';
import { PrintersService } from '../printers/printers.service';
import { JobsService } from './jobs.service';
import { MAX_BACKWARD_TOTAL_MM, PaperStateService } from './paper-state.service';

export const MIN_MOVE_MM = 0.5;
export const MAX_MOVE_MM = 30;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

const formatMm = (value: number) => value.toLocaleString('es-ES', { maximumFractionDigits: 1 });

/**
 * Control manual del rollo desde la estación: retroceder/avanzar y calibrar.
 * Está en el módulo de trabajos para impedirlo mientras la impresora imprime un lote.
 */
@Controller('printers/:id/paper')
export class PaperController {
  private readonly logger = new Logger('Papel');

  constructor(
    private readonly printers: PrintersService,
    private readonly jobs: JobsService,
    private readonly paper: PaperStateService,
  ) {}

  @Post('move')
  async move(@Param('id') id: string, @Body() body: unknown) {
    const input = asRecord(body);
    const direction = input.direction;
    if (direction !== 'forward' && direction !== 'backward') {
      throw new StationError('INVALID_REQUEST', 'Indique si el papel debe avanzar o retroceder.');
    }
    const raw = typeof input.distanceMm === 'string' ? Number(input.distanceMm.replace(',', '.')) : Number(input.distanceMm);
    if (!Number.isFinite(raw) || raw < MIN_MOVE_MM || raw > MAX_MOVE_MM) {
      throw new StationError('INVALID_REQUEST', `La distancia debe estar entre ${formatMm(MIN_MOVE_MM)} y ${MAX_MOVE_MM} mm.`);
    }
    const distanceMm = Math.round(raw * 10) / 10;
    const printer = this.ready(id);
    const already = this.paper.backwardMm(printer.deviceName);
    if (direction === 'backward' && already + distanceMm > MAX_BACKWARD_TOTAL_MM) {
      throw new StationError(
        'CONFLICT',
        `Ya se retrocedieron ${formatMm(already)} mm desde la última impresión o calibración; el máximo es ${MAX_BACKWARD_TOTAL_MM} mm. ` +
          'Retroceder más deja el papel suelto dentro de la impresora y descoloca los tags respecto a la antena RFID. ' +
          'Para recolocar el rollo, abra el cabezal y hágalo a mano; después calibre la etiqueta y el RFID.',
      );
    }
    await printer.adapter.movePaper(printer.deviceName, direction as PaperDirection, distanceMm);
    this.paper.record(printer.deviceName, direction as PaperDirection, distanceMm);
    this.logger.log(`${direction === 'backward' ? 'Retroceso' : 'Avance'} de ${distanceMm} mm en ${printer.summary.label} (${printer.mode})`);
    return {
      message: `${direction === 'backward' ? 'Papel retrocedido' : 'Papel avanzado'} ${formatMm(distanceMm)} mm${printer.mode === 'simulator' ? ' (simulado)' : ''}.`,
    };
  }

  @Post('calibrate')
  async calibrate(@Param('id') id: string, @Body() body: unknown) {
    const target = asRecord(body).target;
    if (target !== 'label' && target !== 'rfid') {
      throw new StationError('INVALID_REQUEST', 'Indique si se calibra la etiqueta o la posición RFID.');
    }
    const printer = this.ready(id);
    await printer.adapter.calibrate(printer.deviceName, target as CalibrationTarget);
    this.paper.reset(printer.deviceName);
    this.logger.log(`Calibración ${target} en ${printer.summary.label} (${printer.mode})`);
    const what = target === 'rfid' ? 'Calibración RFID terminada' : 'Calibración de la etiqueta terminada';
    return { message: `${what}${printer.mode === 'simulator' ? ' (simulada)' : ''}.` };
  }

  /** Reinicio completo de la impresora: borra lo pendiente (p. ej. una reimpresión atascada tras un VOID). */
  @Post('restart')
  async restart(@Param('id') id: string) {
    const printer = this.ready(id);
    await printer.adapter.restart(printer.deviceName);
    this.logger.log(`Reinicio de ${printer.summary.label} (${printer.mode})`);
    return {
      message: `Impresora reiniciada${printer.mode === 'simulator' ? ' (simulado)' : ''}. Espere unos segundos a que termine de arrancar antes de imprimir.`,
    };
  }

  private ready(id: string) {
    const printer = this.printers.resolve(id);
    if (this.jobs.isPrinterBusy(printer.deviceName)) {
      throw new StationError(
        'CONFLICT',
        'La impresora está imprimiendo un lote. Espere a que termine o deténgalo antes de mover el papel o calibrar.',
      );
    }
    return printer;
  }
}
