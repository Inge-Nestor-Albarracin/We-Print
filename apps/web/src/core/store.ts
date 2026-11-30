import type { EpcSource, ItemStatus, JobStatus } from './job-types';

/**
 * Historial de la estación guardado en el navegador (IndexedDB), en el PC del operario.
 * No sale del equipo: la web publicada en el servidor no guarda ni recibe datos.
 * Cada trabajo es un documento con sus etiquetas; los cambios se escriben antes de seguir.
 */
export interface ItemEvent {
  at: string;
  from: ItemStatus | null;
  to: ItemStatus;
  detail: string | null;
}

export interface ItemRecord {
  line: number;
  fields: Record<string, string>;
  expectedEpc: string;
  epcSource: EpcSource;
  status: ItemStatus;
  sdkCode: string | null;
  message: string | null;
  printerEpc: string | null;
  printerTid: string | null;
  sentAt: string | null;
  finishedAt: string | null;
  readerEpc: string | null;
  readerMatch: boolean | null;
  readerVerifiedAt: string | null;
  events: ItemEvent[];
}

export interface JobRecord {
  id: number;
  idempotencyKey: string;
  payloadHash: string;
  mode: string;
  printerLabel: string;
  printerSerial: string | null;
  templateId: string;
  sourceName: string | null;
  status: JobStatus;
  createdAt: string;
  finishedAt: string | null;
  items: ItemRecord[];
}

/** Persistencia mínima que necesita el motor de trabajos (IndexedDB o memoria en pruebas). */
export interface StationStore {
  loadJobs(): Promise<JobRecord[]>;
  putJob(job: JobRecord): Promise<void>;
  deleteJobs(ids: number[]): Promise<void>;
  getSetting<T>(key: string): Promise<T | undefined>;
  setSetting<T>(key: string, value: T): Promise<void>;
}

const DB_NAME = 'wetracking-estacion';
const DB_VERSION = 1;
const JOBS = 'jobs';
const SETTINGS = 'settings';

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Transacción cancelada'));
  });
}

export class IndexedDbStore implements StationStore {
  private constructor(private readonly db: IDBDatabase) {}

  static async open(name = DB_NAME): Promise<IndexedDbStore> {
    if (typeof indexedDB === 'undefined') {
      throw new Error('Este navegador no permite guardar datos locales (IndexedDB). Use Chrome o Edge sin modo invitado.');
    }
    const request = indexedDB.open(name, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(JOBS)) db.createObjectStore(JOBS, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(SETTINGS)) db.createObjectStore(SETTINGS);
    };
    return new IndexedDbStore(await promisify(request));
  }

  async loadJobs(): Promise<JobRecord[]> {
    const tx = this.db.transaction(JOBS, 'readonly');
    const jobs = await promisify(tx.objectStore(JOBS).getAll() as IDBRequest<JobRecord[]>);
    return jobs.sort((a, b) => a.id - b.id);
  }

  async putJob(job: JobRecord): Promise<void> {
    const tx = this.db.transaction(JOBS, 'readwrite');
    tx.objectStore(JOBS).put(job);
    await done(tx);
  }

  async deleteJobs(ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    const tx = this.db.transaction(JOBS, 'readwrite');
    for (const id of ids) tx.objectStore(JOBS).delete(id);
    await done(tx);
  }

  async getSetting<T>(key: string): Promise<T | undefined> {
    const tx = this.db.transaction(SETTINGS, 'readonly');
    return (await promisify(tx.objectStore(SETTINGS).get(key))) as T | undefined;
  }

  async setSetting<T>(key: string, value: T): Promise<void> {
    const tx = this.db.transaction(SETTINGS, 'readwrite');
    tx.objectStore(SETTINGS).put(value, key);
    await done(tx);
  }
}

/** Almacén en memoria (pruebas y navegadores sin IndexedDB). */
export class MemoryStore implements StationStore {
  private readonly jobs = new Map<number, JobRecord>();
  private readonly settings = new Map<string, unknown>();

  async loadJobs(): Promise<JobRecord[]> {
    return [...this.jobs.values()].map((job) => structuredClone(job)).sort((a, b) => a.id - b.id);
  }

  async putJob(job: JobRecord): Promise<void> {
    this.jobs.set(job.id, structuredClone(job));
  }

  async deleteJobs(ids: number[]): Promise<void> {
    for (const id of ids) this.jobs.delete(id);
  }

  async getSetting<T>(key: string): Promise<T | undefined> {
    return structuredClone(this.settings.get(key)) as T | undefined;
  }

  async setSetting<T>(key: string, value: T): Promise<void> {
    this.settings.set(key, structuredClone(value));
  }
}

/** Cambio de estado de una etiqueta; los campos ausentes conservan su valor. */
export interface ItemStatusUpdate {
  status: ItemStatus;
  sdkCode?: string | null;
  message?: string | null;
  printerEpc?: string | null;
  printerTid?: string | null;
  sentAt?: string | null;
  finishedAt?: string | null;
}
