# Prueba: página en el servidor + impresora en el PC

> Resultado 30/11/2026: **funcionó**. La estación ya se publica como web estática ([despliegue-dongee.md](despliegue-dongee.md)). Esta página sigue sirviendo para diagnosticar un PC concreto.

Objetivo: comprobar que una página publicada en el VPS de Dongee puede usar, desde el navegador, la impresora RFID conectada al PC del usuario (a través de `DSTP2xWebPrtServer.exe`). Si funciona, la estación puede migrarse a una web sin servidor propio ni login.

La página es un único archivo: [`tools/prueba-vps/index.html`](../tools/prueba-vps/index.html). No usa nada de internet y **no imprime ni graba ningún tag**: sólo consulta la impresora y pide una vista previa.

## 1. Subirla a Dongee

1. Entre al cPanel de Dongee → **Administrador de archivos**.
2. Dentro de `public_html`, cree la carpeta `prueba-impresora`.
3. Suba `tools/prueba-vps/index.html` a esa carpeta.
4. Compruebe que el dominio tiene **HTTPS** activo (en cPanel: «SSL/TLS Status» o «AutoSSL»). La prueba debe hacerse con `https://`, que es como funcionará la web definitiva.

Quedará en: `https://SU-DOMINIO/prueba-impresora/`

## 2. Probar en el PC con la impresora

1. Encienda la impresora y abra `DSTP2xWebPrtServer.exe`.
2. Cierre cualquier otro programa que use la impresora (editor de etiquetas, demo del SDK, otra pestaña de la estación).
3. Abra `https://SU-DOMINIO/prueba-impresora/` en **Chrome** y repita después en **Edge**.
4. Pulse los botones en orden: **Probar conexión**, **Buscar impresoras**, **Consultar estado** y **Generar vista previa**.
5. Si el navegador pregunta si la página puede acceder a **dispositivos de la red local**, pulse **Permitir**. Si no pregunta y falla, revise el icono de permisos a la izquierda de la dirección.
6. Copie el **Resumen para enviar** del final de la página.

## 3. Cómo interpretar el resultado

| Resultado | Significado |
|---|---|
| Los 4 pasos en verde y se ve el QR | La migración a web en el VPS es viable. |
| Falla el paso 1 en el servidor, pero funciona abriendo el archivo en el propio PC | El navegador bloquea el acceso de una web pública al PC: hay que revisar el permiso de red local o la política del navegador. |
| Falla el paso 1 en ambos casos | El servicio no está abierto, o un antivirus/firewall lo bloquea. |
| Pasos 1 y 2 bien, falla el 3 o el 4 | La conexión funciona; el fallo es de la impresora (encendida, USB, otro programa usándola). |

Envíe el resumen de Chrome y el de Edge para decidir el siguiente paso.
