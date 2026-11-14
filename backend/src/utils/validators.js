const IBAN_COUNTRY_LENGTHS = {
  AD: 24,
  AE: 23,
  AL: 28,
  AT: 20,
  BE: 16,
  BG: 22,
  CH: 21,
  CY: 28,
  CZ: 24,
  DE: 22,
  DK: 18,
  EE: 20,
  ES: 24,
  FI: 18,
  FR: 27,
  GB: 22,
  GR: 27,
  HR: 21,
  HU: 28,
  IE: 22,
  IS: 26,
  IT: 27,
  LI: 21,
  LT: 20,
  LU: 20,
  LV: 21,
  MC: 27,
  MD: 24,
  ME: 22,
  MK: 19,
  MT: 31,
  NL: 18,
  NO: 15,
  PL: 28,
  PT: 25,
  RO: 24,
  RS: 22,
  SA: 24,
  SE: 24,
  SI: 19,
  SK: 24,
  SM: 27,
  TN: 24,
};

export function normalizeIban(value) {
  return String(value || '').replace(/\s+/g, '').toUpperCase();
}

export function formatIban(value) {
  const iban = normalizeIban(value);
  return iban.match(/.{1,4}/g)?.join(' ') || iban;
}

export function validateIban(value) {
  const iban = normalizeIban(value);

  if (!iban) {
    return { valid: false, message: 'IBAN is required.' };
  }

  if (!/^[A-Z0-9]+$/.test(iban)) {
    return { valid: false, message: 'IBAN contains invalid characters.' };
  }

  const countryCode = iban.slice(0, 2);
  const expectedLength = IBAN_COUNTRY_LENGTHS[countryCode];

  if (expectedLength && iban.length !== expectedLength) {
    return { valid: false, message: `IBAN length for ${countryCode} should be ${expectedLength} characters.` };
  }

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
    return { valid: false, message: 'IBAN checksum is invalid.' };
  }

  return { valid: true, normalized: formatIban(iban) };
}

export function validateSwiftBic(value) {
  const bic = String(value || '').toUpperCase().trim();
  if (!bic) {
    return { valid: false, message: 'BIC is required.' };
  }

  const regex = /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/;
  if (!regex.test(bic)) {
    return { valid: false, message: 'BIC format is invalid.' };
  }

  if (bic.length !== 8 && bic.length !== 11) {
    return { valid: false, message: 'BIC must be 8 or 11 characters long.' };
  }

  return { valid: true, normalized: bic };
}

export function normalizeVat(value) {
  const normalized = String(value || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();

  if (!normalized) {
    return '';
  }

  if (/^[A-Z]{2}/.test(normalized)) {
    return normalized;
  }

  return `FR${normalized}`;
}

export function isStrongPassword(value) {
  return /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{12,}$/.test(String(value || ''));
}

export function validateEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || ''));
}

export function validatePhone(value) {
  return /^\+[1-9]\d{7,14}$/.test(String(value || ''));
}
