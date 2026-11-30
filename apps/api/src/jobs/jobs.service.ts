import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { STATION_CONFIG, type StationConfig } from '../config';
import { StationError } from '../errors/station-error';
import { findTemplate, type LabelTemplate, shiftLabel, TEMPLATES } from '../labels/label-layout';
import { SerialQueue } from '../printers/dstp2x/serial-queue';
import { type LabelPreview, PrintAttemptError } from '../printers/printer-adapter';
import { PrintersService, type ResolvedPrinter } from '../printers/printers.service';
import { isHex, normalizeEpc } from './epc';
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
import { type ItemRow, type JobRow, JobsRepository } from './jobs.repository';
import { PaperStateService } from './paper-state.service';
import { type PrintOffset, SettingsService } from './settings.service';
import { JOBS_DB } from './tokens';

export { JOBS_DB };

/** Límite por trabajo: cubre la carga masiva desde Excel (≈1000 tags ≈ 1 h de impresión). */
export const MAX_ITEMS_PER_JOB = 1000;
const STOPPING_STATUSES: ItemStatus[] = ['failed', 'epc_mismatch', 'needs_review'];
const VERIFIABLE_STATUSES: ItemStatus[] = ['printer_verified', 'printed_unverified', 'epc_mismatch', 'needs_review', 'failed'];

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

