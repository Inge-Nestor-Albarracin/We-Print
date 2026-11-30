// Portado desde apps/api/src/jobs/jobs.service.ts. Mismas reglas; el historial vive en el navegador.
import { isHex, normalizeEpc } from './epc';
import { fnv1a64 } from './hash';
import { checkItem } from './item-validation';
import {
  type EpcSource,
  ITEM_STATUS_TEXT,
  type ItemStatus,
  type ItemView,
  JOB_STATUS_TEXT,
  type JobStatus,
  type JobSummaryView,
  type JobView,
} from './job-types';
import { findTemplate, type LabelTemplate, shiftLabel, TEMPLATES } from './label-layout';
import { type LabelPreview, PrintAttemptError } from './printer-adapter';
import type { PrintersRegistry, ResolvedPrinter } from './printers';
import { SerialQueue } from './serial-queue';
import { StationError } from './station-error';
import type { ItemRecord, ItemStatusUpdate, JobRecord, StationStore } from './store';

/** Límite por trabajo: cubre la carga masiva desde Excel (≈1000 tags ≈ 1 h de impresión). */
export const MAX_ITEMS_PER_JOB = 1000;
/** Trabajos que se conservan en el navegador; los más antiguos se borran al abrir la estación. */
export const MAX_STORED_JOBS = 200;
const STOPPING_STATUSES: ItemStatus[] = ['failed', 'epc_mismatch', 'needs_review'];
const VERIFIABLE_STATUSES: ItemStatus[] = ['printer_verified', 'printed_unverified', 'epc_mismatch', 'needs_review', 'failed'];

export interface PrintOffset {
  /** Milímetros hacia la derecha (negativo: hacia la izquierda). */
  xMm: number;
  /** Milímetros hacia abajo (negativo: hacia arriba). */
  yMm: number;
}

interface NormalizedItem {
  fields: Record<string, string>;
  epc: string;
  epcSource: EpcSource;
}

export interface TemplateView {
  id: string;
  name: string;
  kind: LabelTemplate['kind'];
  bulk: boolean;
  widthMm: number;
  heightMm: number;
  fields: LabelTemplate['fields'];
  epcHexLengths: number[];
}

/** Datos del motor que vienen de fuera (ajuste de posición y contador de retroceso del papel). */
export interface JobsContext {
  getPrintOffset(): PrintOffset;
  resetPaper(deviceName: string): void;
}

const now = () => new Date().toISOString();

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Comunicación cortada o sin confirmación tras enviar: la etiqueta puede haber salido o no. */
function isUncertain(error: StationError): boolean {
  if (error.code === 'SERVICE_TIMEOUT' || error.code === 'SERVICE_UNAVAILABLE' || error.code === 'INVALID_RESPONSE') return true;
  if (error.code !== 'SDK_ERROR' || !error.sdkCode) return false;
  const code = Number.parseInt(error.sdkCode, 10);
  // 0x180xxxx: fallos de comunicación USB/TCP; 0x280000C: tiempo de espera interno del SDK.
  return code >>> 16 === 0x180 || code === 0x280000c || isChipReadFailure(error);
}

/**
 * La impresora no pudo leer el chip tras recibir la etiqueta (0x2850001 TID, 0x2850002 EPC,
 * 0x2850005 lectura RFID). El 23/11/2026 la DLR-753Pro-300Z respondió «Error!» y aun así
 * imprimió el tag: el EPC puede haberse grabado o no.
 */
function isChipReadFailure(error: StationError): boolean {
  if (error.code !== 'SDK_ERROR' || !error.sdkCode) return false;
  return [0x2850001, 0x2850002, 0x2850005].includes(Number.parseInt(error.sdkCode, 10));
}

/**
 * Motor de trabajos. Guarda en el navegador cada cambio de estado antes de continuar; en
 * especial, «enviando» queda guardado ANTES de llamar a la impresora.
 */
