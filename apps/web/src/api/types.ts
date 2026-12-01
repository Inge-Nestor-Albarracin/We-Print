/** Vistas que la estación entrega a la pantalla (ver src/core: printers.ts, jobs.ts, excel.ts). */
export type PrinterMode = 'simulator' | 'real';

export interface ModeView {
  mode: PrinterMode;
  serviceUrl: string;
  networkPrinters: string[];
  simulatorScenario: string;
}

export interface PrinterSummary {
  id: string;
  position: number;
  label: string;
  port: 'USB' | 'RED';
}

export interface PrinterListView {
  mode: PrinterMode;
  printers: PrinterSummary[];
  searchedAt: string;
}

export type StatusSeverity = 'info' | 'warning' | 'error';

export interface TranslatedStatus {
  code: number;
  severity: StatusSeverity;
  text: string;
}

export interface TemplateField {
  key: string;
  label: string;
  maxLength: number;
  required: boolean;
}

export type TemplateKind = 'print' | 'encode';

export interface TemplateView {
  id: string;
  name: string;
  kind: TemplateKind;
  /** Plantilla de la carga masiva desde Excel. */
  bulk: boolean;
  widthMm: number;
  heightMm: number;
  fields: TemplateField[];
  epcHexLengths: number[];
}

export interface LabelPreview {
  mimeType: string;
  base64: string;
}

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

export interface ItemView {
  line: number;
  fields: Record<string, string>;
  expectedEpc: string;
  epcSource: 'manual' | 'test' | 'import';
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
  templateKind: TemplateKind;
  sourceName: string | null;
  stopRequested: boolean;
  createdAt: string;
  finishedAt: string | null;
  items: ItemView[];
  replayed?: boolean;
}

export interface ImportRowView {
  rowNumber: number;
  epc: string;
  fields: Record<string, string>;
  errors: string[];
}

export interface ImportView {
  fileName: string;
  sheetName: string;
  templateId: string;
  total: number;
  valid: number;
  invalid: number;
  rows: ImportRowView[];
}

export interface JobSummaryView {
  id: number;
  status: JobStatus;
  statusText: string;
  templateKind: TemplateKind;
  mode: string;
  printerLabel: string;
  createdAt: string;
  total: number;
  verified: number;
}

export interface NewJobItem {
  fields: Record<string, string>;
  epc: string;
  epcSource: 'manual' | 'test' | 'import';
}

export interface PrinterStatusView extends PrinterSummary {
  mode: PrinterMode;
  model: string | null;
  serialNumber: string | null;
  firmware: string | null;
  ready: boolean;
  summary: string;
  statuses: TranslatedStatus[];
  vendorDescription: string | null;
  checkedAt: string;
}

/** Ajuste de posición de impresión en mm: X positivo a la derecha, Y positivo hacia abajo. */
export interface PrintOffset {
  xMm: number;
  yMm: number;
}
