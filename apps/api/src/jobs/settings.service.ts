import type { DatabaseSync } from 'node:sqlite';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { StationError } from '../errors/station-error';
import { JOBS_DB } from './tokens';

export interface PrintOffset {
  /** Milímetros hacia la derecha (negativo: hacia la izquierda). */
  xMm: number;
  /** Milímetros hacia abajo (negativo: hacia arriba). */
  yMm: number;
}

const LIMIT_MM = 5;
const KEY_X = 'print_offset_x_mm';
const KEY_Y = 'print_offset_y_mm';

function parseOffset(value: unknown, axis: string): number {
  const number = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.replace(',', '.')) : Number.NaN;
  if (!Number.isFinite(number) || Math.abs(number) > LIMIT_MM) {
    throw new StationError('INVALID_REQUEST', `El ajuste ${axis} debe ser un número entre -${LIMIT_MM} y ${LIMIT_MM} mm.`);
  }
  // Décimas de milímetro, redondeando lejos de cero (-1,25 → -1,3) y sin "-0".
  const rounded = (Math.sign(number) * Math.round(Math.abs(number) * 10)) / 10;
  return rounded === 0 ? 0 : rounded;
}

/** Ajustes de la estación guardados en SQLite (sobreviven a reinicios). */
@Injectable()
export class SettingsService {
  private readonly logger = new Logger('Ajustes');

  constructor(@Inject(JOBS_DB) private readonly db: DatabaseSync) {}

  getPrintOffset(): PrintOffset {
    return { xMm: this.number(KEY_X), yMm: this.number(KEY_Y) };
  }

  setPrintOffset(body: unknown): PrintOffset {
    const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const offset = { xMm: parseOffset(input.xMm, 'horizontal'), yMm: parseOffset(input.yMm, 'vertical') };
    const now = new Date().toISOString();
    const upsert = this.db.prepare(
      `INSERT INTO station_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );
    upsert.run(KEY_X, String(offset.xMm), now);
    upsert.run(KEY_Y, String(offset.yMm), now);
    this.logger.log(`Ajuste de posición: X ${offset.xMm} mm, Y ${offset.yMm} mm`);
    return offset;
  }

  private number(key: string): number {
    const row = this.db.prepare('SELECT value FROM station_settings WHERE key = ?').get(key) as { value: string } | undefined;
    const value = Number(row?.value ?? 0);
    return Number.isFinite(value) ? value : 0;
  }
}
