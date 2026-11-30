// Portado desde apps/api (estación local). La web estática lo ejecuta en el navegador.
export type ItemStatus =
  | 'pending'
  | 'sending'
  | 'printer_verified'
  | 'printed_unverified'
  | 'epc_mismatch'
  | 'failed'
  | 'needs_review'
  | 'cancelled';

export type JobStatus = 'queued' | 'processing' | 'completed' | 'stopped' | 'needs_review';

export type EpcSource = 'manual' | 'test' | 'import';

export const ITEM_STATUS_TEXT: Record<ItemStatus, string> = {
  pending: 'Pendiente',
  sending: 'Enviando a la impresora…',
  printer_verified: 'EPC grabado y verificado por la impresora',
  printed_unverified: 'Enviada; la impresora no devolvió lectura del EPC',
  epc_mismatch: 'El EPC leído no coincide con el esperado',
  failed: 'No se grabó',
  needs_review: 'Requiere revisión: resultado incierto',
  cancelled: 'No enviada (lote detenido)',
};

export const JOB_STATUS_TEXT: Record<JobStatus, string> = {
  queued: 'En cola',
  processing: 'Imprimiendo',
  completed: 'Completado',
  stopped: 'Detenido',
  needs_review: 'Requiere revisión',
};

export interface ItemView {
  line: number;
  fields: Record<string, string>;
  expectedEpc: string;
  epcSource: EpcSource;
  status: ItemStatus;
  statusText: string;
  sdkCode: string | null;
  message: string | null;
  printerEpc: string | null;
  printerTid: string | null;
  sentAt: string | null;
  finishedAt: string | null;
  reader: { epc: string; match: boolean; verifiedAt: string } | null;
}

export interface JobView {
  id: number;
  status: JobStatus;
  statusText: string;
  mode: string;
  printerLabel: string;
  printerSerial: string | null;
  templateId: string;
  templateName: string;
  /** "encode": trabajo de sólo modificar EPC, sin diseño impreso. */
  templateKind: 'print' | 'encode';
  /** Nombre del archivo Excel de origen en la carga masiva. */
  sourceName: string | null;
  /** El operario pidió detener el lote y está terminando la etiqueta en curso. */
  stopRequested: boolean;
  createdAt: string;
  finishedAt: string | null;
  items: ItemView[];
}

export interface JobSummaryView {
  id: number;
  status: JobStatus;
  statusText: string;
  templateKind: 'print' | 'encode';
  mode: string;
  printerLabel: string;
  createdAt: string;
  total: number;
  verified: number;
}