export class JobsEngine {
  private readonly jobs = new Map<number, JobRecord>();
  private readonly byKey = new Map<string, number>();
  private readonly queues = new Map<string, SerialQueue>();
  private readonly running = new Set<Promise<void>>();
  private readonly stopRequests = new Set<number>();
  /** Trabajos pendientes o en curso por impresora (cadena interna del dispositivo). */
  private readonly busyDevices = new Map<string, number>();
  private nextId = 1;

  constructor(
    private readonly store: StationStore,
    private readonly printers: PrintersRegistry,
    private readonly context: JobsContext,
    private readonly epcHexLengths: number[],
  ) {}

  /**
   * Carga el historial. Lo que estaba enviándose cuando se cerró la pestaña queda «requiere
   * revisión» y lo pendiente se cancela: nada se reenvía solo.
   */
  async load(): Promise<number> {
    const stored = await this.store.loadJobs();
    const excess = stored.length - MAX_STORED_JOBS;
    const old = excess > 0 ? stored.slice(0, excess) : [];
    await this.store.deleteJobs(old.map((job) => job.id));
    let recovered = 0;
    for (const job of stored.slice(old.length)) {
      this.jobs.set(job.id, job);
      this.byKey.set(job.idempotencyKey, job.id);
      if (job.status !== 'queued' && job.status !== 'processing') continue;
      for (const item of job.items) {
        if (item.status === 'sending') {
          this.applyUpdate(item, {
            status: 'needs_review',
            message: 'La estación se cerró mientras se enviaba esta etiqueta. Compruebe el tag con el lector antes de reimprimir.',
            finishedAt: now(),
          });
          recovered += 1;
        } else if (item.status === 'pending') {
          this.applyUpdate(item, { status: 'cancelled', message: 'No se envió: la estación se cerró antes.', finishedAt: now() });
          recovered += 1;
        }
      }
      this.finalizeRecord(job);
      await this.store.putJob(job);
    }
    this.nextId = Math.max(0, ...stored.map((job) => job.id)) + 1;
    return recovered;
  }

  /** Espera a que terminen los trabajos en curso (usado en pruebas). */
  async whenIdle(): Promise<void> {
    while (this.running.size > 0) await Promise.allSettled([...this.running]);
  }

  templates(): TemplateView[] {
    return TEMPLATES.filter((template) => !template.retired).map((template) => ({
      id: template.id,
      name: template.name,
      kind: template.kind,
      bulk: template.bulk === true,
      widthMm: template.widthMm,
      heightMm: template.heightMm,
      fields: template.fields,
      epcHexLengths: this.epcHexLengths,
    }));
  }

  async preview(body: unknown): Promise<LabelPreview> {
    const input = asRecord(body);
    const printer = this.printers.resolve(input.printerId);
    const template = this.template(input.templateId);
    const item = this.normalizeItem(template, input, 1);
    return printer.adapter.preview(printer.deviceName, this.buildLabel(template, item.fields, item.epc, this.context.getPrintOffset()));
  }

  /** Diseño de la plantilla con el ajuste de posición de la estación aplicado. */
  private buildLabel(template: LabelTemplate, fields: Record<string, string>, epc: string, offset: PrintOffset) {
    return shiftLabel(template.build(fields, epc), offset.xMm, offset.yMm);
  }

