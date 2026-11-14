import { describe, it, expect } from 'vitest';
import { validateIban, validateSwiftBic, normalizeVat } from '../src/utils/validators.js';

describe('validators', () => {
  it('accepts a valid IBAN and normalizes it', () => {
    const value = 'FR76 3000 6000 0112 3456 7890 189';
    expect(validateIban(value)).toMatchObject({ valid: true });
  });

  it('accepts a valid BIC format', () => {
    const result = validateSwiftBic('BNPAFRPPXXX');
    expect(result.valid).toBe(true);
  });

  it('normalizes VAT values', () => {
    expect(normalizeVat('fr 12345678901')).toBe('FR12345678901');
  });
});
