import { Injectable } from '@nestjs/common';

/**
 * Retroceso acumulado por impresora desde la última impresión, calibración o reinicio.
 *
 * La impresora no rebobina la bobina: lo que se retrocede se acumula suelto dentro, entre la
 * bobina y el cabezal, y descoloca los tags respecto a la antena RFID. El 23/11/2026 se
 * retrocedieron 1.245 mm en 44 pulsaciones y la impresora dejó de poder leer los chips.
 */
export const MAX_BACKWARD_TOTAL_MM = 30;

@Injectable()
export class PaperStateService {
  private readonly backward = new Map<string, number>();

  /** Milímetros retrocedidos desde el último reinicio del contador. */
  backwardMm(deviceName: string): number {
    return this.backward.get(deviceName) ?? 0;
  }

  record(deviceName: string, direction: 'forward' | 'backward', distanceMm: number): void {
    const current = this.backwardMm(deviceName);
    const next = direction === 'backward' ? current + distanceMm : Math.max(0, current - distanceMm);
    if (next > 0) this.backward.set(deviceName, Math.round(next * 10) / 10);
    else this.backward.delete(deviceName);
  }

  /** Tras imprimir, calibrar o reiniciar, la impresora vuelve a tener la posición de referencia. */
  reset(deviceName: string): void {
    this.backward.delete(deviceName);
  }
}