  async create(body: unknown): Promise<{ job: JobView; replayed: boolean }> {
    const input = asRecord(body);
    const key = typeof input.idempotencyKey === 'string' ? input.idempotencyKey.trim() : '';
    if (key.length < 8 || key.length > 100) {
      throw new StationError('INVALID_REQUEST', 'Falta la clave de idempotencia del trabajo.');
    }
    const printer = this.printers.resolve(input.printerId);
    const template = this.template(input.templateId);
    const rawItems = Array.isArray(input.items) ? input.items : [];
    if (rawItems.length === 0) throw new StationError('INVALID_REQUEST', 'Añada al menos una etiqueta.');
    if (rawItems.length > MAX_ITEMS_PER_JOB) {
      throw new StationError('INVALID_REQUEST', `Un trabajo admite como máximo ${MAX_ITEMS_PER_JOB} etiquetas.`);
    }
    // Los EPC pueden repetirse (decisión de la empresa): no se comprueba unicidad.
    const items = rawItems.map((raw, index) => this.normalizeItem(template, asRecord(raw), index + 1));
    const payloadHash = fnv1a64(JSON.stringify({ mode: printer.mode, device: printer.deviceName, template: template.id, items }));

    const existingId = this.byKey.get(key);
    if (existingId !== undefined) {
      const existing = this.jobs.get(existingId)!;
      if (existing.payloadHash !== payloadHash) {
        throw new StationError('CONFLICT', 'Esta solicitud ya se usó para otro trabajo con datos distintos. Recargue la pantalla y vuelva a enviar.');
      }
      return { job: this.toView(existing), replayed: true };
    }

    const createdAt = now();
    const job: JobRecord = {
      id: this.nextId++,
      idempotencyKey: key,
      payloadHash,
      mode: printer.mode,
      printerLabel: `Impresora ${printer.summary.position} · ${printer.summary.label}`,
      printerSerial: null,
      templateId: template.id,
      sourceName: typeof input.sourceName === 'string' ? input.sourceName.trim().slice(0, 200) || null : null,
      status: 'queued',
      createdAt,
      finishedAt: null,
      items: items.map((item, index) => ({
        line: index + 1,
        fields: item.fields,
        expectedEpc: item.epc,
        epcSource: item.epcSource,
        status: 'pending',
        sdkCode: null,
        message: null,
        printerEpc: null,
        printerTid: null,
        sentAt: null,
        finishedAt: null,
        readerEpc: null,
        readerMatch: null,
        readerVerifiedAt: null,
        events: [{ at: createdAt, from: null, to: 'pending', detail: 'Etiqueta registrada' }],
      })),
    };
    // Se guarda antes de programarlo: si la pestaña se cierra ahora, al volver queda cancelado.
    await this.store.putJob(job);
    this.jobs.set(job.id, job);
    this.byKey.set(key, job.id);
    this.schedule(job.id, printer, template);
    return { job: this.toView(job), replayed: false };
  }

  get(id: number): JobView {
    return this.toView(this.record(id));
  }

  list(limit: number): JobSummaryView[] {
    const safeLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 20;
    return [...this.jobs.values()]
      .sort((a, b) => b.id - a.id)
      .slice(0, safeLimit)
      .map((job) => ({
        id: job.id,
        status: job.status,
        statusText: JOB_STATUS_TEXT[job.status],
        templateKind: findTemplate(job.templateId)?.kind ?? 'print',
        mode: job.mode,
        printerLabel: job.printerLabel,
        createdAt: job.createdAt,
        total: job.items.length,
        verified: job.items.filter((item) => item.status === 'printer_verified').length,
      }));
  }

  /** Registra la lectura del tag con un lector independiente (pistola UHF) y la contrasta. */
  async verify(jobId: number, line: number, body: unknown): Promise<JobView> {
    const job = this.record(jobId);
    const item = job.items.find((candidate) => candidate.line === line);
    if (!item) throw new StationError('JOB_NOT_FOUND', `El trabajo ${jobId} no tiene la línea ${line}.`);
    if (!VERIFIABLE_STATUSES.includes(item.status)) {
      throw new StationError('CONFLICT', 'Esta etiqueta todavía no se ha enviado o no se envió: no hay nada que verificar.');
    }
    const readerEpc = normalizeEpc(asRecord(body).epc);
    if (!readerEpc || !isHex(readerEpc)) {
      throw new StationError('INVALID_REQUEST', 'La lectura debe ser un EPC en hexadecimal (0-9, A-F).');
    }
    this.recordReading(item, readerEpc, readerEpc === item.expectedEpc);
    await this.store.putJob(job);
    return this.toView(job);
  }

