import { describe, it, expect } from 'vitest';
import {
  validateIban,
  formatIban,
  validateSwiftBic,
  validateVat,
  normalizeVat,
  isStrongPassword,
  validatePhone,
} from '../src/utils/validators.js';

describe('Exhaustive Validation Unit Tests (Phase 4)', () => {
  describe('IBAN Validation', () => {
    it('Accepte des IBAN valides de différents pays et les normalise', () => {
      // France (27 cars)
      const fr = validateIban('FR76 3000 6000 0112 3456 7890 189');
      expect(fr.valid).toBe(true);
      expect(fr.country).toBe('FR');
      expect(fr.normalized).toBe('FR76 3000 6000 0112 3456 7890 189');

      // Belgique (16 cars)
      const be = validateIban('BE68 5390 0754 7034');
      expect(be.valid).toBe(true);
      expect(be.country).toBe('BE');

      // Pays-Bas (18 cars)
      const nl = validateIban('NL91 ABNA 0417 1643 00');
      expect(nl.valid).toBe(true);
      expect(nl.country).toBe('NL');

      // Allemagne (22 cars)
      const de = validateIban('DE89 3704 0044 0532 0130 00');
      expect(de.valid).toBe(true);
      expect(de.country).toBe('DE');

      // Tunisie (24 cars)
      const tn = validateIban('TN59 1000 6035 1835 9847 8831');
      expect(tn.valid).toBe(true);
      expect(tn.country).toBe('TN');
    });

    it('Rejette un IBAN avec mauvaise clé modulo 97', () => {
      // Clé modifiée : 188 au lieu de 189
      const res = validateIban('FR76 3000 6000 0112 3456 7890 188');
      expect(res.valid).toBe(false);
      expect(res.message).toContain('modulo 97');
    });

    it('Rejette un IBAN dont la longueur ne correspond pas au pays', () => {
      // FR a 27 caractères, on n'en passe que 20
      const res = validateIban('FR76 3000 6000 0112 3456');
      expect(res.valid).toBe(false);
      expect(res.message).toContain('27 caractères');
    });

    it('Rejette des caractères non alphanumériques', () => {
      const res = validateIban('FR76 3000 6000 0112 3456 7890 18?');
      expect(res.valid).toBe(false);
    });
  });

  describe('SWIFT / BIC Validation & Cohérence avec IBAN', () => {
    it('Accepte des formats BIC valides à 8 et 11 caractères', () => {
      expect(validateSwiftBic('BNPAFRPP').valid).toBe(true);
      expect(validateSwiftBic('BNPAFRPPXXX').valid).toBe(true);
      expect(validateSwiftBic('ABNANL2A').valid).toBe(true);
      expect(validateSwiftBic('SOGETNTT').valid).toBe(true);
    });

    it('Vérifie la cohérence du pays entre le BIC et l\'IBAN', () => {
      const ibanFr = 'FR76 3000 6000 0112 3456 7890 189';
      // Même pays (FR)
      const validMatch = validateSwiftBic('BNPAFRPPXXX', ibanFr);
      expect(validMatch.valid).toBe(true);

      // Pays divergent (BIC Pays-Bas avec IBAN France)
      const mismatch = validateSwiftBic('ABNANL2AXXX', ibanFr);
      expect(mismatch.valid).toBe(false);
      expect(mismatch.message).toContain('ne correspond pas');
    });

    it('Rejette les BICs avec syntaxe erronée', () => {
      expect(validateSwiftBic('BNPA').valid).toBe(false);
      expect(validateSwiftBic('BNPA1234567890').valid).toBe(false);
    });
  });

  describe('TVA Validation par Pays', () => {
    it('Valide les formats de TVA des pays TUI cibles', () => {
      // France: FR + 11 chiffres
      expect(validateVat('FR12345678901').valid).toBe(true);
      // Belgique: BE + 10 chiffres (ou BE0 + 9)
      expect(validateVat('BE0123456789').valid).toBe(true);
      // Pays-Bas: NL + 9 chiffres + B + 2 chiffres
      expect(validateVat('NL123456789B01').valid).toBe(true);
      // Suède: SE + 12 chiffres
      expect(validateVat('SE123456789012').valid).toBe(true);
      // Norvège: NO + 9 chiffres
      expect(validateVat('NO123456789').valid).toBe(true);
      // Danemark: DK + 8 chiffres
      expect(validateVat('DK12345678').valid).toBe(true);
      // Finlande: FI + 8 chiffres
      expect(validateVat('FI12345678').valid).toBe(true);
      // Tunisie: TN + 7 chiffres + lettre/chiffre
      expect(validateVat('TN1234567A').valid).toBe(true);
    });

    it('Rejette une TVA syntaxiquement invalide pour un pays', () => {
      // Mauvaise lettre dans NL
      expect(validateVat('NL123456789Z01').valid).toBe(false);
      // Trop court pour la France
      expect(validateVat('FR12345').valid).toBe(false);
    });

    it('Normalise la TVA avec suppression des séparateurs', () => {
      expect(normalizeVat('FR 12.345-678 901')).toBe('FR12345678901');
    });
  });

  describe('Sécurité du mot de passe & Téléphone', () => {
    it('Valide la politique de mot de passe fort (12+ car, maj, min, chiffre, symbole)', () => {
      expect(isStrongPassword('Short1!')).toBe(false); // Trop court (< 12)
      expect(isStrongPassword('StrongPassword123')).toBe(false); // Pas de symbole
      expect(isStrongPassword('strongpassword!123')).toBe(false); // Pas de majuscule
      expect(isStrongPassword('StrongPass!12345')).toBe(true);
    });

    it('Valide les numéros au format international E.164', () => {
      expect(validatePhone('+33612345678')).toBe(true);
      expect(validatePhone('+21671234567')).toBe(true);
      expect(validatePhone('0612345678')).toBe(false); // Manque l'indicatif +
    });
  });
});
