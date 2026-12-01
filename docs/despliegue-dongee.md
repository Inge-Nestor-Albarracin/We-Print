# Publicar la estación en el servidor (Dongee) y usarla en cada PC

La estación es una **web estática**: se compila una vez y se suben los archivos al hosting. No hay servidor de aplicación, base de datos ni login. El navegador de cada operario habla **directamente** con `DSTP2xWebPrtServer.exe` en su propio PC (`http://127.0.0.1:9001/`), que a su vez maneja la impresora por USB.

```
Servidor Dongee (HTTPS)                PC del operario
┌──────────────────────┐   descarga    ┌───────────────────────────────────────────┐
│ index.html + assets  │ ────────────▶ │ Chrome / Edge                             │
│ (archivos estáticos) │  sólo la web  │  ├─ historial (IndexedDB, en este PC)     │
└──────────────────────┘               │  └─ http://127.0.0.1:9001 ─▶ DSTP2xWebPrtServer ─USB─▶ DLR-753 Pro
                                       └───────────────────────────────────────────┘
```

Qué **no** sale del PC: los EPC, los QR, los Excel cargados, los resultados y el historial de trabajos. El servidor sólo entrega la página; no recibe nada.

## 1. Compilar

En el equipo de desarrollo, desde la carpeta del proyecto:

```powershell
npm install
```

```powershell
npm test
```

```powershell
npm run build
```

El resultado queda en `apps\web\dist`: `index.html`, `.htaccess`, `favicon.png`, `apple-touch-icon.png` y la carpeta `assets`. (`.htaccess` empieza por punto: en el Explorador de Windows active «Elementos ocultos» para verlo.)

