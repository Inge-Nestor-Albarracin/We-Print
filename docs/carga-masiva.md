# Carga masiva desde Excel

Para imprimir un QR y grabar un EPC nuevo en muchos tags de una vez. Cada fila del Excel es un tag del rollo (UHF antimetal 30 × 15 mm, chip Monza R6-P).

En el tag se imprime **solo el QR**, de 11 × 11 mm y centrado. El EPC no se imprime: va grabado en el chip.

## Formato del archivo

Descargue la plantilla desde la estación (pestaña «Carga masiva (Excel)» → «Descargar plantilla Excel»), o prepare un `.xlsx` con una fila de encabezados y estas columnas:

| Columna | Obligatoria | Contenido | Reglas |
|---|---|---|---|
| **EPC** | Sí | El EPC nuevo que se grabará en el chip | Hexadecimal (0-9, A-F), 24 caracteres (96 bits). Se aceptan espacios y guiones, se ignoran. **Puede repetirse.** |
| **QR** | Sí | Texto o URL del código QR, lo único que se imprime | Máximo 60 caracteres. Cuanto más corto, más grandes salen los cuadros del QR y mejor se lee. |
| **Referencia** | No | Dato propio para el registro y el Excel de resultados | **No se imprime.** Máximo 40 caracteres. |

- El orden de las columnas no importa. También se reconocen «EPC nuevo», «Código QR», «Contenido QR», «URL», «Descripción»… (sin distinguir mayúsculas ni tildes).
- Los encabezados pueden estar en cualquiera de las 10 primeras filas (por si el archivo tiene un título encima).
- Se lee la hoja «Carga masiva»; si no existe, la primera hoja.
- Máximo **1000 filas** por archivo (≈ 1 hora de impresión).
- **La columna EPC debe tener formato de texto.** Si Excel la convierte en número, los EPC sólo numéricos pierden dígitos; la estación lo detecta y marca la fila.

## Qué valida la estación antes de imprimir

Al cargar el archivo, la estación revisa todas las filas y no imprime nada si alguna tiene errores:

- EPC vacío, con caracteres no hexadecimales o de longitud incorrecta (los EPC repetidos se admiten).
- QR vacío o demasiado largo; referencia demasiado larga.

Corrija el Excel y vuelva a cargarlo. Puede filtrar la tabla para ver sólo las filas con errores.

## Impresión del lote

1. Seleccione la impresora y cargue el archivo.
2. «Vista previa de la fila 1» genera la imagen sin imprimir (con la impresora real, la genera la propia impresora).
3. «Imprimir y grabar N tags» pide confirmación y lanza el lote. Por cada tag la impresora imprime el QR, graba el EPC y lo lee de vuelta junto con el TID.
4. Si una etiqueta falla, el lote se detiene y las siguientes no se envían. «Detener lote» hace lo mismo a petición del operario: termina la etiqueta en curso y cancela el resto.

## Si el QR sale desplazado o cortado

Los tags antimetal son más estrechos que el papel soporte y no empiezan donde empieza la impresión. En la primera prueba real (23/11/2026) todo salió ≈2,5 mm a la izquierda y ≈1 mm arriba, y el QR, que entonces iba pegado al borde izquierdo, perdió las esquinas y no se podía leer. Por eso ahora el QR va centrado con margen.

Si aun así no queda centrado:

1. Calibre la etiqueta y la posición RFID desde el panel de la impresora con este rollo puesto.
2. Imprima un tag y mida con una regla cuánto se desvía el QR del centro.
3. En la estación, abra «Ajuste de posición de impresión» e indique la corrección: **horizontal** positivo mueve a la derecha y **vertical** positivo mueve hacia abajo (de −5 a +5 mm). Se aplica a todo lo que imprime la estación a partir del siguiente trabajo.

## Verificación con la pistola UHF

En el lote aparece un campo «Verificar con pistola UHF». Con el cursor en él, lea los tags uno tras otro: la estación encuentra cada EPC en el lote y marca la línea como verificada. Si un EPC está repetido en el lote, cada lectura marca la siguiente línea con ese EPC. Un EPC que no pertenece al lote se rechaza con un aviso.

## Excel de resultados

«Descargar resultado (Excel)» genera un archivo con dos hojas:

- **Resultado**: una fila por tag con EPC, QR, referencia, estado, EPC leído por la impresora, **TID** del chip, lectura con la pistola y mensaje.
- **No grabadas**: sólo los tags que con seguridad no se grabaron (fallidos o cancelados). Si vuelve a cargar este mismo archivo en la estación, se usa esta hoja: así se relanza lo pendiente sin editar nada.

Las líneas «Requiere revisión» no pasan a «No grabadas»: compruebe esos tags con la pistola antes de decidir.

## Si la impresora deja de grabar

Síntoma: las etiquetas quedan «Requiere revisión» con «Se agotó el tiempo de espera dentro del SDK», o «No se grabó» con «Falló la lectura del TID» o «La impresora informó un error». Suele salir algún tag marcado «VOID».

Qué pasa: la impresora no consigue leer o grabar el chip en la posición del tag, lo marca VOID, intenta reimprimir y puede quedarse en «reimpresión en curso». Desde el 23/11/2026 la estación no envía nada mientras la impresora esté en ese estado y lo indica en el mensaje.

Cómo recuperarla:

1. Retire los tags VOID o sueltos y compruebe que el cabezal está cerrado y el rollo bien pasado por el sensor.
2. En «Control del papel», pulse **Reiniciar impresora** (o apáguela y enciéndala) y espere unos segundos.
3. Pulse **Calibrar etiqueta** y después **Calibrar RFID** con el rollo de tags puesto.
4. Imprima un solo tag de prueba antes de lanzar el lote.

Mover el papel («Retroceder»/«Avanzar») desplaza el tag respecto a la antena RFID: después de hacerlo, calibre de nuevo. La estación permite retroceder como máximo 30 mm en total hasta la siguiente impresión o calibración: la impresora no rebobina la bobina y lo retrocedido queda suelto dentro. El 23/11/2026 se retrocedieron más de 1,2 m y la impresora dejó de poder leer los chips («Error!» al leer el TID) hasta recolocar el rollo y calibrar.

Si la impresora no puede leer el chip pero el tag sale impreso, la línea queda «Requiere revisión»: lea ese tag con la pistola antes de reimprimirlo.
