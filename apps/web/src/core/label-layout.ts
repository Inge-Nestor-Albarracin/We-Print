// Portado desde apps/api (estación local). La web estática lo ejecuta en el navegador.
/**
 * Diseño de etiqueta definido en código y versionado en el repositorio. Se dibuja con la API
 * de lienzo del SDK (CreateLabelContext + Lbl_Draw*), así el EPC se graba con banco y formato
 * explícitos y no dependemos de plantillas .dlt cifradas.
 */
export type LabelElement =
  | { kind: 'text'; x: number; y: number; w: number; h: number; text: string; fontSize: number; bold?: boolean; wrap?: boolean }
  | { kind: 'datamatrix'; x: number; y: number; w: number; h: number; data: string }
  | { kind: 'qr'; x: number; y: number; w: number; h: number; data: string };

export interface LabelSpec {
  widthMm: number;
  heightMm: number;
  elements: LabelElement[];
}

export interface TemplateField {
  key: string;
  label: string;
  maxLength: number;
  required: boolean;
}

export interface LabelTemplate {
  id: string;
  name: string;
  /** "print": imprime el diseño y graba el EPC; "encode": sólo graba el EPC (sin diseño visible). */
  kind: 'print' | 'encode';
  /** Plantilla de la carga masiva desde Excel (no se ofrece en la impresión manual). */
  bulk?: boolean;
  /** Ya no se ofrece; se conserva para mostrar el historial de trabajos que la usaron. */
  retired?: boolean;
  widthMm: number;
  heightMm: number;
  fields: TemplateField[];
  build(fields: Record<string, string>, epcHex: string): LabelSpec;
}

/** "7E5700000000000000000001" → ["7E57 0000 0000", "0000 0000 0001"] */
export function epcLines(epcHex: string): string[] {
  const groups = epcHex.match(/.{1,4}/g) ?? [];
  const half = Math.ceil(groups.length / 2);
  return [groups.slice(0, half).join(' '), groups.slice(half).join(' ')].filter(Boolean);
}

/**
 * Tag UHF flexible antimetal 30 × 15 mm (chip Impinj Monza R6-P).
 * Diseño provisional hasta recibir el manual de marca: DataMatrix con el EPC a la izquierda,
 * referencia en negrita y EPC legible en dos líneas a la derecha.
 */
export const TAG_30X15: LabelTemplate = {
  id: 'tag-uhf-30x15-v1',
  name: 'Tag UHF antimetal 30 × 15 mm',
  kind: 'print',
  widthMm: 30,
  heightMm: 15,
  fields: [{ key: 'reference', label: 'Referencia', maxLength: 20, required: true }],
  build(fields, epcHex) {
    const [line1 = '', line2 = ''] = epcLines(epcHex);
    return {
      widthMm: 30,
      heightMm: 15,
      elements: [
        { kind: 'datamatrix', x: 1, y: 1.5, w: 12, h: 12, data: epcHex },
        { kind: 'text', x: 14, y: 1, w: 15.5, h: 6.5, text: fields.reference ?? '', fontSize: 7, bold: true, wrap: true },
        { kind: 'text', x: 14, y: 8, w: 15.5, h: 3, text: line1, fontSize: 5.5 },
        { kind: 'text', x: 14, y: 11, w: 15.5, h: 3, text: line2, fontSize: 5.5 },
      ],
    };
  },
};

/**
 * Sólo modificar el EPC de los tags del rollo, sin imprimir el diseño.
 * El SDK sólo graba el chip durante una impresión y rechaza un lienzo vacío
 * ("No printed content") o con un espacio, así que se dibuja un punto de 1 pt
 * en la esquina inferior derecha (≈0,35 mm). Comprobado en vista previa con la
 * DLR-753Pro-300Z de la estación.
 */
export const EPC_ONLY_30X15: LabelTemplate = {
  id: 'epc-only-30x15-v1',
  name: 'Solo modificar EPC · tag 30 × 15 mm (sin imprimir)',
  kind: 'encode',
  widthMm: 30,
  heightMm: 15,
  fields: [{ key: 'reference', label: 'Referencia interna (opcional, no se imprime)', maxLength: 40, required: false }],
  build() {
    return {
      widthMm: 30,
      heightMm: 15,
      elements: [{ kind: 'text', x: 29, y: 14, w: 1, h: 1, text: '.', fontSize: 1 }],
    };
  },
};

