# WeTracking · Estación de etiquetas RFID

Web en español para imprimir etiquetas y **grabar el EPC del chip RFID** en impresoras **DASCOM DLR-753 Pro** con el SDK **DSTP2x 1.3.0.0** del fabricante.

Es una **web estática** que se publica en el hosting (Dongee) y se abre desde el PC que tiene la impresora. No hay servidor propio, base de datos ni login: el navegador habla directamente con `DSTP2xWebPrtServer.exe` en ese mismo PC (`http://127.0.0.1:9001/`), y el historial se guarda en el navegador de ese PC. Publicación y preparación de cada PC: [docs/despliegue-dongee.md](docs/despliegue-dongee.md).

## Qué hace

- Diagnóstico: modo simulador o impresoras reales, búsqueda de impresoras, estado, serie y firmware.
- Imprimir y grabar EPC: tags UHF antimetal 30 × 15 mm (Impinj Monza R6-P, EPC de 96 bits = 24 hex). La impresora graba el EPC y devuelve la lectura de TID y EPC, que se compara con lo esperado.
- Solo modificar EPC: para tags que siguen en el rollo (el SDK obliga a imprimir algo: se imprime un punto de 1 pt).
- Carga masiva desde Excel: columnas EPC, QR y Referencia (opcional, no se imprime), hasta 1000 filas. Se valida todo antes de imprimir; en cada tag se imprime sólo el QR, centrado. Los EPC pueden repetirse. Detalle: [docs/carga-masiva.md](docs/carga-masiva.md).
- Detener lote, verificación con la pistola UHF (fila a fila o por escaneo) y Excel de resultados con TID y hoja «No grabadas» que se puede volver a cargar.
- Ajuste de posición X/Y (±5 mm) y control del papel: retroceder/avanzar (máx. 30 mm acumulados), calibrar etiqueta, calibrar RFID y reiniciar impresora.

## Desarrollo

Requisitos: Node.js 20 o superior.

```powershell
npm install
```

