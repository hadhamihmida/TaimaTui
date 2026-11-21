export const IBAN_COUNTRY_LENGTHS = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28,
  BA: 20, BE: 16, BG: 22, BH: 22, BR: 29,
  CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22,
  DK: 18, DO: 28, EE: 20, ES: 24, FI: 18,
  FO: 18, FR: 27, GB: 22, GE: 22, GI: 23,
  GL: 18, GR: 27, GT: 28, HR: 21, HU: 28,
  IE: 22, IL: 23, IS: 26, IT: 27, JO: 30,
  KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21,
  LT: 20, LU: 20, LV: 21, MC: 27, MD: 24,
  ME: 22, MK: 19, MR: 27, MT: 31, MU: 30,
  NL: 18, NO: 15, PK: 24, PL: 28, PS: 29,
  PT: 25, QA: 29, RO: 24, RS: 22, SA: 24,
  SC: 31, SE: 24, SI: 19, SK: 24, SM: 27,
  TN: 24, TR: 26, UA: 29, VA: 22, VG: 24,
};

export function normalizeIban(value) {
  return String(value || '').replace(/[\s-]+/g, '').toUpperCase();
}

export function formatIban(value) {
  const iban = normalizeIban(value);
  return iban.match(/.{1,4}/g)?.join(' ') || iban;
}

export function validateIban(value) {
  const iban = normalizeIban(value);

  if (!iban) {
    return { valid: false, message: "L'IBAN est obligatoire." };
  }

  if (!/^[A-Z]{2}[0-9A-Z]+$/.test(iban)) {
    return {
      valid: false,
      message: "L'IBAN doit commencer par le code pays à 2 lettres et ne contenir que des caractères alphanumériques.",
    };
  }

  const countryCode = iban.slice(0, 2);
  const expectedLength = IBAN_COUNTRY_LENGTHS[countryCode];

  if (expectedLength && iban.length !== expectedLength) {
    return {
      valid: false,
      message: `La longueur de l'IBAN pour le pays ${countryCode} doit être de ${expectedLength} caractères (actuel: ${iban.length}).`,
    };
  }

  // Contrôle Modulo 97 (RFC 7064)
  const rearranged = `${iban.slice(4)}${iban.slice(0, 4)}`;
  let numeric = '';
  for (const char of rearranged) {
    numeric += /[A-Z]/.test(char) ? String(char.charCodeAt(0) - 55) : char;
  }

  let remainder = 0n;
  for (const digit of numeric) {
    remainder = (remainder * 10n + BigInt(digit)) % 97n;
  }

  if (remainder !== 1n) {
    return { valid: false, message: "La clé de contrôle modulo 97 de l'IBAN est invalide." };
  }

  return {
    valid: true,
    normalized: formatIban(iban),
    raw: iban,
    country: countryCode,
  };
}

export function validateSwiftBic(value, ibanValue = null) {
  const bic = String(value || '').replace(/\s+/g, '').toUpperCase();

  if (!bic) {
    return { valid: false, message: 'Le code SWIFT/BIC est obligatoire.' };
  }

  const regex = /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/;
  if (!regex.test(bic)) {
    return {
      valid: false,
      message: 'Format BIC/SWIFT invalide. Il doit comporter 8 ou 11 caractères (ex: BNPAFRPPXXX).',
    };
  }

  const bicCountry = bic.slice(4, 6);

  if (ibanValue) {
    const ibanClean = normalizeIban(ibanValue);
    if (ibanClean.length >= 2) {
      const ibanCountry = ibanClean.slice(0, 2);
      if (bicCountry !== ibanCountry) {
        return {
          valid: false,
          country: bicCountry,
          message: `Le pays du code BIC (${bicCountry}) ne correspond pas au pays de l'IBAN (${ibanCountry}).`,
        };
      }
    }
  }

  return {
    valid: true,
    normalized: bic,
    country: bicCountry,
  };
}

export const VAT_PATTERNS = {
  FR: /^FR[A-HJ-NP-Z0-9]{2}[0-9]{9}$/,
  BE: /^BE0?[0-9]{9}$/,
  NL: /^NL[0-9]{9}B[0-9]{2}$/,
  SE: /^SE[0-9]{12}$/,
  NO: /^NO[0-9]{9}(MVA)?$/,
  DK: /^DK[0-9]{8}$/,
  FI: /^FI[0-9]{8}$/,
  TN: /^TN[0-9]{7}[A-Z0-9]$/,
};

export function normalizeVat(value, countryHint = null) {
  let cleaned = String(value || '').replace(/[\s.-]+/g, '').toUpperCase();
  if (!cleaned) return '';

  if (countryHint && !/^[A-Z]{2}/.test(cleaned)) {
    cleaned = `${countryHint.toUpperCase()}${cleaned}`;
  }
  return cleaned;
}

export function validateVat(value, countryHint = null) {
  const vat = normalizeVat(value, countryHint);

  if (!vat) {
    return { valid: false, message: 'Le numéro de TVA est obligatoire.' };
  }

  if (vat.length < 4 || vat.length > 20) {
    return { valid: false, message: 'Longueur du numéro de TVA invalide.' };
  }

  const countryCode = vat.slice(0, 2);
  const pattern = VAT_PATTERNS[countryCode];

  if (pattern) {
    if (!pattern.test(vat)) {
      return {
        valid: false,
        country: countryCode,
        message: `Le format du numéro de TVA pour ${countryCode} est invalide (ex: ${countryCode}...).`,
      };
    }
  } else {
    // Règle générale
    if (!/^[A-Z]{2}[A-Z0-9]{2,14}$/.test(vat)) {
      return { valid: false, country: countryCode, message: 'Format de TVA international invalide.' };
    }
  }

  return { valid: true, normalized: vat, country: countryCode };
}

export function isStrongPassword(value) {
  return /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{12,}$/.test(String(value || ''));
}

export function validateEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || ''));
}

export function validatePhone(value) {
  return /^\+[1-9]\d{6,14}$/.test(String(value || '').replace(/[\s-]/g, ''));
}

export function maskIban(value) {
  const iban = normalizeIban(value);
  if (!iban) return '—';
  if (iban.length < 8) return '****';
  const prefix = iban.slice(0, 4);
  const suffix = iban.slice(-4);
  return `${prefix} **** **** ${suffix}`;
}
