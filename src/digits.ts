/**
 * ٠-٩ (Arabic-Indic, U+0660) and ۰-۹ (Extended Arabic-Indic / Persian-Urdu, U+06F0) as 0-9, and the Arabic decimal
 * mark ٫ as a dot, so a number typed on an Arabic or Persian keypad is read the same as one typed on a Latin one.
 */
export const latinDigits = (s: string): string =>
  s
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace('٫', '.');
