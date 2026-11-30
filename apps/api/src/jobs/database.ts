import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

/**
 * SQLite incluido en Node (node:sqlite), sin dependencias nativas que compilar en la estación.
 * Se carga con getBuiltinModule para que también funcione bajo Jest.
 */
export function openDatabase(path: string): DatabaseSync {
  const sqlite = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new sqlite.DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

function migrate(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS print_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      idempotency_key TEXT NOT NULL UNIQUE,
      payload_hash TEXT NOT NULL,
      mode TEXT NOT NULL,
      printer_label TEXT NOT NULL,
      printer_serial TEXT,
      template_id TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      finished_at TEXT
    );

    CREATE TABLE IF NOT EXISTS print_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id INTEGER NOT NULL REFERENCES print_jobs(id),
      line INTEGER NOT NULL,
      fields_json TEXT NOT NULL,
      expected_epc TEXT NOT NULL,
      epc_source TEXT NOT NULL,
      status TEXT NOT NULL,
      sdk_code TEXT,
      message TEXT,
      printer_epc TEXT,
      printer_tid TEXT,
      sent_at TEXT,
      finished_at TEXT,
      reader_epc TEXT,
      reader_match INTEGER,
      reader_verified_at TEXT,
      UNIQUE (job_id, line)
    );

    -- La empresa admite EPC repetidos: el índice sólo acelera la búsqueda por EPC (verificación con pistola).
    CREATE INDEX IF NOT EXISTS ix_print_items_epc ON print_items (job_id, expected_epc);

    CREATE TABLE IF NOT EXISTS item_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES print_items(id),
      at TEXT NOT NULL,
      from_status TEXT,
      to_status TEXT NOT NULL,
      detail TEXT
    );
  `);

  // Migraciones para bases creadas por versiones anteriores de la estación.
  const jobColumns = (db.prepare('PRAGMA table_info(print_jobs)').all() as Array<{ name: string }>).map((column) => column.name);
  if (!jobColumns.includes('source_name')) db.exec('ALTER TABLE print_jobs ADD COLUMN source_name TEXT');
  // Hasta el 23/11/2026 un EPC no podía repetirse; la empresa decidió permitirlo.
  db.exec('DROP INDEX IF EXISTS ux_print_items_active_epc');
  db.exec(`
    CREATE TABLE IF NOT EXISTS station_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
}
