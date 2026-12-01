#!/usr/bin/env node
'use strict';
/**
 * Servicio DSTP2x falso para desarrollo y pruebas sin hardware.
 * Imita el contrato HTTP de DSTP2xWebPrtServer.exe (POST JSON, rtnCode "0" = éxito)
 * para las funciones de diagnóstico. No sustituye la prueba con la impresora real.
 *
 * Uso:  node tools/fake-dstp2x/fake-dstp2x.cjs [--port 9001] [--delay 150] [--print-delay 800]
 *            [--rfid ok|mismatch|void|no-read|no-chip|stuck]
 */
const net = require('node:net');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const ERR_JSON = String(0x2808006);
const ERR_NOT_IN_ENUM_LIST = String(0x5010001);
const ERR_NOT_ENUMERATED = String(0x5000001);
const ERR_UNSUPPORTED = String(0x280000d);
const ERR_INVALID_PARAM = String(0x1800001);
const ERR_HANDLE_NULL = String(0x2800001);
const ERR_PRINTER = String(0x2850000);
const ERR_TID_READ = String(0x2850001);
const ERR_NO_EPC = String(0x2850000);
/** 25198597: fallo al enviar por TCP (FAQ del SDK, n.º 16). */
const ERR_TCP_SEND = '25198597';

/** PNG en escala de grises (blanco con borde negro) para la vista previa del servicio falso. */
function fakePreviewPng(width = 354, height = 177) {
  const raw = Buffer.alloc((width + 1) * height, 0xff);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width + 1)] = 0; // filtro "None" de cada fila
    for (let x = 0; x < width; x += 1) {
      const border = x < 3 || y < 3 || x >= width - 3 || y >= height - 3;
      const stripe = x > 12 && x < 140 && y > 18 && y < 160 && (Math.floor(x / 8) + Math.floor(y / 8)) % 2 === 0;
      if (border || stripe) raw[y * (width + 1) + 1 + x] = 0;
    }
  }
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bits
  header[9] = 0; // escala de grises
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

function defaultDevices() {
  return [
    {
      devName: 'usb://MC101@DASCOM DLR-753Pro$V0000P0000MC$FAKE-0001.',
      name: 'DLR-753Pro',
      sn: 'FAKE-753-0001',
      fw: 'FAKE 2.0.1',
      status: { isReady: '1', mainStatusCode: '1', warnCode: '', errorCode: '', prtStatusDesc: 'Device is idle' },
    },
    {
      devName: 'usb://MC102@DASCOM DLR-753Pro$V0000P0000MC$FAKE-0002.',
      name: 'DLR-753Pro',
      sn: 'FAKE-753-0002',
      fw: 'FAKE 2.0.1',
      status: { isReady: '0', mainStatusCode: '1', warnCode: '1000', errorCode: '2003', prtStatusDesc: 'Device is idle|The paper is nearly running out|Out of paper' },
    },
  ];
}

/**
 * @param {{ devices?: any[], delayMs?: number, printDelayMs?: number, failFunctions?: Record<string,string>,
 *           rfid?: 'ok'|'mismatch'|'void'|'no-read' }} [options]
 */