  /**
   * Verificación por escaneo para lotes: el operario lee cualquier tag con la pistola y la
   * estación busca a qué línea del trabajo corresponde ese EPC.
   */
  async scan(jobId: number, body: unknown): Promise<{ job: JobView; line: number }> {
    const job = this.record(jobId);
    const readerEpc = normalizeEpc(asRecord(body).epc);
    if (!readerEpc || !isHex(readerEpc)) {
      throw new StationError('INVALID_REQUEST', 'La lectura debe ser un EPC en hexadecimal (0-9, A-F).');
    }
    // Como los EPC pueden repetirse, se marca la primera línea grabada con ese EPC que aún no
    // tenga lectura coincidente; si todas la tienen, se vuelve a registrar en la primera.
    const candidates = job.items.filter((item) => item.expectedEpc === readerEpc);
    if (candidates.length === 0) {
      throw new StationError('JOB_NOT_FOUND', `El EPC leído (${readerEpc}) no corresponde a ninguna etiqueta del trabajo ${job.id}.`);
    }
    const written = candidates.filter((candidate) => VERIFIABLE_STATUSES.includes(candidate.status));
    if (written.length === 0) {
      const first = candidates[0]!;
      throw new StationError('CONFLICT', `La línea ${first.line} de este trabajo no se grabó (${ITEM_STATUS_TEXT[first.status].toLowerCase()}).`);
    }
    const item = written.find((candidate) => candidate.readerMatch !== true) ?? written[0]!;
    this.recordReading(item, readerEpc, true);
    await this.store.putJob(job);
    return { job: this.toView(job), line: item.line };
  }

  /** El operario detiene el lote: termina la etiqueta en curso y no envía las siguientes. */
  stop(jobId: number): JobView {
    const job = this.record(jobId);
    if (job.status !== 'queued' && job.status !== 'processing') {
      throw new StationError('CONFLICT', `El trabajo ${jobId} ya terminó.`);
    }
    this.stopRequests.add(job.id);
    return this.toView(job);
  }

  /** Copia del trabajo para el Excel de resultados. */
  exportRecord(jobId: number): JobRecord {
    return structuredClone(this.record(jobId));
  }

  /** Hay trabajos en cola o imprimiéndose en esta impresora (cadena interna del dispositivo). */
  isPrinterBusy(deviceName: string): boolean {
    return this.busyDevices.has(deviceName);
  }

  /** Hay algún trabajo en cola o imprimiéndose (para avisar antes de cerrar la pestaña). */
  hasActiveJobs(): boolean {
    return this.busyDevices.size > 0;
  }

  private record(id: number): JobRecord {
    const job = Number.isInteger(id) ? this.jobs.get(id) : undefined;
    if (!job) throw new StationError('JOB_NOT_FOUND', `No existe el trabajo ${id}.`);
    return job;
  }

  private template(id: unknown): LabelTemplate {
    const template = typeof id === 'string' ? findTemplate(id) : undefined;
    if (!template) throw new StationError('INVALID_REQUEST', 'La plantilla indicada no existe.');
    if (template.retired) throw new StationError('INVALID_REQUEST', 'La plantilla indicada ya no se usa. Recargue la pantalla.');
    return template;
  }

  private normalizeItem(template: LabelTemplate, raw: Record<string, unknown>, line: number): NormalizedItem {
    const checked = checkItem(template, asRecord(raw.fields), raw.epc, this.epcHexLengths);
    if (checked.errors.length > 0) throw new StationError('INVALID_REQUEST', `Línea ${line}: ${checked.errors[0]}`);
    const epcSource: EpcSource = raw.epcSource === 'test' || raw.epcSource === 'import' ? raw.epcSource : 'manual';
    return { fields: checked.fields, epc: checked.epc, epcSource };
  }

