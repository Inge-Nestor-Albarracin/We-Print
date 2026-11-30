# Prueba del incremento 1 en la estación Windows

Objetivo: comprobar con la **DASCOM DLR-753 Pro** real que la estación detecta la impresora, respeta la elección del operario y muestra los errores en español. No se imprime ninguna etiqueta.

## 1. Preparar el servicio del fabricante

1. Descomprimir `DSTP2x-Windows-SDK-V1.3.0.0.rar` fuera del repositorio, por ejemplo en `C:\DASCOM\DSTP2x-SDK-1.3.0.0`.
2. Con el servicio **cerrado** (la ventana «WebPrtServer» sólo muestra el registro, no se puede escribir en ella), abrir con el Bloc de notas `ServerCfg.ini`, que está en la misma carpeta que `DSTP2xWebPrtServer.exe`, y limitar la escucha al propio equipo:
   ```ini
   Http_ListenPort=http://127.0.0.1:9001
   WebSocket_ListenPort=ws://127.0.0.1:9002
   ```
   Con la configuración de fábrica (`http://:9001`) el servicio acepta peticiones de cualquier equipo de la red, sin autenticación.
3. Cerrar `DSTP2xDemo.exe`, el editor de etiquetas y cualquier otro programa que use la impresora. No imprimir desde la cola de Windows durante la prueba: el SDK necesita uso exclusivo del USB.
4. Ejecutar `web_server\x64\DSTP2xWebPrtServer.exe`. Si Windows SmartScreen o el antivirus lo bloquean, solicitar la excepción a TI (el ejecutable no está firmado).
5. Comprobar en qué interfaces escucha:
   ```powershell
   netstat -ano | findstr ":9001"
   ```
   Debe aparecer `127.0.0.1:9001` y **no** `0.0.0.0:9001`. Si aparece `0.0.0.0`, el cambio del paso 2 no tuvo efecto: bloquear el puerto en el firewall de Windows y anotarlo en la hoja de resultados.

## 2. Abrir la estación

Abrir en Chrome o Edge la dirección publicada en Dongee (ver [despliegue-dongee.md](despliegue-dongee.md)). En desarrollo, `npm run dev` y http://127.0.0.1:5173. La barra superior debe indicar **Simulador**.

## 3. Pruebas

| # | Acción | Resultado esperado |
|---|---|---|
| 1 | Pulsar «Usar impresoras reales…» y confirmar | La barra pasa a **Impresoras reales** y muestra la URL del servicio. |
| 2 | Pulsar «Buscar impresoras» con una DLR-753 Pro conectada por USB | Aparece «Impresora 1 · …». Anotar el texto exacto. |
| 3 | Seleccionarla y pulsar «Consultar estado» | Modelo, número de serie y firmware. Comparar el número de serie con la etiqueta física del equipo. |
| 4 | Abrir la tapa o retirar el papel y volver a consultar | El resumen pasa a «No está lista: …» con el motivo en español. |
| 5 | Cerrar `DSTP2xWebPrtServer.exe` y pulsar «Buscar impresoras» | «No se pudo contactar con el servicio de impresión…», con la indicación de revisar el servicio y el permiso de red local. |
| 6 | Con dos impresoras conectadas: buscar, seleccionar cada una y consultar | Cada consulta muestra el número de serie de la impresora elegida. |
| 7 | Desconectar el USB de la impresora seleccionada y consultar | Mensaje de error en español; la pantalla no se bloquea. |

**Dos impresoras del mismo modelo por USB:** según el FAQ del SDK sólo se distinguen si se activa el «USBID» con el *Smart Assistant* del fabricante (no incluido en los paquetes recibidos). Si en la prueba 6 aparece una sola impresora, o las dos dan el mismo número de serie, anotarlo y pedir la herramienta al proveedor, o conectarlas por red.

## 4. Hoja de resultados

| Dato | Valor observado |
|---|---|
| Fecha y PC de la prueba | |
| Texto mostrado en la lista (prueba 2) | |
| Modelo según «Consultar estado» | |
| Número de serie (pantalla / etiqueta física) | |
| Firmware | |
| DPI del equipo (etiqueta física o autotest) | |
| Emulación configurada (TSPL / ZPL) | |
| ¿El servicio escucha sólo en 127.0.0.1? | |
| Resultado de las pruebas 4 a 7 | |
| Incidencias | |

## 5. Si algo falla

- Consola del navegador (F12 → Consola) en la pestaña de la estación.
- Registro del SDK: carpeta `%TEMP%\DSSDKTemp` (nivel configurable en `sdkcfg.xml`).
- Volver al simulador desde la barra superior para seguir trabajando sin hardware.

---

# Prueba RFID: imprimir y grabar dos EPC

Objetivo: imprimir dos tags UHF antimetal de 30 × 15 mm con EPC distintos y leer cada chip por separado con la pistola UHF.

## Antes de empezar

