import { XLSX_MIME, type ExcelFile } from '../core/excel';
import { Station } from '../core/station';
import { StationError } from '../core/station-error';
import { IndexedDbStore, MemoryStore, type StationStore } from '../core/store';
import type {
  ImportView,
  JobSummaryView,
  JobView,
  LabelPreview,
  ModeView,
  NewJobItem,
  PrinterListView,
  PrinterMode,
  PrinterStatusView,
  PrintOffset,
  TemplateView,
} from './types';

/**
 * Puerta de la pantalla hacia la estación. Antes era una API local (NestJS); ahora la estación
 * se ejecuta dentro del navegador y habla directamente con DSTP2xWebPrtServer en este PC.
 * Se conserva la misma forma (`api.*` asíncrono y `ApiError`) para que la pantalla no cambie.
 */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly detail?: string,
  ) {
    super(message);
  }
}

const TAB_LOCK = 'wetracking-estacion';

/**
 * Sólo una pestaña puede ser la estación: el historial se guarda en este navegador y la
 * impresora no admite dos programas a la vez. La pestaña que abre primero toma el cerrojo y lo
 * conserva mientras está abierta.
 */
function acquireTabLock(): Promise<boolean> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    locks
      .request(TAB_LOCK, { ifAvailable: true }, (lock) => {
        resolve(lock !== null);
        // Mientras la promesa no se resuelva, el cerrojo sigue tomado (hasta cerrar la pestaña).
        return lock ? new Promise<void>(() => undefined) : undefined;
      })
      .catch(() => resolve(true));
  });
}

async function openStore(): Promise<StationStore> {
  try {
    return await IndexedDbStore.open();
  } catch (error) {
    console.warn('[Estación] Sin almacenamiento local; el historial se perderá al cerrar la pestaña.', error);
    return new MemoryStore();
  }
}

let opening: Promise<Station> | undefined;

function station(): Promise<Station> {
  opening ??= (async () => {
    if (!(await acquireTabLock())) {
      throw new ApiError(
        'OTHER_TAB',
        'La estación ya está abierta en otra pestaña o ventana de este navegador. Use esa o ciérrela y recargue esta página.',
      );
    }
    const opened = await Station.open({ store: await openStore() });
    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', (event) => {
        // Cerrar con un lote en marcha lo interrumpe: el navegador pide confirmación.
        if (opened.hasActiveJobs()) event.preventDefault();
      });
    }
    return opened;
  })();
  return opening;
}

function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (error instanceof StationError) return new ApiError(error.code, error.message, error.detail);
  return new ApiError('ERROR', 'Se produjo un error inesperado en la estación.', error instanceof Error ? error.message : String(error));
}

async function run<T>(work: (current: Station) => T | Promise<T>): Promise<T> {
  try {
    const current = await station();
    // Copia: la pantalla nunca comparte objetos con el motor de trabajos.
    return structuredClone(await work(current));
  } catch (error) {
    throw toApiError(error);
  }
}

/** Descarga un archivo generado en el navegador. */
function saveFile(file: ExcelFile): void {
  const url = URL.createObjectURL(new Blob([file.data], { type: XLSX_MIME }));
  const link = document.createElement('a');
  link.href = url;
  link.download = file.fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export const api = {
  /** Etiquetas que quedaron interrumpidas al cerrar la estación la última vez. */
  recovered: () => run((s) => s.recovered),
  getMode: () => run<ModeView>((s) => s.getMode()),
  setMode: (mode: PrinterMode) => run<ModeView>((s) => s.setMode(mode)),
  setServiceUrl: (url: string) => run<ModeView>((s) => s.setServiceUrl(url)),
  setNetworkPrinters: (list: string) => run<ModeView>((s) => s.setNetworkPrinters(list)),
  listPrinters: () => run<PrinterListView>((s) => s.listPrinters()),
  printerStatus: (id: string) => run<PrinterStatusView>((s) => s.printerStatus(id)),
  templates: () => run<TemplateView[]>((s) => s.templates()),
  preview: (body: { printerId: string; templateId: string; fields: Record<string, string>; epc: string }) =>
    run<LabelPreview>((s) => s.preview(body)),
  createJob: (body: { idempotencyKey: string; printerId: string; templateId: string; items: NewJobItem[]; sourceName?: string }) =>
    run<JobView>((s) => s.createJob(body)),
  parseImport: async (file: File, templateId: string) => {
    const data = await file.arrayBuffer();
    return run<ImportView>((s) => s.parseImport({ fileName: file.name, data }, templateId));
  },
  stopJob: (id: number) => run<JobView>((s) => s.stopJob(id)),
  scanJob: (id: number, epc: string) => run<{ job: JobView; line: number }>((s) => s.scanJob(id, epc)),
  movePaper: (printerId: string, direction: 'forward' | 'backward', distanceMm: number) =>
    run<{ message: string }>((s) => s.movePaper(printerId, direction, distanceMm)),
  calibrate: (printerId: string, target: 'label' | 'rfid') => run<{ message: string }>((s) => s.calibrate(printerId, target)),
  restartPrinter: (printerId: string) => run<{ message: string }>((s) => s.restartPrinter(printerId)),
  getPrintOffset: () => run<PrintOffset>((s) => s.getPrintOffset()),
  setPrintOffset: (offset: PrintOffset) => run<PrintOffset>((s) => s.setPrintOffset(offset)),
  downloadImportTemplate: async () => saveFile(await run((s) => s.importTemplate())),
  downloadResults: async (id: number) => saveFile(await run((s) => s.exportResults(id))),
  getJob: (id: number) => run<JobView>((s) => s.getJob(id)),
  listJobs: (limit = 10) => run<JobSummaryView[]>((s) => s.listJobs(limit)),
  verifyItem: (jobId: number, line: number, epc: string) => run<JobView>((s) => s.verifyItem(jobId, line, epc)),
};
