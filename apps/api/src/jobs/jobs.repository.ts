import type { DatabaseSync } from 'node:sqlite';
import type { EpcSource, ItemStatus, JobStatus } from './job-types';

export interface JobRow {
  id: number;
  idempotency_key: string;
  payload_hash: string;
  mode: string;
  printer_label: string;
  printer_serial: string | null;
  template_id: string;
  source_name: string | null;
  status: JobStatus;
  created_at: string;
  finished_at: string | null;
}

export interface ItemRow {
  id: number;
  job_id: number;
  line: number;
  fields_json: string;
  expected_epc: string;
  epc_source: EpcSource;
  status: ItemStatus;
  sdk_code: string | null;
  message: string | null;
  printer_epc: string | null;
  printer_tid: string | null;
  sent_at: string | null;
  finished_at: string | null;
  reader_epc: string | null;
  reader_match: number | null;
  reader_verified_at: string | null;
}

export interface NewJob {
  idempotencyKey: string;
  payloadHash: string;
  mode: string;
  printerLabel: string;
  templateId: string;
  sourceName?: string | null;
  items: Array<{ fields: Record<string, string>; epc: string; epcSource: EpcSource }>;
}

export interface ItemUpdate {
  status: ItemStatus;
  sdkCode?: string | null;
  message?: string | null;
  printerEpc?: string | null;
  printerTid?: string | null;
  sentAt?: string | null;
  finishedAt?: string | null;
}

const now = () => new Date().toISOString();

/** Acceso a SQLite. Todas las transiciones de estado quedan registradas en item_events. */
export class JobsRepository {
  constructor(private readonly db: DatabaseSync) {}

  transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  findJobByKey(key: string): JobRow | undefined {
    return this.db.prepare('SELECT * FROM print_jobs WHERE idempotency_key = ?').get(key) as JobRow | undefined;
  }

  findJob(id: number): JobRow | undefined {
    return this.db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(id) as JobRow | undefined;
  }

  listJobs(limit: number): JobRow[] {
    return this.db.prepare('SELECT * FROM print_jobs ORDER BY id DESC LIMIT ?').all(limit) as unknown as JobRow[];
  }

  items(jobId: number): ItemRow[] {
    return this.db.prepare('SELECT * FROM print_items WHERE job_id = ? ORDER BY line').all(jobId) as unknown as ItemRow[];
  }

  item(jobId: number, line: number): ItemRow | undefined {
    return this.db.prepare('SELECT * FROM print_items WHERE job_id = ? AND line = ?').get(jobId, line) as ItemRow | undefined;
  }

  /** Líneas del trabajo con ese EPC, en orden (un EPC puede repetirse). */
  itemsByEpc(jobId: number, epc: string): ItemRow[] {
    return this.db
      .prepare('SELECT * FROM print_items WHERE job_id = ? AND expected_epc = ? ORDER BY line')
      .all(jobId, epc) as unknown as ItemRow[];
  }


  insertJob(job: NewJob): number {
    const createdAt = now();
    const result = this.db
      .prepare(
        `INSERT INTO print_jobs (idempotency_key, payload_hash, mode, printer_label, template_id, source_name, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'queued', ?)`,
      )
      .run(job.idempotencyKey, job.payloadHash, job.mode, job.printerLabel, job.templateId, job.sourceName ?? null, createdAt);
    const jobId = Number(result.lastInsertRowid);
    const insertItem = this.db.prepare(
      `INSERT INTO print_items (job_id, line, fields_json, expected_epc, epc_source, status)
       VALUES (?, ?, ?, ?, ?, 'pending')`,
    );
    job.items.forEach((item, index) => {
      const itemResult = insertItem.run(jobId, index + 1, JSON.stringify(item.fields), item.epc, item.epcSource);
      this.event(Number(itemResult.lastInsertRowid), null, 'pending', 'Etiqueta registrada');
    });
    return jobId;
  }

  updateJob(jobId: number, status: JobStatus, extra: { printerSerial?: string | null; finished?: boolean } = {}): void {
    this.db
      .prepare(
        `UPDATE print_jobs SET status = ?,
           printer_serial = COALESCE(?, printer_serial),
           finished_at = CASE WHEN ? THEN ? ELSE finished_at END
         WHERE id = ?`,
      )
      .run(status, extra.printerSerial ?? null, extra.finished ? 1 : 0, now(), jobId);
  }

  updateItem(item: ItemRow, update: ItemUpdate, detail?: string): void {
    this.db
      .prepare(
        `UPDATE print_items SET status = ?, sdk_code = ?, message = ?, printer_epc = ?, printer_tid = ?,
           sent_at = ?, finished_at = ?
         WHERE id = ?`,
      )
      .run(
        update.status,
        update.sdkCode !== undefined ? update.sdkCode : item.sdk_code,
        update.message !== undefined ? update.message : item.message,
        update.printerEpc !== undefined ? update.printerEpc : item.printer_epc,
        update.printerTid !== undefined ? update.printerTid : item.printer_tid,
        update.sentAt !== undefined ? update.sentAt : item.sent_at,
        update.finishedAt !== undefined ? update.finishedAt : item.finished_at,
        item.id,
      );
    this.event(item.id, item.status, update.status, detail ?? update.message ?? undefined);
  }

  recordReading(item: ItemRow, readerEpc: string, match: boolean): void {
    this.db
      .prepare('UPDATE print_items SET reader_epc = ?, reader_match = ?, reader_verified_at = ? WHERE id = ?')
      .run(readerEpc, match ? 1 : 0, now(), item.id);
    this.event(item.id, item.status, item.status, `Lectura con lector: ${readerEpc} (${match ? 'coincide' : 'NO coincide'})`);
  }

  /** Tras un reinicio: lo que estaba en envío queda incierto y lo pendiente no se envía. */
  recoverInterrupted(): number {
    const interrupted = this.db
      .prepare(`SELECT * FROM print_items WHERE status IN ('sending', 'pending')`)
      .all() as unknown as ItemRow[];
    for (const item of interrupted) {
      if (item.status === 'sending') {
        this.updateItem(item, {
          status: 'needs_review',
          message: 'La estación se detuvo mientras se enviaba esta etiqueta. Compruebe el tag con el lector antes de reimprimir.',
          finishedAt: now(),
        });
      } else {
        this.updateItem(item, { status: 'cancelled', message: 'No se envió: la estación se detuvo antes.', finishedAt: now() });
      }
    }
    return interrupted.length;
  }

  unfinishedJobIds(): number[] {
    return (
      this.db.prepare(`SELECT id FROM print_jobs WHERE status IN ('queued', 'processing')`).all() as Array<{ id: number }>
    ).map((row) => row.id);
  }

  private event(itemId: number, from: string | null, to: string, detail?: string): void {
    this.db
      .prepare('INSERT INTO item_events (item_id, at, from_status, to_status, detail) VALUES (?, ?, ?, ?, ?)')
      .run(itemId, now(), from, to, detail ?? null);
  }
}