  private schedule(jobId: number, printer: ResolvedPrinter, template: LabelTemplate): void {
    let queue = this.queues.get(printer.deviceName);
    if (!queue) {
      queue = new SerialQueue();
      this.queues.set(printer.deviceName, queue);
    }
    this.busyDevices.set(printer.deviceName, (this.busyDevices.get(printer.deviceName) ?? 0) + 1);
    const run: Promise<void> = queue
      .run(() => this.process(jobId, printer, template))
      .catch((error: unknown) => console.error(`[Trabajos] Trabajo ${jobId}:`, error))
      .finally(() => {
        this.running.delete(run);
        const pending = (this.busyDevices.get(printer.deviceName) ?? 1) - 1;
        if (pending > 0) this.busyDevices.set(printer.deviceName, pending);
        else this.busyDevices.delete(printer.deviceName);
      });
    this.running.add(run);
  }

  private async process(jobId: number, printer: ResolvedPrinter, template: LabelTemplate): Promise<void> {
    const job = this.record(jobId);
    job.status = 'processing';
    await this.store.putJob(job);
    let stopMessage: string | null = null;
    let printerSerial: string | undefined;
    // El ajuste de posición se fija al empezar: cambiarlo a mitad de lote no mezcla posiciones.
    const offset = this.context.getPrintOffset();

    for (const item of job.items) {
      if (item.status !== 'pending') continue;
      if (stopMessage === null && this.stopRequests.has(jobId)) {
        stopMessage = 'No se envió: el operario detuvo el lote.';
      }
      if (stopMessage !== null) {
        this.applyUpdate(item, { status: 'cancelled', message: stopMessage, finishedAt: now() });
        continue;
      }

      // El estado "enviando" queda guardado ANTES de llamar a la impresora: si la pestaña se
      // cierra aquí, al volver la etiqueta queda "requiere revisión" y nunca se reenvía sola.
      this.applyUpdate(item, { status: 'sending', sentAt: now() }, 'Enviando a la impresora');
      await this.store.putJob(job);

      try {
        const result = await printer.adapter.printRfidLabel(printer.deviceName, {
          label: this.buildLabel(template, item.fields, item.expectedEpc, offset),
          epcHex: item.expectedEpc,
        });
        printerSerial ??= result.printerSerial;
        const base = { printerEpc: result.readEpc ?? null, printerTid: result.readTid ?? null, finishedAt: now() };
        if (!result.readEpc) {
          this.applyUpdate(item, {
            ...base,
            status: 'printed_unverified',
            message: 'La impresora aceptó la etiqueta pero no devolvió la lectura del EPC. Verifíquela con el lector.',
          });
        } else if (result.readEpc === item.expectedEpc) {
          this.applyUpdate(item, { ...base, status: 'printer_verified', message: null }, result.rawRfid);
        } else {
          this.applyUpdate(item, {
            ...base,
            status: 'epc_mismatch',
            message: `La impresora leyó ${result.readEpc} y se esperaba ${item.expectedEpc}. Lote detenido: separe esta etiqueta.`,
          });
        }
      } catch (error) {
        const attempt =
          error instanceof PrintAttemptError
            ? error
            : new PrintAttemptError(true, error instanceof StationError ? error : new StationError('SDK_ERROR', String(error)));
        const cause = attempt.error;
        if (!attempt.sent) {
          this.applyUpdate(
            item,
            { status: 'failed', sdkCode: cause.sdkCode ?? null, message: `${cause.message} No salió ninguna etiqueta.`, finishedAt: now() },
            cause.detail,
          );
        } else if (isUncertain(cause)) {
          this.applyUpdate(
            item,
            {
              status: 'needs_review',
              sdkCode: cause.sdkCode ?? null,
              message: isChipReadFailure(cause)
                ? `La impresora no pudo leer el chip (${cause.message}). El tag puede haber salido impreso con o sin el EPC grabado: léalo con la pistola antes de reimprimir. Si se repite, calibre el RFID.`
                : `No se recibió confirmación de la impresora (${cause.message}). Compruebe el tag con el lector antes de reimprimir.`,
              finishedAt: now(),
            },
            cause.detail,
          );
        } else {
          this.applyUpdate(
            item,
            {
              status: 'failed',
              sdkCode: cause.sdkCode ?? null,
              message: `${cause.message} Si salió alguna etiqueta marcada «VOID», retírela.`,
              finishedAt: now(),
            },
            cause.detail,
          );
        }
      }
      await this.store.putJob(job);

      // Si la orden llegó a la impresora, ésta avanzó el rollo: el retroceso manual acumulado deja de contar.
      // (applyUpdate cambió el estado: se relee sin el estrechamiento de tipos de TypeScript.)
      const after: ItemStatus = (item as ItemRecord).status;
      if (after !== 'failed' || item.sdkCode !== null) this.context.resetPaper(printer.deviceName);
      if (STOPPING_STATUSES.includes(after)) stopMessage = `No se envió: el lote se detuvo en la línea ${item.line}.`;
    }

    this.stopRequests.delete(jobId);
    this.finalizeRecord(job, printerSerial);
    await this.store.putJob(job);
  }

