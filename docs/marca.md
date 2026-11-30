# Aplicación de la marca WeTracking en la estación

Fuentes: *Manual de marca WeTracking* (11/12/2020) y *Diseño App V.03* (4/10/2021).

## Logotipo

| Archivo | Versión del manual | Uso en la estación |
|---|---|---|
| `apps/web/src/assets/brand/wetracking-logo-negativo.png` | Versión mínima (sin lema), negativa color — págs. 9 y 11 | Cabecera azul de la pantalla, 32 px de alto |
| `apps/web/src/assets/brand/wetracking-logo-color.png` | Versión mínima, positiva color — pág. 9 | Reservado para fondos claros |
| `apps/web/src/assets/brand/wetracking-icono.png` | Versión responsive (30–48 px) — pág. 9 | Reservado (icono de la app) |
| `apps/web/public/favicon.png` | Versión favicon (16 px) — pág. 9 | Icono de la pestaña del navegador |
| `apps/web/public/apple-touch-icon.png` | Versión responsive | Acceso directo en tabletas y móviles |

Se generaron a partir de los **vectores originales del PDF** (renderizados a alta resolución con fondo transparente, sin redibujar). La versión negativa se obtuvo pasando a blanco el texto negro de la versión positiva; el «We» conserva su degradado aguamarina → azul.

Se usa la versión **sin lema** porque el manual la indica para tamaños digitales pequeños; el lema «Soluciones Integrales» aparece como texto en la cabecera (se oculta en pantallas estrechas).

## Color

| Token | Valor | Origen | Uso |
|---|---|---|---|
| `--brand-aqua` | `#00FFD7` | Paleta del manual | Acento decorativo; botones principales en modo oscuro |
| `--brand-blue` | `#1184E6` | Paleta del manual | Títulos, foco, inicio del degradado de cabecera |
| `--brand-cyan` | `#00A5D7` | Paleta del manual | Acento secundario |
| `--brand-navy` | `#0B194F` | Paleta del manual | Botones principales y texto en modo claro, final del degradado |
| `--header-gradient` | `#1184E6 → #0B194F` | Diseño de app (splash, login) | Cabecera, con píldoras diagonales decorativas |
| `--accent-gradient` | `#00FFD7 → #1184E6` | Diseño de app (indicador de carga) | Barra de progreso de los lotes |

Todos los tokens están en `apps/web/src/styles/theme.css`.

**Decisiones de accesibilidad** (los colores del manual no siempre alcanzan el contraste mínimo para texto):

- El aguamarina sobre blanco tiene contraste 1,3:1: en modo claro nunca se usa para texto.
- El azul `#1184E6` sobre blanco tiene 3,9:1: sólo en títulos de 19 px o más en negrita (texto grande, mínimo 3:1).
- Botón principal en modo claro: azul marino con texto blanco (16:1). Al pasar el ratón, un azul marino algo más claro (`#16307A`, ≈11:1).
- Modo oscuro: fondo azul marino profundo, botones aguamarina con texto azul marino (12:1) y títulos en un azul aclarado (`#5CB3FF`) derivado del azul de marca.
- Los colores de estado (correcto, aviso, error, impresora real) no están en el manual y se mantienen propios para no confundir estados con marca.

## Tipografía

- **Nunito Sans** (textos, tipografía secundaria del manual): empaquetada con la app mediante `@fontsource-variable/nunito-sans` (licencia OFL), así funciona sin internet.
- **Uni Neue** (títulos, tipografía principal del manual): es comercial y no está instalada en la estación. Los títulos la usan si se instala con licencia en Windows; mientras tanto se muestran en Nunito Sans.

## Componentes según el diseño de app V.03

- Cabecera con degradado azul, logo negativo y píldoras diagonales.
- Tarjetas blancas con esquinas redondeadas (12 px) y sombra suave.
- Botones en forma de píldora: principal azul marino, secundario blanco con borde.
- Campos con fondo gris azulado suave.
- Pestaña activa y títulos de panel en azul de marca.

## Pendiente

- Etiqueta física: hoy el tag sólo lleva el QR (decisión de la empresa); si se quiere el logo impreso, hace falta una versión monocroma apta para transferencia térmica y espacio en 30 × 15 mm.
- Licencia de Uni Neue si se quiere la tipografía principal exacta en los títulos.
