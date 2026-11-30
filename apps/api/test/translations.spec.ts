import { translateSdkCode, translateStatusCode } from '../src/printers/translations';

describe('traducciones de códigos del fabricante', () => {
  it('traduce estados, avisos y errores de impresora', () => {
    expect(translateStatusCode(1)).toEqual({ code: 1, severity: 'info', text: 'Impresora en reposo' });
    expect(translateStatusCode(1000)).toEqual({ code: 1000, severity: 'warning', text: 'Papel casi agotado' });
    expect(translateStatusCode(2003)).toEqual({ code: 2003, severity: 'error', text: 'Sin papel' });
    expect(translateStatusCode(2007).text).toBe('Cabezal levantado');
  });

  it('mantiene la gravedad de códigos no documentados', () => {
    expect(translateStatusCode(2999)).toEqual({ code: 2999, severity: 'error', text: 'Error de impresora no documentado (código 2999)' });
    expect(translateStatusCode(1500).severity).toBe('warning');
  });

  it('traduce códigos del SDK concretos y por categoría', () => {
    expect(translateSdkCode('25182210')).toBe('Falló el envío de datos por USB (código 25182210)');
    // 0x1804008 (HID) no tiene traducción propia: se usa la categoría 0x180.
    expect(translateSdkCode(String(0x1804008))).toBe(`Error de comunicación con la impresora (código ${0x1804008})`);
    expect(translateSdkCode('123')).toBe('El SDK del fabricante devolvió un error (código 123)');
    expect(translateSdkCode('abc')).toBe('El SDK del fabricante devolvió un error (código abc)');
  });
});
