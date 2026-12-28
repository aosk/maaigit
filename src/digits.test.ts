import { describe, expect, it } from 'vitest';
import { latinDigits } from './digits';

describe('latinDigits', () => {
  it('reads Arabic-Indic digits ٠-٩', () => {
    expect(latinDigits('٠١٢٣٤٥٦٧٨٩')).toBe('0123456789');
  });

  it('reads Persian/Urdu digits ۰-۹ — the ones the quiet-number field used to drop', () => {
    expect(latinDigits('۰۱۲۳۴۵۶۷۸۹')).toBe('0123456789');
  });

  it('turns the Arabic decimal mark ٫ into a dot', () => {
    expect(latinDigits('۱۲٫۵')).toBe('12.5');
  });

  it('leaves Latin digits and ordinary text alone', () => {
    expect(latinDigits('0501234567')).toBe('0501234567');
  });

  it('normalizes a quiet number typed on a Persian keypad instead of stripping it (Settings bug)', () => {
    // How Settings.addQuiet reads the field; the old inline code handled only ٠-٩ and stripped ۰-۹ to an empty string.
    const digits = latinDigits('۰۵۰۱۲۳۴۵۶۷').replace(/\D/g, '');
    expect(digits).toBe('0501234567');
    expect(digits.length).toBeGreaterThanOrEqual(8); // passes the 8–15 length check instead of failing it
    expect(digits.length).toBeLessThanOrEqual(15);
  });
});