Para probar la versión compilada antes de subirla (http://127.0.0.1:4173, con la misma política de seguridad que el servidor):

```powershell
npm run preview
```

## 2. Subir a Dongee

### Automático (GitHub Actions)

Cada fusión en `master` ejecuta [`.github/workflows/deploy-dongee.yml`](../.github/workflows/deploy-dongee.yml): instala, revisa tipos, pasa las pruebas, compila y sube `apps/web/dist` por **FTPS**. Si una prueba falla, no se publica nada. También se puede lanzar a mano en GitHub → «Actions» → «Publicar en Dongee» → «Run workflow».

Preparación (una sola vez, la hace el administrador del repositorio):

1. cPanel → **Cuentas FTP** → crear una cuenta cuyo directorio sea **sólo** la carpeta de la estación (p. ej. `public_html/estacion`).
2. GitHub → repositorio → **Settings → Secrets and variables → Actions** → crear:
   | Secreto | Valor |
   |---|---|
   | `DONGEE_FTP_SERVER` | Servidor FTP que muestra cPanel (p. ej. `ftp.su-dominio.com`) |
   | `DONGEE_FTP_USERNAME` | Usuario completo de esa cuenta FTP |
   | `DONGEE_FTP_PASSWORD` | Su contraseña |
   | `DONGEE_FTP_DIR` | `./` si la cuenta ya apunta a la carpeta de la estación |
3. Lanzar el flujo a mano una vez y abrir la web para comprobarlo.

La acción guarda en el servidor un archivo `.ftp-deploy-sync-state.json` para subir sólo lo que cambió; no lo borre. Si Dongee no admite FTPS, el flujo falla en el paso de subida: consulte a Dongee antes de cambiar a FTP sin cifrar.

### Manual (cPanel)

1. cPanel → **Administrador de archivos** → `public_html`.
2. Cree la carpeta donde vivirá la estación, por ejemplo `estacion` (o use un subdominio, p. ej. `etiquetas.su-dominio.com`). La web funciona en cualquier carpeta.
3. Suba **todo el contenido** de `apps\web\dist` (no la carpeta `dist` en sí). Lo más cómodo: comprimir el contenido en un `.zip`, subirlo y usar «Extraer» en cPanel. Compruebe que `.htaccess` quedó dentro («Configuración» → «Mostrar archivos ocultos»).
4. Compruebe que el dominio tiene **HTTPS** (cPanel → «SSL/TLS Status» / AutoSSL). El `.htaccess` redirige a HTTPS: sin certificado la página no abrirá.
5. Para actualizar: compile de nuevo y reemplace los archivos. Puede borrar los `assets` antiguos; `index.html` no se guarda en caché, así que los operarios reciben la versión nueva al recargar.

El `.htaccess` incluido:
- fuerza HTTPS (necesario para el permiso de red local de Chrome/Edge),
- limita con qué puede hablar la página (`Content-Security-Policy`): su propio servidor y el servicio DSTP2x de **este mismo PC** (127.0.0.1 / localhost), nada más,
- desactiva el listado de carpetas y ajusta la caché.

## 3. Preparar cada PC con impresora (una sola vez)

1. Instalar el driver de la impresora (paquete `RFIDPrinter_PtrDriver_HS3`) y conectar la DLR-753 Pro por USB, **o** por cable de red: en ese caso la impresora necesita IP fija (aparece en la página de autoprueba) y el PC debe alcanzarla por TCP 9100 (`Test-NetConnection <IP> -Port 9100`).
2. Copiar la carpeta del SDK `web_server\x64` (contiene `DSTP2xWebPrtServer.exe`) a una ruta fija, p. ej. `C:\Impresoras\DSTP2x\`.
3. Editar `ServerCfg.ini` en esa carpeta para que el servicio escuche **sólo en el propio PC**:
   ```ini
   Http_ListenPort=http://127.0.0.1:9001
   Ws_ListenPort=ws://127.0.0.1:9002
   ```
   Sin este cambio el servicio acepta órdenes de cualquier equipo de la red local y sin contraseña.
4. Hacer que arranque con Windows: `Win + R` → `shell:startup` → crear ahí un acceso directo a `DSTP2xWebPrtServer.exe`.
5. Usar **Chrome o Edge** actualizados (no modo invitado ni incógnito: el historial se guarda en el navegador).

## 4. Primer uso en cada PC

1. Abra `https://su-dominio/estacion/` (guárdela en favoritos).
2. Pulse «Usar impresoras reales…». Si la impresora va por cable de red, pulse «Conexión…» y escriba su IP en «Impresoras de red». Después, «Buscar impresoras».
3. Si el navegador pregunta si la página puede acceder a **dispositivos de la red local** / **apps en este dispositivo**, pulse **Permitir**. Sólo se pregunta una vez por sitio.
4. Si no pregunta y falla: icono a la izquierda de la dirección → «Configuración del sitio» → permita «Acceso a la red local».
5. El modo (simulador/real), el ajuste de posición y el historial quedan guardados **en ese navegador de ese PC**.

## 5. Cosas a tener en cuenta

| Tema | Detalle |
|---|---|
| Una pestaña | La estación sólo funciona en una pestaña a la vez por navegador. Una segunda pestaña muestra «La estación ya está abierta en otra pestaña». |
| No cerrar a mitad de lote | El lote lo ejecuta la pestaña. Si se cierra o se recarga durante un lote, el navegador pide confirmación; si aun así se cierra, al volver la etiqueta que se estaba enviando queda «Requiere revisión» y las pendientes «No enviada». Nada se reenvía solo. |
| Pestaña en segundo plano | Puede seguir trabajando en otras pestañas, pero no minimice el navegador durante horas con un lote en marcha: Windows puede ralentizar la pestaña. Mantenga la estación visible en lotes largos. |
| Historial | Se guardan los 200 trabajos más recientes en el navegador del PC. Borrar los datos de navegación del sitio lo elimina. Descargue el Excel de resultados de cada lote que deba conservar. |
| Varios PCs | Cada PC tiene su propio historial y su propio ajuste de posición (cada impresora puede necesitar uno distinto). |
| Otra dirección del servicio | Si `ServerCfg.ini` usa otro puerto, cámbielo en la barra de modo («Conexión…»). Sólo se admite el propio PC. |
| Navegadores | Probado en Chrome/Edge. Firefox y Safari no se han probado. |

## 6. Si «Buscar impresoras» falla

| Mensaje / síntoma | Causa probable |
|---|---|
| «No se pudo contactar con el servicio de impresión…» | `DSTP2xWebPrtServer.exe` no está abierto, el permiso de red local está denegado, o un antivirus/extensión bloquea la conexión. Pruebe abrir `tools/prueba-vps` (ver [prueba-vps.md](prueba-vps.md)). |
| Lista vacía | El servicio responde pero no ve la impresora: encendido, cable USB, driver. Las de red sólo aparecen si su IP está en «Conexión…». |
| Impresora de red: «Falló el envío de datos por red» | El PC no llega a la IP y puerto: cable, IP, firewall de la empresa (`Test-NetConnection <IP> -Port 9100`). |
| «No respondió en … s» | Otro programa usa la impresora (editor de etiquetas, demo del SDK). Ciérrelo. |