function createFakeDstp2x(options = {}) {
  const state = {
    devices: options.devices ?? defaultDevices(),
    delayMs: options.delayMs ?? 0,
    /** Retardo adicional de PrintLc en modo impresión, para simular la salida física. */
    printDelayMs: options.printDelayMs ?? 0,
    failFunctions: { ...(options.failFunctions ?? {}) },
    /** Comportamiento del chip al grabar: ok, mismatch (lee otro EPC), void (falla) o no-read. */
    rfid: options.rfid ?? 'ok',
    /**
     * Eco de las cabeceras de la petición (defecto del servicio real con clientes Node). Chrome y
     * Edge rechazan una respuesta con dos Content-Length distintas; con el servicio real el
     * navegador sí funciona (prueba del 30/11/2026), así que para probar la web se desactiva.
     */
    echoHeaders: options.echoHeaders ?? true,
    enumerated: new Set(),
    handles: new Map(),
    canvases: new Map(),
    nextHandle: 1000,
    calls: [],
    /** Etiquetas "impresas": { devName, epc, texts, barcodes }. */
    printed: [],
    /** Movimientos del rollo: { devName, direction, distance }. */
    paperMoves: [],
    /** Calibraciones: { devName, target: 'label' | 'rfid' }. */
    calibrations: [],
    /** Reinicios (RestartPrt) por dispositivo. */
    restarts: [],
    inFlight: 0,
    maxConcurrent: 0,
  };

  function handle(request) {
    const { funcName, inParams = {} } = request;
    if (state.failFunctions[funcName]) {
      return { rtnCode: state.failFunctions[funcName], rsltMsg: `Forced failure for ${funcName}` };
    }
    const byHandle = () => state.devices.find((device) => device.devName === state.handles.get(inParams.devHdl));
    switch (funcName) {
      case 'web_DSTP2x_SetLibLang':
      case 'web_DSTP2x_SetCommTimeout':
        return { rtnCode: '0', rsltMsg: 'OK' };
      case 'web_DSTP2x_EnumDev': {
        // enumType 1 sólo devuelve las USB; las de red se conectan con ConnNetworkDev.
        const usb = state.devices.filter((device) => !device.devName.startsWith('tcp://'));
        if (usb.length === 0) return { rtnCode: ERR_NOT_ENUMERATED, rsltMsg: 'USB printer not enumerated' };
        state.enumerated = new Set(usb.map((device) => device.devName));
        return {
          rtnCode: '0',
          rsltMsg: 'OK',
          outParams: { enumList: usb.map((device) => device.devName).join(','), devNum: String(usb.length) },
        };
      }
      case 'web_DSTP2x_ConnEnumeratedDev': {
        if (!state.enumerated.has(inParams.devName)) {
          return { rtnCode: ERR_NOT_IN_ENUM_LIST, rsltMsg: 'Internal enumeration list does not contain this printer (re-enumerate)' };
        }
        const devHdl = String(state.nextHandle++);
        state.handles.set(devHdl, inParams.devName);
        return { rtnCode: '0', rsltMsg: 'OK', outParams: { devHdl } };
      }
      case 'web_DSTP2x_ConnNetworkDev': {
        // Las impresoras de red del servicio falso se declaran con devName "tcp://IP:puerto".
        const devName = `tcp://${inParams.ipPort}`;
        if (!state.devices.some((device) => device.devName === devName)) {
          return { rtnCode: ERR_TCP_SEND, rsltMsg: 'TCP data sending failed' };
        }
        const devHdl = String(state.nextHandle++);
        state.handles.set(devHdl, devName);
        return { rtnCode: '0', rsltMsg: 'OK', outParams: { devHdl } };
      }
      case 'web_DSTP2x_DisconnDev':
        state.handles.delete(inParams.devHdl);
        return { rtnCode: '0', rsltMsg: 'OK' };
      case 'web_DSTP2x_GetPrtName':
      case 'web_DSTP2x_GetPrtSN':
      case 'web_DSTP2x_GetPrtFWVer':
      case 'web_DSTP2x_GetPrtStatus': {
        const device = byHandle();
        if (!device) return { rtnCode: String(0x2800001), rsltMsg: 'Handle is null' };
        if (funcName === 'web_DSTP2x_GetPrtName') return { rtnCode: '0', rsltMsg: 'OK', outParams: { prtName: device.name } };
        if (funcName === 'web_DSTP2x_GetPrtSN') return { rtnCode: '0', rsltMsg: 'OK', outParams: { prtSN: device.sn } };
        if (funcName === 'web_DSTP2x_GetPrtFWVer') return { rtnCode: '0', rsltMsg: 'OK', outParams: { prtFWVer: device.fw } };
        return { rtnCode: '0', rsltMsg: 'OK', outParams: { ...device.status } };
      }
      case 'web_DSTP2x_SetPrnEmulation':
      case 'web_DSTP2x_SetImgDpi':
        return byHandle() ? { rtnCode: '0', rsltMsg: 'OK' } : { rtnCode: ERR_HANDLE_NULL, rsltMsg: 'Handle is null' };
      case 'web_DSTP2x_MovePaper': {
        const device = byHandle();
        if (!device) return { rtnCode: ERR_HANDLE_NULL, rsltMsg: 'Handle is null' };
        if (!['0', '1'].includes(inParams.direction) || !(Number(inParams.distance) > 0)) {
          return { rtnCode: ERR_INVALID_PARAM, rsltMsg: 'Invalid input parameter' };
        }
        state.paperMoves.push({ devName: device.devName, direction: inParams.direction === '1' ? 'backward' : 'forward', distance: Number(inParams.distance) });
        return { rtnCode: '0', rsltMsg: 'OK' };
      }
      case 'web_DSTP2x_RestartPrt': {
        const device = byHandle();
        if (!device) return { rtnCode: ERR_HANDLE_NULL, rsltMsg: 'Handle is null' };
        // El reinicio deja la impresora en reposo y sin trabajos pendientes.
        device.status = { ...device.status, mainStatusCode: '1,4', prtStatusDesc: 'MainStatus:Device idle;Cache is empty;' };
        state.restarts.push(device.devName);
        return { rtnCode: '0', rsltMsg: 'OK' };
      }
      case 'web_DSTP2x_LocateLabel':
      case 'web_DSTP2x_RFID_LocateLabel': {
        const device = byHandle();
        if (!device) return { rtnCode: ERR_HANDLE_NULL, rsltMsg: 'Handle is null' };
        state.calibrations.push({ devName: device.devName, target: funcName === 'web_DSTP2x_RFID_LocateLabel' ? 'rfid' : 'label' });
        return { rtnCode: '0', rsltMsg: 'OK' };
      }
      case 'web_DSTP2x_CreateLabelContext': {
        const lcHdl = String(state.nextHandle++);
        state.canvases.set(lcHdl, { width: inParams.width, height: inParams.height, prnMode: '0', rfid: null, texts: [], barcodes: [] });
        return { rtnCode: '0', rsltMsg: 'OK', outParams: { lcHdl } };
      }
      case 'web_DSTP2x_DeleteLabelContext':
        state.canvases.delete(inParams.lcHdl);
        return { rtnCode: '0', rsltMsg: 'OK' };
      case 'web_DSTP2x_SetLcPrnMode':
      case 'web_DSTP2x_SetLcPrnSyncType':
      case 'web_DSTP2x_SetLcPrnTimeout':
      case 'web_DSTP2x_LcDraw_SetTextFontName':
      case 'web_DSTP2x_LcDraw_SetTextFontSize':
      case 'web_DSTP2x_LcDraw_SetTextBold':
      case 'web_DSTP2x_LcDraw_SetTextAutoLineFeed':
      case 'web_DSTP2x_Lbl_DrawText':
      case 'web_DSTP2x_Lbl_DrawBarCode':
      case 'web_DSTP2x_LcRfid_SetData': {
        const canvas = state.canvases.get(inParams.lcHdl);
        if (!canvas) return { rtnCode: ERR_HANDLE_NULL, rsltMsg: 'Handle is null' };
        if (funcName === 'web_DSTP2x_SetLcPrnMode') canvas.prnMode = inParams.prnMode;
        if (funcName === 'web_DSTP2x_Lbl_DrawText') canvas.texts.push(inParams.data);
        if (funcName === 'web_DSTP2x_Lbl_DrawBarCode') canvas.barcodes.push({ codeType: inParams.codeType, data: inParams.data });
        if (funcName === 'web_DSTP2x_LcRfid_SetData') {
          // FAQ del SDK: en formato hex la longitud debe ser múltiplo de 4.
          if (inParams.rfidDataFmt === '2' && (!/^[0-9A-Fa-f]+$/.test(inParams.data) || inParams.data.length % 4 !== 0)) {
            return { rtnCode: ERR_INVALID_PARAM, rsltMsg: 'Invalid input parameter' };
          }
          canvas.rfid = { region: inParams.rfidRgnType, format: inParams.rfidDataFmt, data: inParams.data };
        }
        return { rtnCode: '0', rsltMsg: 'OK' };
      }
      case 'web_DSTP2x_PrintLc': {
        const device = byHandle();
        const canvas = state.canvases.get(inParams.lcHdl);
        if (!device || !canvas) return { rtnCode: ERR_HANDLE_NULL, rsltMsg: 'Handle is null' };
        if (canvas.prnMode === '3') return { rtnCode: '0', rsltMsg: 'OK', outParams: { outFile: fakePreviewPng() } };
        if (!canvas.rfid) return { rtnCode: ERR_NO_EPC, rsltMsg: 'Printer error (rfid not epc)' };
        // VOID: la impresora no pudo grabar tras sus reintentos e informa un error.
        if (state.rfid === 'void') return { rtnCode: ERR_PRINTER, rsltMsg: 'The device is offline!' };
        // Sin chip legible: el tag se imprime pero la lectura del TID devuelve «Error!».
        if (state.rfid === 'no-chip') return { rtnCode: ERR_TID_READ, rsltMsg: 'Read RFID TID datas failed!' };
        if (state.rfid === 'stuck') {
          // Como la DLR-753Pro-300Z el 23/11/2026: tag VOID, reimpresión que no termina y el SDK agota su espera.
          device.status = { ...device.status, mainStatusCode: '1,4,6,8', prtStatusDesc: 'MainStatus:Device idle;Cache is empty;Label reading and writing completed;The make-up printing process is in progress;' };
          return { rtnCode: String(0x280000c), rsltMsg: "It's over time!" };
        }
        const epc = canvas.rfid.data.toUpperCase();
        state.printed.push({ devName: device.devName, epc, texts: [...canvas.texts], barcodes: [...canvas.barcodes] });
        const readType = Number(inParams.rfidReadType || 0);
        if (state.rfid === 'no-read' || readType === 0) return { rtnCode: '0', rsltMsg: 'OK', outParams: { outFile: '' } };
        const tid = `E280B12A${crypto.createHash('sha256').update(epc + state.printed.length).digest('hex').slice(0, 16).toUpperCase()}`;
        const readEpc = state.rfid === 'mismatch' ? `${epc.slice(0, -4)}0BAD` : epc;
        const parts = [];
        if (readType & 1) parts.push(`TID:${tid}`);
        if (readType & 2) parts.push(`EPC:${readEpc}`);
        return { rtnCode: '0', rsltMsg: 'OK', outParams: { outFile: '', outRFID: parts.join('|') } };
      }
      default:
        return { rtnCode: ERR_UNSUPPORTED, rsltMsg: `Fake service does not implement ${funcName}` };
    }
  }

  /** Atiende un cuerpo de petición y devuelve el cuerpo JSON de la respuesta (sin HTTP). */
  async function invoke(raw) {
    let request;
    try {
      request = JSON.parse(raw);
    } catch {
      request = null;
    }
    // Se registra al recibirla, aunque el cliente abandone la espera antes de la respuesta.
    if (request) state.calls.push({ funcName: request.funcName, inParams: request.inParams ?? {} });
    if (state.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, state.delayMs));
    if (request?.funcName === 'web_DSTP2x_PrintLc' && state.printDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, state.printDelayMs));
    }
    const result = request ? handle(request) : { rtnCode: ERR_JSON, rsltMsg: 'JSON parsing error' };
    // Mismo formato que el servicio real (cJSON con tabuladores).
    return JSON.stringify({ version: '1.0', seqNo: request?.seqNo ?? '', funcName: request?.funcName ?? '', ...result }, null, '\t');
  }

  /** Igual que invoke, contando peticiones simultáneas (comprueba que el cliente las envía en serie). */
  async function call(raw) {
    state.inFlight += 1;
    state.maxConcurrent = Math.max(state.maxConcurrent, state.inFlight);
    try {
      return await invoke(raw);
    } finally {
      state.inFlight -= 1;
    }
  }

  async function respond(socket, requestHead, raw) {
    state.inFlight += 1;
    state.maxConcurrent = Math.max(state.maxConcurrent, state.inFlight);
    try {
      const body = Buffer.from(await invoke(raw), 'utf8');
      // Defectos del servicio real v1.2.0.0, reproducidos a propósito:
      // 1) copia las cabeceras de la petición en la respuesta (aquí en minúsculas, el peor caso:
      //    queda una segunda content-length con la longitud de la petición);
      // 2) anuncia "Connection:close" pero no cierra el socket.
      const echoed = !state.echoHeaders ? [] : requestHead
        .split('\r\n')
        .slice(1)
        .filter(Boolean)
        .map((line) => {
          const index = line.indexOf(':');
          return `${line.slice(0, index).trim().toLowerCase()}:${line.slice(index + 1).trim()}`;
        });
      const head = [
        'HTTP/1.1 200 OK',
        'Access-Control-Allow-Origin:*',
        'Access-Control-Allow-Private-Network:true',
        'Connection:close',
        `Content-Length:${body.length}`,
        'Content-Type:application/json;charset=utf-8',
        ...echoed,
      ].join('\r\n');
      if (!socket.destroyed) socket.write(Buffer.concat([Buffer.from(`${head}\r\n\r\n`, 'latin1'), body]));
    } finally {
      state.inFlight -= 1;
    }
  }

  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    let buffer = Buffer.alloc(0);
    let handled = false;
    socket.on('data', (chunk) => {
      if (handled) return;
      buffer = Buffer.concat([buffer, chunk]);
      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) return;
      const requestHead = buffer.subarray(0, headerEnd).toString('latin1');
      const length = Number(/\r\ncontent-length:\s*(\d+)/i.exec(requestHead)?.[1] ?? 0);
      const bodyBytes = buffer.subarray(headerEnd + 4);
      if (bodyBytes.length < length) return;
      handled = true;
      void respond(socket, requestHead, bodyBytes.subarray(0, length).toString('utf8'));
    });
    socket.on('end', () => socket.end());
  });

  return {
    state,
    /** Llamada en memoria, sin red: la usan las pruebas de la web estática. */
    call,
    /** @returns {Promise<{ url: string, port: number }>} */
    start(port = 0, host = '127.0.0.1') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          const address = server.address();
          resolve({ url: `http://${host}:${address.port}/`, port: address.port });
        });
      });
    },
    stop() {
      for (const socket of sockets) socket.destroy();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

module.exports = { createFakeDstp2x, defaultDevices };

if (require.main === module) {
  const args = process.argv.slice(2);
  const option = (name, fallback) => {
    const index = args.indexOf(name);
    return index >= 0 && args[index + 1] ? Number(args[index + 1]) : fallback;
  };
  const rfidIndex = args.indexOf('--rfid');
  const rfid = rfidIndex >= 0 ? args[rfidIndex + 1] : 'ok';
  const fake = createFakeDstp2x({
    delayMs: option('--delay', 150),
    printDelayMs: option('--print-delay', 800),
    rfid,
    // --navegador: sin eco de cabeceras, para probar la web en Chrome/Edge.
    echoHeaders: !args.includes('--navegador'),
  });
  fake
    .start(option('--port', 9001))
    .then(({ url }) => {
      console.log(`Servicio DSTP2x FALSO escuchando en ${url} (2 impresoras DLR-753Pro simuladas). Ctrl+C para detener.`);
    })
    .catch((error) => {
      console.error(`No se pudo iniciar el servicio falso: ${error.message}`);
      process.exit(1);
    });
}
