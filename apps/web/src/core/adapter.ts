// Portado desde apps/api (estación local). La web estática lo ejecuta en el navegador.
import type { PrinterDpi, PrinterEmulation } from './config';
import { StationError } from './station-error';
import type { LabelSpec } from './label-layout';
import {
  type CalibrationTarget,
  type DetectedDevice,
  type LabelPreview,
  type PaperDirection,
  parseOutRfid,
  PrintAttemptError,
  type PrinterAdapter,
  type PrinterInfo,
  type RfidPrintRequest,
  type RfidPrintResult,
} from './printer-adapter';
import { translateStatusCode } from './translations';
import { describeDevice, parseCodeList, splitEnumList } from './device-name';
import { Dstp2xClient, type Dstp2xOutParams } from './client';
import { SerialQueue } from './serial-queue';

/** rtnCode del SDK (decimal) que no deben tratarse como fallo de la operación. */
const USB_PRINTER_NOT_ENUMERATED = String(0x5000001);
const DEVICE_NOT_IN_ENUM_LIST = String(0x5010001);

/** Tiempo de envío/recepción recomendado por el FAQ del SDK (3000–5000 ms); se usa también por red. */
const COMM_TIMEOUT_MS = '5000';
/** Prefijo interno de las impresoras de red configuradas: "tcp://IP:puerto" (no es del SDK). */
const NETWORK_PREFIX = 'tcp://';

const EMULATION_CODE: Record<PrinterEmulation, string> = { zpl: '1', tspl: '2' };
const DPI_CODE: Record<PrinterDpi, string> = { 203: '1', 300: '2', 600: '3' };
const CODE_DATAMATRIX = '71';
const CODE_QR = '58';
/** Lectura tras grabar: 1 (TID) + 2 (EPC). */
const READ_TID_AND_EPC = '3';
/** La calibración RFID avanza despacio varios tags: se le da margen amplio. */
const CALIBRATION_TIMEOUT_MS = 120000;
const MOVE_TIMEOUT_MS = 20000;
/**
 * Estados principales con los que no se envía una etiqueta: ocupada (2), datos pendientes (3),
 * cancelando reintento (7), reimpresión en curso (8), verificación RFID (9) e instrucción RFID (10).
 * El 23/11/2026 la DLR-753Pro-300Z quedó en «reimpresión en curso» tras tags VOID y cada envío
 * posterior agotó el tiempo de espera.
 */
const BLOCKING_MAIN_STATUS = [2, 3, 7, 8, 9, 10];
const FONT_NAME = 'Arial';

export interface Dstp2xPrintSettings {
  emulation: PrinterEmulation;
  dpi: PrinterDpi;
  printTimeoutMs: number;
  /** Impresoras por cable de red, "IP:puerto"; se conectan directamente con ConnNetworkDev. */
  networkPrinters?: string[];
}

function isSdkError(error: unknown, sdkCode?: string): error is StationError {
  return error instanceof StationError && error.code === 'SDK_ERROR' && (sdkCode === undefined || error.sdkCode === sdkCode);
}

