/**
 * Evita la inyección de fórmulas al abrir un CSV en Excel o Google Sheets: una celda que empieza
 * por = + - @ (o tabulador/retorno) se ejecutaría como fórmula. Un nombre que escribe un
 * desconocido por WhatsApp (=HYPERLINK(…)) podría así sacar datos o engañar a quien lo abre.
 * Se antepone un apóstrofo, salvo a los números normales (-5, +34 600 111 222).
 */
export function sinFormula(s: string): string {
  if (!/^[=+\-@\t\r]/.test(s)) return s;
  if (/^[+-]?[\d\s.,]+$/.test(s)) return s;
  return "'" + s;
}