  private finalizeRecord(job: JobRecord, printerSerial?: string): void {
    const statuses = job.items.map((item) => item.status);
    let status: JobStatus = 'completed';
    if (statuses.includes('needs_review')) status = 'needs_review';
    else if (statuses.some((value) => value === 'failed' || value === 'epc_mismatch' || value === 'cancelled')) status = 'stopped';
    job.status = status;
    job.printerSerial = printerSerial ?? job.printerSerial;
    job.finishedAt = now();
  }

  private applyUpdate(item: ItemRecord, update: ItemStatusUpdate, detail?: string): void {
    const from = item.status;
    item.status = update.status;
    if (update.sdkCode !== undefined) item.sdkCode = update.sdkCode;
    if (update.message !== undefined) item.message = update.message;
    if (update.printerEpc !== undefined) item.printerEpc = update.printerEpc;
    if (update.printerTid !== undefined) item.printerTid = update.printerTid;
    if (update.sentAt !== undefined) item.sentAt = update.sentAt;
    if (update.finishedAt !== undefined) item.finishedAt = update.finishedAt;
    item.events.push({ at: now(), from, to: update.status, detail: detail ?? update.message ?? null });
  }

  private recordReading(item: ItemRecord, readerEpc: string, match: boolean): void {
    item.readerEpc = readerEpc;
    item.readerMatch = match;
    item.readerVerifiedAt = now();
    item.events.push({
      at: item.readerVerifiedAt,
      from: item.status,
      to: item.status,
      detail: `Lectura con lector: ${readerEpc} (${match ? 'coincide' : 'NO coincide'})`,
    });
  }

  private toView(job: JobRecord): JobView {
    const template = findTemplate(job.templateId);
    return {
      id: job.id,
      status: job.status,
      statusText: JOB_STATUS_TEXT[job.status],
      mode: job.mode,
      printerLabel: job.printerLabel,
      printerSerial: job.printerSerial,
      templateId: job.templateId,
      templateName: template?.name ?? job.templateId,
      templateKind: template?.kind ?? 'print',
      sourceName: job.sourceName,
      stopRequested: this.stopRequests.has(job.id),
      createdAt: job.createdAt,
      finishedAt: job.finishedAt,
      items: job.items.map((item) => this.toItemView(item)),
    };
  }

  private toItemView(item: ItemRecord): ItemView {
    return {
      line: item.line,
      fields: { ...item.fields },
      expectedEpc: item.expectedEpc,
      epcSource: item.epcSource,
      status: item.status,
      statusText: ITEM_STATUS_TEXT[item.status],
      sdkCode: item.sdkCode,
      message: item.message,
      printerEpc: item.printerEpc,
      printerTid: item.printerTid,
      sentAt: item.sentAt,
      finishedAt: item.finishedAt,
      reader:
        item.readerEpc && item.readerVerifiedAt && item.readerMatch !== null
          ? { epc: item.readerEpc, match: item.readerMatch, verifiedAt: item.readerVerifiedAt }
          : null,
    };
  }
}