1. Cargar el rollo de tags 30 × 15 mm y la cinta (la impresora trabaja en transferencia térmica).
2. Calibrar la impresora con ese rollo desde su panel: primero la etiqueta y después la **posición RFID**. El FAQ del SDK lo exige al cambiar de tipo de tag; sin calibrar, la grabación falla y la impresora marca la etiqueta como «VOID».
3. Tener `DSTP2xWebPrtServer.exe` en marcha y la estación abierta en el navegador (versión publicada o `npm run dev`).

## Pasos

| # | Acción | Resultado esperado |
|---|---|---|
| 1 | «Usar impresoras reales…», «Buscar impresoras», seleccionar la DLR-753Pro-300Z | Aparece y queda seleccionada. |
| 2 | Escribir una referencia y pulsar «EPC de prueba»; añadir una segunda etiqueta igual | Dos líneas con EPC distintos que empiezan por `7E57`. |
| 3 | «Vista previa» | Imagen de la etiqueta 1; no sale nada de la impresora. |
| 4 | «Imprimir y grabar 2 etiquetas» y confirmar | Salen dos tags. Cada línea queda «Impresa y EPC verificado por la impresora» con su TID. |
| 5 | Leer el tag 1 con la pistola, con el cursor en «Lectura con pistola UHF» de la línea 1 | «Lector: coincide». |
| 6 | Repetir con el tag 2 en la línea 2 | «Lector: coincide». |
| 7 | Leer el tag 1 en la línea 2 a propósito | «Lector: NO coincide», con el EPC leído. |

Si una línea queda **«Requiere revisión»**, no reimprima: lea ese tag con la pistola y registre la lectura. Si sale una etiqueta con «VOID», retírela; ese EPC no se grabó y se puede volver a usar.

## Hoja de resultados RFID

| Dato | Valor observado |
|---|---|
| Número de trabajo | |
| EPC línea 1 / lectura pistola | |
| EPC línea 2 / lectura pistola | |
| TID devuelto por la impresora (línea 1 / línea 2) | |
| ¿La impresión se ve bien a tamaño real? (texto, tildes, DataMatrix legible) | |
| ¿Salió alguna etiqueta «VOID»? | |
| Incidencias | |

---

# Prueba «Solo modificar EPC»

Objetivo: cambiar el EPC de tags del rollo sin imprimir el diseño.

| # | Acción | Resultado esperado |
|---|---|---|
| 1 | Con la impresora real seleccionada, abrir la pestaña «Solo modificar EPC» | Aparece el aviso de que sólo se imprime un punto mínimo. La referencia es opcional. |
| 2 | Pulsar «EPC de prueba» y «Grabar EPC en 1 tag», confirmar | Sale un tag sin diseño (sólo un punto en la esquina inferior derecha). La línea queda «EPC grabado y verificado por la impresora». |
| 3 | Leer ese tag con la pistola en «Lectura con pistola UHF» | «Lector: coincide». |

Anotar si el punto se ve en el tag y si el avance del rollo es correcto (un tag por línea).

---

# Prueba de carga masiva (Excel)

1. En la pestaña «Carga masiva (Excel)», descargar la plantilla y rellenar 3 filas con EPC de prueba (`7E57` + 20 dígitos hex) y un QR cada una.
2. Cargar el archivo: las 3 filas deben salir «Correcta». Probar también un archivo con un EPC repetido para ver el aviso.
3. «Vista previa de la fila 1» y comprobar que el QR se ve nítido.
4. «Imprimir y grabar 3 tags» y confirmar.
5. Leer cada tag con la pistola en «Verificar con pistola UHF» y escanear el QR con un móvil.
6. «Descargar resultado (Excel)» y comprobar que trae el TID de cada tag.

| Dato | Valor observado |
|---|---|
| ¿Los 3 QR se leen con el móvil? | |
| ¿Las 3 lecturas con pistola coinciden? | |
| ¿El Excel de resultados trae los TID? | |
| Incidencias | |

---

# Prueba del control del papel

Con la impresora real seleccionada, en el panel «Control del papel»:

| # | Acción | Resultado esperado |
|---|---|---|
| 1 | Distancia 5 mm y «Retroceder (hacia dentro)» | El rollo retrocede 5 mm y aparece «Papel retrocedido 5 mm». |
| 2 | «Avanzar (hacia fuera)» con 5 mm | El rollo vuelve a su sitio. |
| 3 | «Calibrar etiqueta» y confirmar | La impresora avanza y localiza el hueco entre tags. |
| 4 | «Calibrar RFID» y confirmar (al cambiar de rollo) | Avanza despacio, termina con «Calibración RFID terminada». |
| 5 | Lanzar un lote y, mientras imprime, pulsar «Retroceder» | Los botones están desactivados; no se mueve nada hasta que termina o se detiene el lote. |

Anotar si el sentido «Retroceder» coincide con lo esperado (el manual del SDK sólo dice «backward») y si retroceder deja el tag listo para imprimir sin calibrar de nuevo.