@Injectable()
export class JobsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Trabajos');
  private readonly repo: JobsRepository;
  private readonly queues = new Map<string, SerialQueue>();
  private readonly running = new Set<Promise<void>>();
  private readonly stopRequests = new Set<number>();
  /** Trabajos pendientes o en curso por impresora (cadena interna del dispositivo). */
  private readonly busyDevices = new Map<string, number>();

  constructor(
    @Inject(STATION_CONFIG) private readonly config: StationConfig,
    @Inject(JOBS_DB) private readonly db: DatabaseSync,
    private readonly printers: PrintersService,
    private readonly settings: SettingsService,
    private readonly paper: PaperStateService,
  ) {
    this.repo = new JobsRepository(db);
  }

  onModuleInit(): void {
    const recovered = this.repo.transaction(() => {
      const count = this.repo.recoverInterrupted();
      for (const jobId of this.repo.unfinishedJobIds()) this.finalize(jobId);
      return count;
    });
    if (recovered > 0) this.logger.warn(`${recovered} etiqueta(s) interrumpidas por un reinicio quedaron marcadas para revisión o canceladas`);
  }

  async onModuleDestroy(): Promise<void> {
    await this.whenIdle();
    this.db.close();
  }

  /** Espera a que terminen los trabajos en curso (usado al cerrar y en pruebas). */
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
      epcHexLengths: this.config.epcHexLengths,
    }));
  }

  async preview(body: unknown): Promise<LabelPreview> {
    const input = asRecord(body);
    const printer = this.printers.resolve(input.printerId);
    const template = this.template(input.templateId);
    const item = this.normalizeItem(template, input, 1);
    return printer.adapter.preview(printer.deviceName, this.buildLabel(template, item.fields, item.epc, this.settings.getPrintOffset()));
  }

  /** Diseño de la plantilla con el ajuste de posición de la estación aplicado. */
  private buildLabel(template: LabelTemplate, fields: Record<string, string>, epc: string, offset: PrintOffset) {
    return shiftLabel(template.build(fields, epc), offset.xMm, offset.yMm);
  }

  create(body: unknown): { job: JobView; replayed: boolean } {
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

    const payloadHash = createHash('sha256')
      .update(JSON.stringify({ mode: printer.mode, device: printer.deviceName, template: template.id, items }))
      .digest('hex');

    const outcome = this.repo.transaction(() => {
      const existing = this.repo.findJobByKey(key);
      if (existing) {
        if (existing.payload_hash !== payloadHash) {
          throw new StationError(
            'CONFLICT',
            'Esta solicitud ya se usó para otro trabajo con datos distintos. Recargue la pantalla y vuelva a enviar.',
          );
        }
        return { jobId: existing.id, replayed: true };
      }
      const jobId = this.repo.insertJob({
        idempotencyKey: key,
        payloadHash,
        mode: printer.mode,
        printerLabel: `Impresora ${printer.summary.position} · ${printer.summary.label}`,
        templateId: template.id,
        sourceName: typeof input.sourceName === 'string' ? input.sourceName.trim().slice(0, 200) || null : null,
        items,
      });
      return { jobId, replayed: false };
    });

    if (!outcome.replayed) this.schedule(outcome.jobId, printer, template);
    return { job: this.get(outcome.jobId), replayed: outcome.replayed };
  }

  get(id: number): JobView {
    const job = Number.isInteger(id) ? this.repo.findJob(id) : undefined;
    if (!job) throw new StationError('JOB_NOT_FOUND', `No existe el trabajo ${id}.`);
    return this.toView(job);
  }

  list(limit: number): JobSummaryView[] {
    const safeLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 20;
    return this.repo.listJobs(safeLimit).map((job) => {
      const items = this.repo.items(job.id);
      return {
        id: job.id,
        status: job.status,
        statusText: JOB_STATUS_TEXT[job.status],
        templateKind: findTemplate(job.template_id)?.kind ?? 'print',
        mode: job.mode,
        printerLabel: job.printer_label,
        createdAt: job.created_at,
        total: items.length,
        verified: items.filter((item) => item.status === 'printer_verified').length,
      };
    });
  }

  /** Registra la lectura del tag con un lector independiente (pistola UHF) y la contrasta. */
  verify(jobId: number, line: number, body: unknown): JobView {
    const job = this.get(jobId);
    const item = this.repo.item(job.id, line);
    if (!item) throw new StationError('JOB_NOT_FOUND', `El trabajo ${jobId} no tiene la línea ${line}.`);
    if (!VERIFIABLE_STATUSES.includes(item.status)) {
      throw new StationError('CONFLICT', 'Esta etiqueta todavía no se ha enviado o no se envió: no hay nada que verificar.');
    }
    const readerEpc = normalizeEpc(asRecord(body).epc);
    if (!readerEpc || !isHex(readerEpc)) {
      throw new StationError('INVALID_REQUEST', 'La lectura debe ser un EPC en hexadecimal (0-9, A-F).');
    }
    this.repo.recordReading(item, readerEpc, readerEpc === item.expected_epc);
    return this.get(job.id);
  }

  /**
   * Verificación por escaneo para lotes: el operario lee cualquier tag con la pistola y la
   * estación busca a qué línea del trabajo corresponde ese EPC.
   */
  scan(jobId: number, body: unknown): { job: JobView; line: number } {
    const job = this.get(jobId);
    const readerEpc = normalizeEpc(asRecord(body).epc);
    if (!readerEpc || !isHex(readerEpc)) {
      throw new StationError('INVALID_REQUEST', 'La lectura debe ser un EPC en hexadecimal (0-9, A-F).');
    }
    // Como los EPC pueden repetirse, se marca la primera línea grabada con ese EPC que aún no
    // tenga lectura coincidente; si todas la tienen, se vuelve a registrar en la primera.
    const candidates = this.repo.itemsByEpc(job.id, readerEpc);
    if (candidates.length === 0) {
      throw new StationError('JOB_NOT_FOUND', `El EPC leído (${readerEpc}) no corresponde a ninguna etiqueta del trabajo ${job.id}.`);
    }
    const written = candidates.filter((candidate) => VERIFIABLE_STATUSES.includes(candidate.status));
    if (written.length === 0) {
      const first = candidates[0]!;
      throw new StationError('CONFLICT', `La línea ${first.line} de este trabajo no se grabó (${ITEM_STATUS_TEXT[first.status].toLowerCase()}).`);
    }
    const item = written.find((candidate) => candidate.reader_match !== 1) ?? written[0]!;
    this.repo.recordReading(item, readerEpc, true);
    return { job: this.get(job.id), line: item.line };
  }

  epcHexLengths(): number[] {
    return this.config.epcHexLengths;
  }

  /** El operario detiene el lote: termina la etiqueta en curso y no envía las siguientes. */
  stop(jobId: number): JobView {
    const job = this.get(jobId);
    if (job.status !== 'queued' && job.status !== 'processing') {
      throw new StationError('CONFLICT', `El trabajo ${jobId} ya terminó.`);
    }
    this.stopRequests.add(job.id);
    this.logger.log(`Trabajo ${jobId}: el operario pidió detener el lote`);
    return this.get(job.id);
  }

  /** Filas para el Excel de resultados (también sirve para volver a cargar lo no grabado). */
  exportRows(jobId: number): { job: JobView; rows: ItemRow[] } {
    const job = this.get(jobId);
    return { job, rows: this.repo.items(job.id) };
  }

  private template(id: unknown): LabelTemplate {
    const template = typeof id === 'string' ? findTemplate(id) : undefined;
    if (!template) throw new StationError('INVALID_REQUEST', 'La plantilla indicada no existe.');
    if (template.retired) throw new StationError('INVALID_REQUEST', 'La plantilla indicada ya no se usa. Recargue la pantalla.');
    return template;
  }

  private normalizeItem(template: LabelTemplate, raw: Record<string, unknown>, line: number): NormalizedItem {
    const checked = checkItem(template, asRecord(raw.fields), raw.epc, this.config.epcHexLengths);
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
      .catch((error: unknown) => this.logger.error(`Trabajo ${jobId}: ${error instanceof Error ? error.stack : String(error)}`))
      .finally(() => {
        this.running.delete(run);
        const pending = (this.busyDevices.get(printer.deviceName) ?? 1) - 1;
        if (pending > 0) this.busyDevices.set(printer.deviceName, pending);
        else this.busyDevices.delete(printer.deviceName);
      });
    this.running.add(run);
  }

  /** Hay trabajos en cola o imprimiéndose en esta impresora (cadena interna del dispositivo). */
  isPrinterBusy(deviceName: string): boolean {
    return this.busyDevices.has(deviceName);
  }

  private async process(jobId: number, printer: ResolvedPrinter, template: LabelTemplate): Promise<void> {
    this.repo.updateJob(jobId, 'processing');
    let stopMessage: string | null = null;
    let printerSerial: string | undefined;
    // El ajuste de posición se fija al empezar: cambiarlo a mitad de lote no mezcla posiciones.
    const offset = this.settings.getPrintOffset();

    for (const pending of this.repo.items(jobId)) {
      if (pending.status !== 'pending') continue;
      if (stopMessage === null && this.stopRequests.has(jobId)) {
        stopMessage = 'No se envió: el operario detuvo el lote.';
      }
      if (stopMessage !== null) {
        this.repo.updateItem(pending, { status: 'cancelled', message: stopMessage, finishedAt: now() });
        continue;
      }

      // El estado "enviando" queda guardado ANTES de llamar a la impresora: si el proceso se
      // corta aquí, al reiniciar la etiqueta queda "requiere revisión" y nunca se reenvía sola.
      this.repo.updateItem(pending, { status: 'sending', sentAt: now() }, 'Enviando a la impresora');
      const item = this.repo.item(jobId, pending.line)!;
      const fields = JSON.parse(item.fields_json) as Record<string, string>;

      try {
        const result = await printer.adapter.printRfidLabel(printer.deviceName, {
          label: this.buildLabel(template, fields, item.expected_epc, offset),
          epcHex: item.expected_epc,
        });
        printerSerial ??= result.printerSerial;
        const base = { printerEpc: result.readEpc ?? null, printerTid: result.readTid ?? null, finishedAt: now() };
        if (!result.readEpc) {
          this.repo.updateItem(item, {
            ...base,
            status: 'printed_unverified',
            message: 'La impresora aceptó la etiqueta pero no devolvió la lectura del EPC. Verifíquela con el lector.',
          });
        } else if (result.readEpc === item.expected_epc) {
          this.repo.updateItem(item, { ...base, status: 'printer_verified', message: null }, result.rawRfid);
        } else {
          this.repo.updateItem(item, {
            ...base,
            status: 'epc_mismatch',
            message: `La impresora leyó ${result.readEpc} y se esperaba ${item.expected_epc}. Lote detenido: separe esta etiqueta.`,
          });
        }
      } catch (error) {
        const attempt =
          error instanceof PrintAttemptError
            ? error
            : new PrintAttemptError(true, error instanceof StationError ? error : new StationError('SDK_ERROR', String(error)));
        const cause = attempt.error;
        if (!attempt.sent) {
          this.repo.updateItem(item, {
            status: 'failed',
            sdkCode: cause.sdkCode ?? null,
            message: `${cause.message} No salió ninguna etiqueta.`,
            finishedAt: now(),
          }, cause.detail);
        } else if (isUncertain(cause)) {
          this.repo.updateItem(item, {
            status: 'needs_review',
            sdkCode: cause.sdkCode ?? null,
            message: isChipReadFailure(cause)
              ? `La impresora no pudo leer el chip (${cause.message}). El tag puede haber salido impreso con o sin el EPC grabado: léalo con la pistola antes de reimprimir. Si se repite, calibre el RFID.`
              : `No se recibió confirmación de la impresora (${cause.message}). Compruebe el tag con el lector antes de reimprimir.`,
            finishedAt: now(),
          }, cause.detail);
        } else {
          this.repo.updateItem(item, {
            status: 'failed',
            sdkCode: cause.sdkCode ?? null,
            message: `${cause.message} Si salió alguna etiqueta marcada «VOID», retírela.`,
            finishedAt: now(),
          }, cause.detail);
        }
      }

      const after = this.repo.item(jobId, item.line)!;
      // Si la orden llegó a la impresora, ésta avanzó el rollo: el retroceso manual acumulado deja de contar.
      if (after.status !== 'failed' || after.sdk_code !== null) this.paper.reset(printer.deviceName);
      if (STOPPING_STATUSES.includes(after.status)) stopMessage = `No se envió: el lote se detuvo en la línea ${item.line}.`;
    }

    this.stopRequests.delete(jobId);
    this.finalize(jobId, printerSerial);
  }

  private finalize(jobId: number, printerSerial?: string): void {
    const statuses = this.repo.items(jobId).map((item) => item.status);
    let status: JobStatus = 'completed';
    if (statuses.includes('needs_review')) status = 'needs_review';
    else if (statuses.some((value) => value === 'failed' || value === 'epc_mismatch' || value === 'cancelled')) status = 'stopped';
    this.repo.updateJob(jobId, status, { printerSerial: printerSerial ?? null, finished: true });
  }

  private toView(job: JobRow): JobView {
    const template = findTemplate(job.template_id);
    return {
      id: job.id,
      status: job.status,
      statusText: JOB_STATUS_TEXT[job.status],
      mode: job.mode,
      printerLabel: job.printer_label,
      printerSerial: job.printer_serial,
      templateId: job.template_id,
      templateName: template?.name ?? job.template_id,
      templateKind: template?.kind ?? 'print',
      sourceName: job.source_name,
      stopRequested: this.stopRequests.has(job.id),
      createdAt: job.created_at,
      finishedAt: job.finished_at,
      items: this.repo.items(job.id).map((item) => this.toItemView(item)),
    };
  }

  private toItemView(item: ItemRow): ItemView {
    return {
      line: item.line,
      fields: JSON.parse(item.fields_json) as Record<string, string>,
      expectedEpc: item.expected_epc,
      epcSource: item.epc_source,
      status: item.status,
      statusText: ITEM_STATUS_TEXT[item.status],
      sdkCode: item.sdk_code,
      message: item.message,
      printerEpc: item.printer_epc,
      printerTid: item.printer_tid,
      sentAt: item.sent_at,
      finishedAt: item.finished_at,
      reader:
        item.reader_epc && item.reader_verified_at
          ? { epc: item.reader_epc, match: item.reader_match === 1, verifiedAt: item.reader_verified_at }
          : null,
    };
  }
}