function text(out: Dstp2xOutParams, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = out[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

const mm = (value: number) => String(Math.round(value * 100) / 100);

function asStationError(error: unknown): StationError {
  if (error instanceof StationError) return error;
  return new StationError('SDK_ERROR', 'Error inesperado al comunicarse con la impresora.', String(error));
}

function imageMimeType(base64: string): string {
  if (base64.startsWith('iVBOR')) return 'image/png';
  if (base64.startsWith('/9j/')) return 'image/jpeg';
  if (base64.startsWith('Qk')) return 'image/bmp';
  return 'image/png';
}

/**
 * Adaptador real: habla con DSTP2xWebPrtServer. Cada operación conecta, trabaja y
 * desconecta, siempre en serie, para no retener el USB (o la conexión TCP) entre operaciones.
 */
export class Dstp2xAdapter implements PrinterAdapter {
  readonly kind = 'real' as const;
  private readonly logger = console;
  private readonly queue = new SerialQueue('wetracking-impresora');

  constructor(
    private readonly client: Dstp2xClient,
    private readonly settings: Dstp2xPrintSettings = { emulation: 'zpl', dpi: 300, printTimeoutMs: 30000 },
  ) {}

  enumerate(): Promise<DetectedDevice[]> {
    return this.queue.run(() => this.enumerateUnlocked());
  }

  getInfo(deviceName: string): Promise<PrinterInfo> {
    return this.queue.run(() => this.withDevice(deviceName, (devHdl) => this.readInfo(devHdl)));
  }

  printRfidLabel(deviceName: string, request: RfidPrintRequest): Promise<RfidPrintResult> {
    return this.queue.run(async () => {
      let sent = false;
      try {
        return await this.withDevice(deviceName, async (devHdl) => {
          const info = await this.readInfo(devHdl);
          // isReady puede valer 1 aunque la impresora siga con una reimpresión pendiente tras un
          // tag VOID; enviar otra etiqueta en ese estado acaba en tiempo de espera agotado.
          const blocking = info.mainStatusCodes.filter((code) => BLOCKING_MAIN_STATUS.includes(code));
          if (!info.ready || blocking.length > 0) {
            const reasons = [...info.errorCodes, ...blocking].map((code) => translateStatusCode(code).text);
            const stuck = blocking.some((code) => code === 7 || code === 8);
            throw new StationError(
              'PRINTER_NOT_READY',
              `La impresora no está lista${reasons.length ? `: ${reasons.join('; ')}` : ''}. No se envió la etiqueta.${
                stuck ? ' Retire las etiquetas «VOID» que hayan salido y use «Reiniciar impresora» en Control del papel.' : ''
              }`,
              info.vendorDescription,
            );
          }
          return await this.withCanvas(devHdl, request.label, '0', async (lcHdl) => {
            // Banco EPC (1) en formato hexadecimal (2). Sin esta llamada no se graba nada en el chip.
            await this.client.call('web_DSTP2x_LcRfid_SetData', {
              lcHdl,
              rfidRgnType: '1',
              rfidDataFmt: '2',
              data: request.epcHex,
            });
            sent = true;
            const out = await this.client.call(
              'web_DSTP2x_PrintLc',
              { devHdl, lcHdl, outFileType: '0', rfidReadType: READ_TID_AND_EPC },
              // Margen sobre el tiempo de impresión del SDK para que éste informe antes que nuestro cliente.
              { timeoutMs: Math.round(this.settings.printTimeoutMs * 1.5) },
            );
            const rfid = parseOutRfid(out.outRFID);
            return {
              printerSerial: info.serialNumber,
              readEpc: rfid.epc,
              readTid: rfid.tid,
              rawRfid: typeof out.outRFID === 'string' ? out.outRFID : undefined,
            };
          });
        });
      } catch (error) {
        const cause = asStationError(error);
        if (!sent) throw new PrintAttemptError(false, cause);
        // Tras un fallo con la orden ya enviada, se añade lo que reporta la impresora para el diagnóstico.
        const state = await this.describeProblems(deviceName).catch(() => undefined);
        throw new PrintAttemptError(
          true,
          state ? new StationError(cause.code, `${cause.message} La impresora indica: ${state}.`, cause.detail, cause.sdkCode) : cause,
        );
      }
    });
  }

  /** Reinicia la impresora (SDK: RestartPrt, equivale a un reinicio completo y borra su caché). */
  restart(deviceName: string): Promise<void> {
    return this.queue.run(() =>
      this.withDevice(deviceName, async (devHdl) => {
        await this.client.call('web_DSTP2x_RestartPrt', { devHdl }, { timeoutMs: MOVE_TIMEOUT_MS });
      }),
    );
  }

  /** Estados y errores relevantes (sin «en reposo», «sin datos» ni «lectura completada»). */
  private async describeProblems(deviceName: string): Promise<string | undefined> {
    const info = await this.withDevice(deviceName, (devHdl) => this.readInfo(devHdl));
    const texts = [...info.errorCodes, ...info.warningCodes, ...info.mainStatusCodes.filter((code) => ![1, 4, 6].includes(code))].map(
      (code) => translateStatusCode(code).text,
    );
    return texts.length > 0 ? texts.join('; ') : undefined;
  }

  preview(deviceName: string, label: LabelSpec): Promise<LabelPreview> {
    return this.queue.run(() =>
      this.withDevice(deviceName, (devHdl) =>
        this.withCanvas(devHdl, label, '3', async (lcHdl) => {
          const out = await this.client.call('web_DSTP2x_PrintLc', { devHdl, lcHdl, outFileType: '1', rfidReadType: '0' });
          const base64 = String(out.outFile ?? '').replace(/^data:image\/\w+;base64,/, '');
          if (base64.length < 100) {
            throw new StationError('INVALID_RESPONSE', 'El servicio de impresión no devolvió la imagen de la vista previa.');
          }
          return { mimeType: imageMimeType(base64), base64 };
        }),
      ),
    );
  }

  movePaper(deviceName: string, direction: PaperDirection, distanceMm: number): Promise<void> {
    return this.queue.run(() =>
      this.withDevice(deviceName, async (devHdl) => {
        // Según el manual, MovePaper requiere el módulo RFID activado (la DLR-753Pro-300Z lo tiene).
        await this.client.call(
          'web_DSTP2x_MovePaper',
          { devHdl, direction: direction === 'backward' ? '1' : '0', distance: mm(distanceMm) },
          { timeoutMs: MOVE_TIMEOUT_MS },
        );
      }),
    );
  }

  calibrate(deviceName: string, target: CalibrationTarget): Promise<void> {
    return this.queue.run(() =>
      this.withDevice(deviceName, async (devHdl) => {
        const funcName = target === 'rfid' ? 'web_DSTP2x_RFID_LocateLabel' : 'web_DSTP2x_LocateLabel';
        await this.client.call(funcName, { devHdl }, { timeoutMs: CALIBRATION_TIMEOUT_MS });
      }),
    );
  }

  private async enumerateUnlocked(): Promise<DetectedDevice[]> {
    await this.client.call('web_DSTP2x_SetLibLang', { language: '1' });
    // Las de red no se buscan (enumType 2 usa difusión, que las redes corporativas suelen bloquear):
    // se listan las IP configuradas y la conexión real se comprueba al consultar el estado.
    const network: DetectedDevice[] = (this.settings.networkPrinters ?? []).map((ipPort) => ({
      deviceName: `${NETWORK_PREFIX}${ipPort}`,
      port: 'RED',
      label: `Impresora de red ${ipPort}`,
    }));
    let out: Dstp2xOutParams;
    try {
      out = await this.client.call('web_DSTP2x_EnumDev', { enumType: '1' });
    } catch (error) {
      if (isSdkError(error, USB_PRINTER_NOT_ENUMERATED)) return network;
      throw error;
    }
    return [...splitEnumList(out.enumList).map((name, index) => describeDevice(name, index)), ...network];
  }

  /** Conecta, ejecuta y desconecta siempre, sin ocultar el error original si falla la limpieza. */
  private async withDevice<T>(deviceName: string, work: (devHdl: string) => Promise<T>): Promise<T> {
    const devHdl = await this.connect(deviceName);
    try {
      await this.optional('web_DSTP2x_SetCommTimeout', {
        devHdl,
        commType: deviceName.startsWith(NETWORK_PREFIX) ? '2' : '1',
        sendTimeout: COMM_TIMEOUT_MS,
        recvTimeout: COMM_TIMEOUT_MS,
      });
      return await work(devHdl);
    } finally {
      await this.client.call('web_DSTP2x_DisconnDev', { devHdl }).catch((error: unknown) => {
        this.logger.warn(`[Dstp2x] No se pudo desconectar ${devHdl}: ${error instanceof Error ? error.message : String(error)}`);
      });
    }
  }

  /** Crea el lienzo, aplica emulación y resolución, dibuja y libera el lienzo al terminar. */
  private async withCanvas<T>(devHdl: string, label: LabelSpec, prnMode: '0' | '3', work: (lcHdl: string) => Promise<T>): Promise<T> {
    await this.client.call('web_DSTP2x_SetPrnEmulation', { devHdl, emulation: EMULATION_CODE[this.settings.emulation] });
    await this.client.call('web_DSTP2x_SetImgDpi', { devHdl, dpi: DPI_CODE[this.settings.dpi] });
    const created = await this.client.call('web_DSTP2x_CreateLabelContext', {
      width: mm(label.widthMm),
      height: mm(label.heightMm),
    });
    const lcHdl = text(created, 'lcHdl');
    if (!lcHdl) throw new StationError('INVALID_RESPONSE', 'El servicio de impresión no devolvió el lienzo de la etiqueta.');
    try {
      await this.client.call('web_DSTP2x_SetLcPrnMode', { lcHdl, prnMode });
      if (prnMode === '0') {
        // Impresión síncrona: PrintLc espera a que la etiqueta salga y devuelve la lectura RFID.
        await this.client.call('web_DSTP2x_SetLcPrnSyncType', { lcHdl, syncType: '1' });
        await this.client.call('web_DSTP2x_SetLcPrnTimeout', { lcHdl, timeout: String(this.settings.printTimeoutMs) });
      }
      await this.draw(lcHdl, label);
      return await work(lcHdl);
    } finally {
      await this.client.call('web_DSTP2x_DeleteLabelContext', { lcHdl }).catch((error: unknown) => {
        this.logger.warn(`[Dstp2x] No se pudo liberar el lienzo ${lcHdl}: ${error instanceof Error ? error.message : String(error)}`);
      });
    }
  }

  private async draw(lcHdl: string, label: LabelSpec): Promise<void> {
    await this.client.call('web_DSTP2x_LcDraw_SetTextFontName', { lcHdl, temporary: '0', fontName: FONT_NAME });
    for (const element of label.elements) {
      const box = { lcHdl, x: mm(element.x), y: mm(element.y), w: mm(element.w), h: mm(element.h) };
      if (element.kind === 'datamatrix' || element.kind === 'qr') {
        const codeType = element.kind === 'qr' ? CODE_QR : CODE_DATAMATRIX;
        await this.client.call('web_DSTP2x_Lbl_DrawBarCode', { ...box, data: element.data, codeType });
        continue;
      }
      // Ajustes temporales: el SDK los restablece después del siguiente DrawText.
      await this.client.call('web_DSTP2x_LcDraw_SetTextFontSize', { lcHdl, temporary: '1', fontSize: element.fontSize.toFixed(1) });
      await this.client.call('web_DSTP2x_LcDraw_SetTextBold', { lcHdl, temporary: '1', isBold: element.bold ? '1' : '0' });
      await this.client.call('web_DSTP2x_LcDraw_SetTextAutoLineFeed', { lcHdl, temporary: '1', isAutoLineFeed: element.wrap ? '1' : '0' });
      await this.client.call('web_DSTP2x_Lbl_DrawText', { ...box, data: element.text });
    }
  }

  private async connect(deviceName: string): Promise<string> {
    if (deviceName.startsWith(NETWORK_PREFIX)) {
      const ipPort = deviceName.slice(NETWORK_PREFIX.length);
      return this.requireHandle(await this.client.call('web_DSTP2x_ConnNetworkDev', { ipPort }));
    }
    try {
      const out = await this.client.call('web_DSTP2x_ConnEnumeratedDev', { devName: deviceName });
      return this.requireHandle(out);
    } catch (error) {
      // Si el servicio se reinició, su lista interna está vacía: se enumera de nuevo y se reintenta una vez.
      if (!isSdkError(error, DEVICE_NOT_IN_ENUM_LIST)) throw error;
      const devices = await this.enumerateUnlocked();
      if (!devices.some((device) => device.deviceName === deviceName)) {
        throw new StationError('PRINTER_NOT_FOUND', 'La impresora seleccionada ya no está conectada. Vuelva a buscar impresoras.');
      }
      const out = await this.client.call('web_DSTP2x_ConnEnumeratedDev', { devName: deviceName });
      return this.requireHandle(out);
    }
  }

  private requireHandle(out: Dstp2xOutParams): string {
    const handle = text(out, 'devHdl');
    if (!handle) {
      throw new StationError('INVALID_RESPONSE', 'El servicio de impresión no devolvió el identificador de conexión.');
    }
    return handle;
  }

  private async readInfo(devHdl: string): Promise<PrinterInfo> {
    // El manual de GetPrtName muestra "prtName" en el ejemplo y "prtFWVer" en la tabla: se aceptan ambos.
    const model = text(await this.optional('web_DSTP2x_GetPrtName', { devHdl }), 'prtName', 'prtFWVer');
    const serialNumber = text(await this.optional('web_DSTP2x_GetPrtSN', { devHdl }), 'prtSN');
    const firmware = text(await this.optional('web_DSTP2x_GetPrtFWVer', { devHdl }), 'prtFWVer');
    const status = await this.client.call('web_DSTP2x_GetPrtStatus', { devHdl });
    return {
      model,
      serialNumber,
      firmware,
      ready: String(status.isReady) === '1',
      mainStatusCodes: parseCodeList(status.mainStatusCode),
      warningCodes: parseCodeList(status.warnCode),
      errorCodes: parseCodeList(status.errorCode),
      vendorDescription: text(status, 'prtStatusDesc'),
    };
  }

  /** Datos informativos: si el modelo no admite la función, se omite el dato en lugar de fallar. */
  private async optional(funcName: string, inParams: Record<string, string>): Promise<Dstp2xOutParams> {
    try {
      return await this.client.call(funcName, inParams);
    } catch (error) {
      if (!isSdkError(error)) throw error;
      this.logger.warn(`[Dstp2x] ${funcName} no disponible: ${error.message} ${error.detail ?? ''}`);
      return {};
    }
  }
}