/**
 * Carga masiva desde Excel: cada fila trae el contenido del QR y el EPC nuevo.
 * QR de 12 × 12 mm a la izquierda; a la derecha la referencia (si la hay) y el EPC legible.
 * El contenido del QR se limita a 60 caracteres para que los módulos no bajen de ~0,3 mm
 * a 300 dpi (comprobado en vista previa con la DLR-753Pro-300Z).
 */
export const QR_EPC_30X15: LabelTemplate = {
  id: 'qr-epc-30x15-v1',
  name: 'Tag UHF antimetal 30 × 15 mm · QR + EPC',
  kind: 'print',
  bulk: true,
  // Sustituida el 23/11/2026: en la impresión real el QR quedó recortado por el borde izquierdo
  // (la impresora desplazó el contenido ≈2,5 mm) y la empresa no quiere el EPC impreso.
  retired: true,
  widthMm: 30,
  heightMm: 15,
  fields: [
    { key: 'qr', label: 'Contenido del QR', maxLength: 60, required: true },
    { key: 'reference', label: 'Referencia', maxLength: 20, required: false },
  ],
  build(fields, epcHex) {
    const [line1 = '', line2 = ''] = epcLines(epcHex);
    const reference = fields.reference?.trim() ?? '';
    const qr: LabelElement = { kind: 'qr', x: 1, y: 1.5, w: 12, h: 12, data: fields.qr ?? '' };
    if (!reference) {
      return {
        widthMm: 30,
        heightMm: 15,
        elements: [
          qr,
          // 5,5 pt es el máximo en que «7E57 852E 7E5B» cabe en 15,5 mm (a 6 pt se corta).
          { kind: 'text', x: 14, y: 4.5, w: 15.5, h: 3, text: line1, fontSize: 5.5 },
          { kind: 'text', x: 14, y: 8, w: 15.5, h: 3, text: line2, fontSize: 5.5 },
        ],
      };
    }
    return {
      widthMm: 30,
      heightMm: 15,
      elements: [
        qr,
        { kind: 'text', x: 14, y: 1, w: 15.5, h: 6.5, text: reference, fontSize: 7, bold: true, wrap: true },
        { kind: 'text', x: 14, y: 8, w: 15.5, h: 3, text: line1, fontSize: 5.5 },
        { kind: 'text', x: 14, y: 11, w: 15.5, h: 3, text: line2, fontSize: 5.5 },
      ],
    };
  },
};

/**
 * Carga masiva (v2): sólo el QR, centrado, sin EPC impreso.
 * 11 × 11 mm centrado en 30 × 15 mm deja 2 mm arriba y abajo y 9,5 mm a los lados, de modo
 * que un desplazamiento de impresión de varios milímetros no corta el QR ni su margen blanco.
 * La referencia es opcional y sólo queda en el registro (no se imprime).
 */
export const QR_ONLY_30X15: LabelTemplate = {
  id: 'qr-30x15-v2',
  name: 'Tag UHF antimetal 30 × 15 mm · solo QR',
  kind: 'print',
  bulk: true,
  widthMm: 30,
  heightMm: 15,
  fields: [
    { key: 'qr', label: 'Contenido del QR', maxLength: 60, required: true },
    { key: 'reference', label: 'Referencia (no se imprime)', maxLength: 40, required: false },
  ],
  build(fields) {
    const size = 11;
    return {
      widthMm: 30,
      heightMm: 15,
      elements: [{ kind: 'qr', x: (30 - size) / 2, y: (15 - size) / 2, w: size, h: size, data: fields.qr ?? '' }],
    };
  },
};

/** Plantilla que usa la carga masiva desde Excel. */
export const BULK_TEMPLATE = QR_ONLY_30X15;

export const TEMPLATES: LabelTemplate[] = [TAG_30X15, EPC_ONLY_30X15, QR_ONLY_30X15, QR_EPC_30X15];

/**
 * Ajuste de posición de la estación: desplaza todo el contenido dx mm a la derecha y dy mm
 * hacia abajo (valores negativos al revés). Corrige el desfase entre el origen de impresión
 * y el tag, típico de tags troquelados más estrechos que el papel soporte.
 */
export function shiftLabel(label: LabelSpec, dx: number, dy: number): LabelSpec {
  if (!dx && !dy) return label;
  return { ...label, elements: label.elements.map((element) => ({ ...element, x: element.x + dx, y: element.y + dy })) };
}

export function findTemplate(id: string): LabelTemplate | undefined {
  return TEMPLATES.find((template) => template.id === id);
}