Pantalla con recarga en caliente (http://127.0.0.1:5173):

```powershell
npm run dev
```

Pruebas (núcleo de la estación en el navegador: simulador, servicio DSTP2x falso, IndexedDB y Excel):

```powershell
npm test
```

Compilar para publicar (resultado en `apps/web/dist`) y probar la versión compilada (http://127.0.0.1:4173):

```powershell
npm run build
```

```powershell
npm run preview
```

Para ensayar el modo «Impresoras reales» sin impresora hay un **servicio DSTP2x falso** en el puerto 9001 (no ejecutarlo a la vez que el real). `--rfid mismatch`, `--rfid void`, `--rfid no-read` o `--rfid no-chip` simulan fallos del chip:

```powershell
npm run servicio-falso
```

## Modos de trabajo

- **Simulador** (por defecto): dos DLR-753 Pro ficticias, la segunda sin papel. Un EPC que empiece por `BAD0` simula un fallo de grabación y uno que empiece por `DEAD` que la impresora lee otro EPC.
- **Impresoras reales**: se activa con «Usar impresoras reales…» y una confirmación; queda recordado en ese navegador. Antes de imprimir se pide otra confirmación.

## Cómo se imprime y graba una etiqueta

1. El trabajo se guarda en el navegador (IndexedDB) **antes** de enviar nada. Una clave por envío evita que un doble clic imprima dos veces; la misma clave con otros datos se rechaza.
2. Cada etiqueta se marca «enviando» y se guarda antes de llamar a la impresora. La impresora comprueba que está lista, dibuja la etiqueta, graba el EPC (banco EPC, hexadecimal) y devuelve la lectura de TID y EPC.
3. Resultado por etiqueta: verificada por la impresora, enviada sin lectura, EPC distinto, no grabada, o **requiere revisión** si no hubo confirmación. Ante cualquier fallo el lote se detiene. Nada se reenvía solo.
4. Si la pestaña se cierra a mitad de lote, al volver lo que se estaba enviando queda «requiere revisión» y lo pendiente se cancela.

## Estructura

```
apps/web/src/
  core/                    La estación, sin React (se ejecuta en el navegador)
    client.ts              Llamadas al servicio DSTP2x (fetch, petición «simple» sin preflight)
    adapter.ts             Adaptador real: conecta, dibuja con la API de lienzo, graba y desconecta, en serie
    simulator.ts           Adaptador simulado
    printers.ts            Modo y registro de impresoras con id opaco
    jobs.ts                Trabajos: idempotencia, cola por impresora, detener lote, verificación con lector
    store.ts               Historial en IndexedDB (200 trabajos) y ajustes
    excel.ts               Lectura del Excel, plantilla y Excel de resultados (exceljs, cargado bajo demanda)
    station.ts             Fachada: ajustes, control del papel y operaciones que usa la pantalla
    label-layout.ts        Diseños versionados de 30 × 15 mm
    translations.ts        Estados y códigos del SDK en español
  api/client.ts            Puerta de la pantalla hacia core (una sola pestaña activa por navegador)
  components/, App.tsx     Pantalla (React); marca WeTracking en styles/theme.css (docs/marca.md)
  public/.htaccess         HTTPS, política de seguridad y caché para Apache (Dongee)
apps/web/test/             Pruebas (Vitest)
apps/api/                  LEGADO: la estación local anterior (NestJS + SQLite). Ya no hace falta; ver abajo.
tools/fake-dstp2x/         Servicio DSTP2x falso (red o en memoria)
tools/prueba-vps/          Página de prueba de conexión navegador → servicio DSTP2x
```

## Decisiones tomadas

- **Web estática en el hosting y navegador → servicio del fabricante** (30/11/2026): los operarios ya tienen impresora y programas del fabricante; no se guarda nada en el servidor, así que no hace falta login. Validado con la página `tools/prueba-vps` publicada en Dongee.
- La página sólo puede hablar con su servidor y con `127.0.0.1`/`localhost` (CSP en `.htaccess`); la dirección del servicio sólo admite el propio PC. `ServerCfg.ini` debe escuchar en `127.0.0.1`: el servicio del fabricante no tiene autenticación.
- Las peticiones van como en el ejemplo oficial: cuerpo JSON con `Content-Type: application/x-www-form-urlencoded`, que es una petición «simple» (sin preflight de CORS).
- Una sola pestaña activa (Web Locks): el historial vive en el navegador y la impresora no admite dos programas.
- La etiqueta se dibuja con la API de lienzo del SDK y no con plantillas `.dlt` (cifradas; sin `SetTmplRFIDData` graban siempre el mismo EPC).
- **Impresoras por cable de red** (01/12/2026): en «Impresoras reales → Conexión…» se escriben sus IP (`IP` o `IP:puerto`, 9100 por defecto). El servicio del fabricante sigue en `127.0.0.1` y es él quien conecta con `web_DSTP2x_ConnNetworkDev` (tiempos TCP, `commType` 2). No se buscan por difusión (`enumType` 2) porque las redes corporativas suelen bloquearla. El PC debe llegar a la IP y al puerto 9100 de la impresora (`ping` y `telnet IP 9100`).
- Todas las llamadas al servicio van en serie y cada operación conecta, trabaja y desconecta, también tras un error.

## Legado: estación local (apps/api)

Antes de la web, la estación era una API NestJS + SQLite en `127.0.0.1:4100`. Su lógica se portó a `apps/web/src/core` con las mismas reglas y mensajes. Se conserva sólo como referencia (`npm run legado:test`, `npm run legado:build`, `npm run legado:start`); se puede borrar cuando la web esté validada con la impresora real. El historial que tuviera en `apps/api/data/estacion.db` no se migra.

## Pendiente

- Probar la web publicada con la impresora real: imprimir dos EPC, una carga masiva corta y el control del papel.
- Esquema corporativo de EPC (de dónde salen y quién los reserva) y política de reimpresión.
- Bloqueo del banco EPC con contraseña (el SDK lo permite; no se hace todavía).
- Traducción completa de los 256 códigos de retorno del SDK.
