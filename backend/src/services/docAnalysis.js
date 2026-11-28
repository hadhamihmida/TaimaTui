import fs from 'node:fs';
import { PDFParse } from 'pdf-parse';
import { createWorker } from 'tesseract.js';
import { pool, getDocumentById, getVendorProfile, createAuditLog } from '../db/mysql.js';
import { validateIban, validateSwiftBic, maskIban } from '../utils/validators.js';
import { emitToRooms } from '../realtime.js';

/**
 * Nettoie une chaîne de caractères pour la recherche
 */
export function cleanText(str) {
  if (!str) return '';
  return str.replace(/[\r\n\t]+/g, ' ').trim();
}

/**
 * Normalise une chaîne pour comparaison (majuscules, sans accents, sans ponctuation)
 */
export function normalizeText(str) {
  if (!str) return '';
  return String(str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Similarité Sørensen-Dice sur les bigrammes de caractères
 * Renvoie un score entre 0 et 1 (>= 0.85 = équivalence)
 */
export function sorensenDice(str1, str2) {
  const s1 = normalizeText(str1);
  const s2 = normalizeText(str2);
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;

  // Inclusion réciproque avec longueur significative (ex: "ACME INTERNATIONAL SAS" vs "ACME INTERNATIONAL")
  if (s1.includes(s2) || s2.includes(s1)) {
    const ratio = Math.min(s1.length, s2.length) / Math.max(s1.length, s2.length);
    if (ratio >= 0.6) return 0.9;
  }
  if (s1.length < 2 || s2.length < 2) return 0;

  const getBigrams = (str) => {
    const map = new Map();
    for (let i = 0; i < str.length - 1; i++) {
      const b = str.slice(i, i + 2);
      map.set(b, (map.get(b) || 0) + 1);
    }
    return map;
  };

  const b1 = getBigrams(s1);
  const b2 = getBigrams(s2);
  let intersection = 0;
  for (const [bigram, count] of b1.entries()) {
    if (b2.has(bigram)) {
      intersection += Math.min(count, b2.get(bigram));
    }
  }

  return (2 * intersection) / ((s1.length - 1) + (s2.length - 1));
}

/**
 * Extrait une date du texte
 */
export function extractDateFromText(text) {
  if (!text) return null;

  // Format DD/MM/YYYY ou DD-MM-YYYY
  const matchFr = text.match(/\b([0-3]?[0-9])[/-]([0-1]?[0-9])[/-]((?:20|19)\d{2})\b/);
  if (matchFr) {
    const day = matchFr[1].padStart(2, '0');
    const month = matchFr[2].padStart(2, '0');
    const year = matchFr[3];
    const d = new Date(`${year}-${month}-${day}`);
    if (!isNaN(d.getTime())) return d;
  }

  // Format YYYY-MM-DD
  const matchIso = text.match(/\b((?:20|19)\d{2})[-/]([0-1]?[0-9])[-/]([0-3]?[0-9])\b/);
  if (matchIso) {
    const year = matchIso[1];
    const month = matchIso[2].padStart(2, '0');
    const day = matchIso[3].padStart(2, '0');
    const d = new Date(`${year}-${month}-${day}`);
    if (!isNaN(d.getTime())) return d;
  }

  // Format mois textuels en français
  const monthsFr = {
    janvier: '01', fevrier: '02', 'février': '02', mars: '03', avril: '04',
    mai: '05', juin: '06', juillet: '07', aout: '08', 'août': '08',
    septembre: '09', octobre: '10', novembre: '11', decembre: '12', 'décembre': '12'
  };
  const matchText = text.match(/\b([0-3]?[0-9])\s+(janvier|fevrier|février|mars|avril|mai|juin|juillet|aout|août|septembre|octobre|novembre|decembre|décembre)\s+((?:20|19)\d{2})\b/i);
  if (matchText) {
    const day = matchText[1].padStart(2, '0');
    const month = monthsFr[matchText[2].toLowerCase()] || '01';
    const year = matchText[3];
    const d = new Date(`${year}-${month}-${day}`);
    if (!isNaN(d.getTime())) return d;
  }

  return null;
}

/**
 * Vérifie si une date a plus de 3 mois (90 jours)
 */
export function isDateOlderThanThreeMonths(dateObj) {
  if (!dateObj || !(dateObj instanceof Date) || isNaN(dateObj.getTime())) return false;
  const threeMonthsAgo = new Date();
  threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);
  return dateObj < threeMonthsAgo;
}

/**
 * Extraction par expressions régulières et règles métier
 */
export function extractFieldsFromText(text) {
  const result = {
    iban: null,
    bic: null,
    vatNumber: null,
    registrationNumber: null,
    holderName: null,
    companyName: null,
    bankName: null,
    address: null,
    postalCode: null,
    city: null,
    legalForm: null,
    documentDate: null,
    extractedSnippet: null,
  };

  if (!text || typeof text !== 'string') return result;

  // 1. Recherche d'IBAN (ex: FR76..., BE68..., DE89...) avec contrôle Modulo 97
  const ibanRegex = /\b([A-Z]{2}[0-9]{2}(?:[\s-]?[0-9A-Z]{4}){2,7}(?:[\s-]?[0-9A-Z]{1,4})?)\b/gi;
  let match;
  while ((match = ibanRegex.exec(text)) !== null) {
    const candidate = match[1].replace(/[\s-]+/g, '').toUpperCase();
    if (candidate.length >= 15 && candidate.length <= 34) {
      const ibanValidation = validateIban(candidate);
      if (ibanValidation.valid) {
        result.iban = candidate;
        break;
      }
    }
  }

  // 2. Recherche de code BIC / SWIFT (8 ou 11 caractères)
  const bicKeywordsRegex = /(?:BIC|SWIFT)\s*[:.]?\s*([A-Z]{4}[A-Z]{2}[A-Z0-9]{2}(?:[A-Z0-9]{3})?)\b/i;
  const matchBicKeyword = text.match(bicKeywordsRegex);
  if (matchBicKeyword) {
    const candidate = matchBicKeyword[1].toUpperCase();
    const bicCheck = validateSwiftBic(candidate, result.iban);
    if (bicCheck.valid) {
      result.bic = bicCheck.normalized;
    }
  }

  if (!result.bic) {
    const bicBlacklist = ['IDENTITE', 'BANCAIRE', 'REGISTRE', 'COMMERCE', 'TITULAIRE', 'CONFORME'];
    const bicRegex = /\b([A-Z]{4}[A-Z]{2}[A-Z0-9]{2}(?:[A-Z0-9]{3})?)\b/g;
    while ((match = bicRegex.exec(text)) !== null) {
      const candidate = match[1].toUpperCase();
      if (!bicBlacklist.includes(candidate) && (!result.iban || !result.iban.includes(candidate))) {
        const bicCheck = validateSwiftBic(candidate, result.iban);
        if (bicCheck.valid) {
          result.bic = bicCheck.normalized;
          break;
        }
      }
    }
  }

  // 3. Recherche de numéro de TVA intracommunautaire (ex: FR12345678901 ou FR44 123456789)
  const vatRegex = /\b([A-Z]{2}\s*[0-9A-Z]{2}\s*[0-9]{9})\b/gi;
  while ((match = vatRegex.exec(text)) !== null) {
    const candidate = match[1].replace(/\s+/g, '').toUpperCase();
    if (!candidate.startsWith('IB') && !candidate.startsWith('BIC') && /[0-9]/.test(candidate)) {
      result.vatNumber = candidate;
      break;
    }
  }

  // Secours format général TVA européenne (2 lettres pays + 8 à 12 alphanumériques dont au moins des chiffres)
  if (!result.vatNumber) {
    const generalVatRegex = /\b([A-Z]{2}\s*[0-9A-Z]{8,12})\b/gi;
    while ((match = generalVatRegex.exec(text)) !== null) {
      const candidate = match[1].replace(/\s+/g, '').toUpperCase();
      if (!candidate.startsWith('IB') && !candidate.startsWith('BIC') && /\d{4,}/.test(candidate)) {
        result.vatNumber = candidate;
        break;
      }
    }
  }

  // 4. Recherche de numéro d'immatriculation (SIRET 14 chiffres ou SIREN 9 chiffres, avec ou sans espaces/points)
  const sirenRegex = /\b([0-9]{3}[\s.]?[0-9]{3}[\s.]?[0-9]{3}(?:[\s.]?[0-9]{5})?|[0-9]{14}|[0-9]{9})\b/g;
  while ((match = sirenRegex.exec(text)) !== null) {
    const candidate = match[1].replace(/[\s.]+/g, '');
    if ((candidate.length === 9 || candidate.length === 14) && (!result.iban || !result.iban.includes(candidate))) {
      result.registrationNumber = candidate;
      break;
    }
  }

  // 5. Recherche de formes juridiques
  const legalFormMatch = text.match(/\b(SASU?|SARL|SA|EURL|SNC|SCI|GIE|SELARL|EI|SOCIETE PAR ACTIONS SIMPLIFIEE|SOCIETE A RESPONSABILITE LIMITEE)\b/i);
  if (legalFormMatch) {
    result.legalForm = legalFormMatch[1].toUpperCase();
  }

  // 6. Recherche de banques françaises courantes
  const bankMatch = text.match(/\b(BNP PARIBAS|CREDIT AGRICOLE|SOCIETE GENERALE|LCL|BANQUE POSTALE|BPCE|BRED|CAISSE D'EPARGNE|BANQUE POPULAIRE|CIC|CREDIT MUTUEL|HSBC|BOURSORAMA|REVOLUT|QONTO)\b/i);
  if (bankMatch) {
    result.bankName = bankMatch[1].toUpperCase();
  }

  // 7. Recherche du titulaire / raison sociale (lignes situées près des mots clés)
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const matchKeyword = line.match(/(?:TITULAIRE\s*DU\s*COMPTE|TITULAIRE|BENEFICIAIRE|COMPTE\s*DE|RAISON\s*SOCIALE|DENOMINATION)\s*[:.]?\s*(.*)/i);
    if (matchKeyword) {
      let candidate = matchKeyword[1].trim();
      if (!candidate || candidate.length < 3) {
        candidate = lines[i + 1] ? cleanText(lines[i + 1]) : '';
      }
      if (candidate && !candidate.startsWith('--') && candidate.length > 2 && candidate.length < 80) {
        result.holderName = candidate;
        result.companyName = candidate;
        break;
      }
    }
  }

  // 8. Recherche de code postal et ville
  const cpMatch = text.match(/\b([0-9]{5})\s+([A-ZÀ-ÿ\s-]{2,30})\b/);
  if (cpMatch) {
    result.postalCode = cpMatch[1];
    result.city = cpMatch[2].trim();
  }

  // 9. Recherche de date
  const docDate = extractDateFromText(text);
  if (docDate) {
    result.documentDate = docDate.toISOString().slice(0, 10);
  }

  result.extractedSnippet = text.slice(0, 400).trim();
  return result;
}

/**
 * Classification du type réel par score de mots-clés (FR/EN)
 */
export function classifyDocumentType(text, expectedType, extractedEntities = {}) {
  const normalized = (text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

  const keywordSets = {
    RIB: [
      "releve d'identite bancaire", "releve didentite bancaire", "identite bancaire",
      "coordonnees bancaires", "iban", "bic", "code banque", "code guichet",
      "numero de compte", "cle rib", "titulaire du compte", "domiciliation", "bban",
      "bank identity", "bank statement", "releve bancaire"
    ],
    SWIFT: [
      "attestation swift", "swift confirmation", "bank confirmation", "bic/swift",
      "swift code", "message mt103", "swift gpi", "international bank"
    ],
    TAX_CERTIFICATE: [
      "regularite fiscale", "attestation fiscale", "impots", "direction generale des finances publiques",
      "dgfip", "situation fiscale", "tax compliance", "attestation de regularite", "certificat fiscal"
    ],
    VAT_CERTIFICATE: [
      "assujettissement a la tva", "assujettissement", "taxe sur la valeur ajoutee",
      "tva intracommunautaire", "numero d'identification a la tva", "vat certificate", "vat registration"
    ],
    COMPANY_REGISTRATION: [
      "extrait kbis", "kbis", "greffe du tribunal", "tribunal de commerce",
      "registre du commerce", "registre national des entreprises", "rne", "rcs",
      "siren", "siret", "immatriculation", "capital social", "forme juridique"
    ],
  };

  // Mots-clés clairement hors-sujet / sans rapport (ex: TP Java, cours, exercices, devoirs...)
  const irrelevantKeywords = [
    "programmation java", "tp java", "algorithme", "exercice", "devoir",
    "universite", "ecole", "cours", "compilation", "classe java", "public static void"
  ];

  let irrelevantScore = 0;
  for (const kw of irrelevantKeywords) {
    if (normalized.includes(kw)) irrelevantScore += 2;
  }

  const scores = {};
  for (const [t, kws] of Object.entries(keywordSets)) {
    let score = 0;
    for (const kw of kws) {
      if (normalized.includes(kw)) score += 2;
    }
    scores[t] = score;
  }

  if (extractedEntities.iban) {
    scores.RIB = (scores.RIB || 0) + 10;
    scores.SWIFT = (scores.SWIFT || 0) + 4;
  }
  if (extractedEntities.vatNumber) {
    scores.VAT_CERTIFICATE = (scores.VAT_CERTIFICATE || 0) + 6;
  }
  if (extractedEntities.registrationNumber) {
    scores.COMPANY_REGISTRATION = (scores.COMPANY_REGISTRATION || 0) + 6;
    scores.TAX_CERTIFICATE = (scores.TAX_CERTIFICATE || 0) + 3;
  }

  // Règle d'or : RIB sans IBAN
  if (expectedType === 'RIB') {
    if (!extractedEntities.iban || (scores.RIB < 2 && irrelevantScore > 0)) {
      return {
        typeMatch: false,
        detectedType: irrelevantScore > 0 ? 'DOCUMENT_IRRELEVANT' : 'UNKNOWN',
        expectedType: 'RIB',
        reason: "ce fichier ne ressemble pas à un RIB",
        scores,
      };
    }
  }

  if (expectedType === 'OTHER') {
    return {
      typeMatch: true,
      detectedType: 'OTHER',
      expectedType: 'OTHER',
      reason: null,
      scores,
    };
  }

  const expectedScore = scores[expectedType] || 0;
  if (irrelevantScore >= 3 && expectedScore < 2) {
    return {
      typeMatch: false,
      detectedType: 'DOCUMENT_IRRELEVANT',
      expectedType,
      reason: `ce fichier ne ressemble pas à un(e) ${expectedType}`,
      scores,
    };
  }

  return {
    typeMatch: true,
    detectedType: expectedType,
    expectedType,
    reason: null,
    scores,
  };
}

/**
 * Matrice de comparaison par type de pièce
 */
export function compareDocumentWithProfile(docType, entities, profile, classification) {
  const warnings = [];
  const blockingErrors = [];
  const fields = [];

  // 1. Type OTHER : non vérifié automatiquement
  if (docType === 'OTHER') {
    return {
      contentStatus: 'NON_VERIFIE',
      summaryMessage: 'Document non vérifié automatiquement',
      fields: [],
      warnings: [],
      blockingErrors: [],
      analyzedAt: new Date().toISOString(),
    };
  }

  // 2. Document ne ressemble pas au type attendu (ex: RIB sans IBAN ou cours Java)
  if (!classification?.typeMatch) {
    const reasonMsg = classification?.reason || "Ce document ne ressemble pas au type attendu";
    blockingErrors.push(reasonMsg);
    fields.push({
      name: 'type',
      label: 'Type de document',
      status: 'MISMATCH',
      message: reasonMsg,
    });
    return {
      contentStatus: 'NON_CONFORME',
      summaryMessage: reasonMsg,
      fields,
      warnings,
      blockingErrors,
      analyzedAt: new Date().toISOString(),
    };
  }

  // 3. Comparaison selon le type de pièce
  let contentStatus = 'CONFORME';
  let summaryMessage = 'Document conforme aux données de votre profil';

  if (docType === 'RIB') {
    // A. IBAN
    if (!profile?.iban) {
      return {
        contentStatus: 'EN_ATTENTE_DES_DONNEES',
        summaryMessage: "Renseignez l'IBAN (et le titulaire) dans Mon Profil pour vérifier cette pièce",
        fields: [{
          name: 'iban',
          label: 'IBAN bancaire',
          status: 'NON_SAISI',
          docValue: maskIban(entities.iban),
          formValue: null,
          message: "Renseignez l'IBAN dans votre profil pour vérifier cette pièce",
        }],
        warnings: [],
        blockingErrors: [],
        analyzedAt: new Date().toISOString(),
      };
    }

    if (!entities.iban) {
      const err = "Aucun IBAN détecté : ce fichier ne ressemble pas à un RIB";
      blockingErrors.push(err);
      fields.push({
        name: 'iban',
        label: 'IBAN bancaire',
        status: 'NON_LISIBLE',
        formValue: maskIban(profile.iban),
        message: err,
      });
      return {
        contentStatus: 'NON_CONFORME',
        summaryMessage: err,
        fields,
        warnings,
        blockingErrors,
        analyzedAt: new Date().toISOString(),
      };
    }

    const cleanFormIban = String(profile.iban || '').replace(/[\s-]+/g, '').toUpperCase();
    const cleanDocIban = String(entities.iban || '').replace(/[\s-]+/g, '').toUpperCase();

    if (cleanFormIban !== cleanDocIban) {
      const err = `IBAN du document (${maskIban(cleanDocIban)}) ≠ IBAN saisi (${maskIban(cleanFormIban)})`;
      blockingErrors.push(err);
      fields.push({
        name: 'iban',
        label: 'IBAN bancaire',
        status: 'MISMATCH',
        docValue: maskIban(cleanDocIban),
        formValue: maskIban(cleanFormIban),
        message: err,
      });
      return {
        contentStatus: 'NON_CONFORME',
        summaryMessage: err,
        fields,
        warnings,
        blockingErrors,
        analyzedAt: new Date().toISOString(),
      };
    }

    fields.push({
      name: 'iban',
      label: 'IBAN bancaire',
      status: 'MATCH',
      docValue: maskIban(cleanDocIban),
      formValue: maskIban(cleanFormIban),
      message: `IBAN conforme (${maskIban(cleanDocIban)})`,
    });

    // B. BIC
    if (entities.bic && profile.swift_bic) {
      const bicMatch = normalizeText(entities.bic) === normalizeText(profile.swift_bic);
      fields.push({
        name: 'bic',
        label: 'Code BIC / SWIFT',
        status: bicMatch ? 'MATCH' : 'MISMATCH',
        docValue: entities.bic,
        formValue: profile.swift_bic,
        message: bicMatch ? 'Code BIC conforme' : `BIC du document (${entities.bic}) ≠ BIC saisi (${profile.swift_bic})`,
      });
      if (!bicMatch) warnings.push(`Écart sur le code BIC (${entities.bic} vs ${profile.swift_bic}).`);
    } else if (!entities.bic && profile.swift_bic) {
      fields.push({ name: 'bic', label: 'Code BIC / SWIFT', status: 'NON_LISIBLE', message: 'BIC non lisible sur le document' });
    } else if (!profile.swift_bic) {
      fields.push({ name: 'bic', label: 'Code BIC / SWIFT', status: 'NON_SAISI', message: 'BIC non renseigné dans le profil' });
    }

    // C. Titulaire
    const expectedHolder = profile.account_holder || profile.company_name;
    if (entities.holderName && expectedHolder) {
      const sim = sorensenDice(entities.holderName, expectedHolder);
      const isMatch = sim >= 0.85;
      fields.push({
        name: 'holder',
        label: 'Titulaire du compte',
        status: isMatch ? 'MATCH' : 'MISMATCH',
        docValue: entities.holderName,
        formValue: expectedHolder,
        message: isMatch ? 'Titulaire conforme' : `Titulaire extrait (${entities.holderName}) ≠ profil (${expectedHolder})`,
      });
      if (!isMatch) warnings.push(`Le titulaire du document (${entities.holderName}) diffère du profil (${expectedHolder}).`);
    } else if (!entities.holderName && expectedHolder) {
      fields.push({ name: 'holder', label: 'Titulaire du compte', status: 'NON_LISIBLE', message: 'Titulaire non lisible sur le document' });
    }

    // D. Banque
    if (entities.bankName && profile.bank_name) {
      const simBank = sorensenDice(entities.bankName, profile.bank_name);
      const isBankMatch = simBank >= 0.7;
      fields.push({
        name: 'bank',
        label: 'Établissement bancaire',
        status: isBankMatch ? 'MATCH' : 'MISMATCH',
        docValue: entities.bankName,
        formValue: profile.bank_name,
        message: isBankMatch ? 'Banque conforme' : `Banque document (${entities.bankName}) ≠ saisie (${profile.bank_name})`,
      });
    }

    if (warnings.length > 0) {
      contentStatus = 'A_VERIFIER';
      summaryMessage = warnings[0];
    }

  } else if (docType === 'SWIFT') {
    if (!profile?.swift_bic && !profile?.iban) {
      return {
        contentStatus: 'EN_ATTENTE_DES_DONNEES',
        summaryMessage: "Renseignez le code SWIFT/BIC dans Mon Profil pour vérifier cette pièce",
        fields: [],
        warnings: [],
        blockingErrors: [],
        analyzedAt: new Date().toISOString(),
      };
    }

    if (entities.bic && profile?.swift_bic) {
      const bicMatch = normalizeText(entities.bic) === normalizeText(profile.swift_bic);
      fields.push({
        name: 'bic',
        label: 'Code SWIFT / BIC',
        status: bicMatch ? 'MATCH' : 'MISMATCH',
        docValue: entities.bic,
        formValue: profile.swift_bic,
        message: bicMatch ? 'BIC conforme' : `BIC document (${entities.bic}) ≠ saisi (${profile.swift_bic})`,
      });
      if (!bicMatch) warnings.push('Code BIC différent du profil.');
    }

    if (warnings.length > 0) {
      contentStatus = 'A_VERIFIER';
      summaryMessage = warnings[0];
    }

  } else if (docType === 'TAX_CERTIFICATE') {
    if (!profile?.company_name && !profile?.registration_number) {
      return {
        contentStatus: 'EN_ATTENTE_DES_DONNEES',
        summaryMessage: "Renseignez vos informations d'entreprise dans Mon Profil pour vérifier cette pièce",
        fields: [],
        warnings: [],
        blockingErrors: [],
        analyzedAt: new Date().toISOString(),
      };
    }

    if (entities.companyName && profile?.company_name) {
      const sim = sorensenDice(entities.companyName, profile.company_name);
      const isMatch = sim >= 0.85;
      fields.push({
        name: 'company_name',
        label: 'Raison sociale',
        status: isMatch ? 'MATCH' : 'MISMATCH',
        docValue: entities.companyName,
        formValue: profile.company_name,
        message: isMatch ? 'Raison sociale conforme' : `Raison sociale document (${entities.companyName}) ≠ saisie (${profile.company_name})`,
      });
      if (!isMatch) warnings.push('Raison sociale différente sur l\'attestation fiscale.');
    }

    if (entities.documentDate) {
      const isOld = isDateOlderThanThreeMonths(new Date(entities.documentDate));
      if (isOld) {
        warnings.push('Attestation fiscale émise il y a plus de 3 mois : un document récent est recommandé.');
        fields.push({
          name: 'date',
          label: 'Date d\'émission',
          status: 'MISMATCH',
          docValue: entities.documentDate,
          message: 'Attestation émise il y a plus de 3 mois',
        });
      }
    }

    if (warnings.length > 0) {
      contentStatus = 'A_VERIFIER';
      summaryMessage = warnings[0];
    }

  } else if (docType === 'VAT_CERTIFICATE') {
    if (!profile?.vat_number) {
      return {
        contentStatus: 'EN_ATTENTE_DES_DONNEES',
        summaryMessage: "Renseignez le numéro de TVA dans Mon Profil pour vérifier cette pièce",
        fields: [],
        warnings: [],
        blockingErrors: [],
        analyzedAt: new Date().toISOString(),
      };
    }

    if (entities.vatNumber && profile?.vat_number) {
      const vatMatch = normalizeText(entities.vatNumber) === normalizeText(profile.vat_number);
      fields.push({
        name: 'vat_number',
        label: 'Numéro de TVA intracommunautaire',
        status: vatMatch ? 'MATCH' : 'MISMATCH',
        docValue: entities.vatNumber,
        formValue: profile.vat_number,
        message: vatMatch ? 'Numéro de TVA conforme' : `Numéro TVA document (${entities.vatNumber}) ≠ saisi (${profile.vat_number})`,
      });
      if (!vatMatch) warnings.push('Numéro de TVA différent sur l\'attestation.');
    }

    if (warnings.length > 0) {
      contentStatus = 'A_VERIFIER';
      summaryMessage = warnings[0];
    }

  } else if (docType === 'COMPANY_REGISTRATION') {
    if (!profile?.company_name && !profile?.registration_number) {
      return {
        contentStatus: 'EN_ATTENTE_DES_DONNEES',
        summaryMessage: "Renseignez la raison sociale et l'immatriculation dans Mon Profil pour vérifier cette pièce",
        fields: [],
        warnings: [],
        blockingErrors: [],
        analyzedAt: new Date().toISOString(),
      };
    }

    if (entities.companyName && profile?.company_name) {
      const sim = sorensenDice(entities.companyName, profile.company_name);
      const isMatch = sim >= 0.85;
      fields.push({
        name: 'company_name',
        label: 'Raison sociale',
        status: isMatch ? 'MATCH' : 'MISMATCH',
        docValue: entities.companyName,
        formValue: profile.company_name,
        message: isMatch ? 'Raison sociale conforme' : `Raison sociale du Kbis (${entities.companyName}) différente de celle saisie (${profile.company_name})`,
      });
      if (!isMatch) warnings.push('Raison sociale du Kbis différente de celle saisie.');
    }

    if (entities.registrationNumber && profile?.registration_number) {
      const sDoc = normalizeText(entities.registrationNumber);
      const sForm = normalizeText(profile.registration_number);
      // Correspondance SIREN 9 chiffres ou SIRET
      const matchSiren = sDoc.slice(0, 9) === sForm.slice(0, 9);
      fields.push({
        name: 'registration_number',
        label: 'Numéro SIREN / SIRET',
        status: matchSiren ? 'MATCH' : 'MISMATCH',
        docValue: entities.registrationNumber,
        formValue: profile.registration_number,
        message: matchSiren ? 'Immatriculation conforme' : `Numéro immatriculation (${entities.registrationNumber}) ≠ saisi (${profile.registration_number})`,
      });
      if (!matchSiren) warnings.push('Numéro d\'immatriculation différent sur le Kbis.');
    }

    if (entities.documentDate) {
      const isOld = isDateOlderThanThreeMonths(new Date(entities.documentDate));
      if (isOld) {
        warnings.push('Extrait Kbis datant de plus de 3 mois : un extrait récent est recommandé.');
        fields.push({
          name: 'date',
          label: 'Date de délivrance',
          status: 'MISMATCH',
          docValue: entities.documentDate,
          message: 'Extrait datant de plus de 3 mois',
        });
      }
    }

    if (warnings.length > 0) {
      contentStatus = 'A_VERIFIER';
      summaryMessage = warnings[0];
    }
  }

  return {
    contentStatus,
    summaryMessage,
    fields,
    warnings,
    blockingErrors,
    analyzedAt: new Date().toISOString(),
  };
}

/**
 * Empreinte des champs comparés pour éviter les réévaluations redondantes (Point 4)
 */
export function getComparedFingerprint(type, profile) {
  if (!profile) return 'EMPTY';
  const clean = (val) => String(val || '').replace(/[\s-]+/g, '').toUpperCase();
  if (type === 'RIB') {
    return `RIB:${clean(profile.iban)}:${clean(profile.swift_bic)}:${clean(profile.account_holder)}:${clean(profile.company_name)}:${clean(profile.bank_name)}`;
  }
  if (type === 'SWIFT') {
    return `SWIFT:${clean(profile.swift_bic)}:${clean(profile.iban)}:${clean(profile.account_holder)}`;
  }
  if (type === 'TAX_CERTIFICATE') {
    return `TAX:${clean(profile.company_name)}:${clean(profile.registration_number)}`;
  }
  if (type === 'VAT_CERTIFICATE') {
    return `VAT:${clean(profile.vat_number)}:${clean(profile.company_name)}`;
  }
  if (type === 'COMPANY_REGISTRATION') {
    return `KBIS:${clean(profile.company_name)}:${clean(profile.registration_number)}`;
  }
  return 'OTHER';
}

/**
 * Tâche asynchrone d'analyse d'un document (texte PDF ou OCR Image)
 */
export async function analyzeDocumentAsync(docId, filePath, docType, mimeType) {
  try {
    const doc = await getDocumentById(docId);
    if (!doc) return;

    const profile = await getVendorProfile(doc.vendor_request_id);

    if (!fs.existsSync(filePath)) {
      await updateDocStatus(docId, {
        formatStatus: 'KO',
        contentStatus: 'NON_CONFORME',
        ocrStatus: 'ERROR',
        ocrError: 'Fichier physique introuvable sur le disque',
        contentDetails: {
          summaryMessage: 'Fichier physique introuvable sur le disque',
          fields: [],
          warnings: [],
          blockingErrors: ['Fichier physique introuvable'],
        },
      });
      return;
    }

    const buffer = fs.readFileSync(filePath);
    let extractedText = '';

    // A. Extraction directe pour les PDF
    if (mimeType === 'application/pdf' || filePath.toLowerCase().endsWith('.pdf')) {
      try {
        const parser = new PDFParse({ data: buffer });
        const result = await parser.getText();
        extractedText = result.text || '';
      } catch (_pdfErr) {
        // PDF scanné ou protégé
      }
    }

    // B. OCR via Tesseract.js pour images ou PDF scannés (< 50 caractères) avec timeout 20s
    if (!extractedText || extractedText.trim().length < 50) {
      if (mimeType.startsWith('image/') || filePath.match(/\.(png|jpe?g|bmp|webp)$/i)) {
        try {
          const ocrPromise = (async () => {
            const worker = await createWorker('fra+eng', 1, {
              errorHandler: () => { },
            });
            const ret = await worker.recognize(buffer);
            await worker.terminate();
            return ret.data.text || '';
          })();

          const timeoutPromise = new Promise((_, reject) =>
            setTimeout(() => reject(new Error('OCR_TIMEOUT')), 20000)
          );

          extractedText = await Promise.race([ocrPromise, timeoutPromise]);
        } catch (_ocrErr) {
          extractedText = '';
        }
      }
    }

    // C. Si aucune extraction possible (< 5 caractères)
    if (!extractedText || extractedText.trim().length < 5) {
      const summaryMsg = "Texte illisible (document manuscrit ou scan de mauvaise qualité) : vérification manuelle par l'agent";
      const details = {
        detectedType: 'UNKNOWN',
        expectedType: docType,
        typeMatch: false,
        summaryMessage: summaryMsg,
        fields: [{
          name: 'ocr',
          label: 'Extraction de texte',
          status: 'NON_LISIBLE',
          message: summaryMsg,
        }],
        warnings: [summaryMsg],
        blockingErrors: [],
        analyzedAt: new Date().toISOString(),
      };

      await updateDocStatus(docId, {
        formatStatus: 'OK',
        contentStatus: 'A_VERIFIER',
        contentDetails: details,
        extractedData: null,
        ocrStatus: 'UNVERIFIABLE',
        ocrError: summaryMsg,
      });

      const [reqRows] = await pool.query(
        'SELECT vendor_user_id, project_id FROM vendorrequest WHERE id = ?',
        [doc.vendor_request_id]
      );
      const vendorUserId = reqRows[0]?.vendor_user_id || doc.uploaded_by;
      const targetRooms = [];
      if (vendorUserId) targetRooms.push(`user:${vendorUserId}`);
      targetRooms.push('role:agent', 'role:manager');

      const fallbackPayload = {
        documentId: docId,
        requestId: doc.vendor_request_id,
        format_status: 'OK',
        content_status: 'A_VERIFIER',
        summaryMessage: summaryMsg,
        fields: details.fields,
        warnings: details.warnings,
        blockingErrors: details.blockingErrors,
        analyzedAt: details.analyzedAt,
      };

      emitToRooms(targetRooms, 'document:analysis_updated', fallbackPayload);
      emitToRooms(targetRooms, 'document:analyzed', fallbackPayload);
      emitToRooms(['role:manager', 'manager'], 'manager:document_analysis_updated', fallbackPayload);
      return;
    }

    // D. Extraction des entités & Classification
    const fields = extractFieldsFromText(extractedText);
    const classification = classifyDocumentType(extractedText, docType, fields);

    // E. Matrice de comparaison avec le profil
    const comparison = compareDocumentWithProfile(docType, fields, profile, classification);
    comparison._compared_fingerprint = getComparedFingerprint(docType, profile);

    const ocrStatus = comparison.contentStatus === 'CONFORME'
      ? 'OK'
      : comparison.contentStatus === 'NON_CONFORME'
        ? 'ERROR'
        : 'UNVERIFIABLE';

    await updateDocStatus(docId, {
      formatStatus: 'OK',
      contentStatus: comparison.contentStatus,
      contentDetails: comparison,
      extractedData: fields,
      ocrStatus,
      ocrError: comparison.summaryMessage,
    });

    // Journalisation d'audit (sans texte intégral ni IBAN en clair)
    await createAuditLog({
      action: 'DOCUMENT_ANALYZED',
      performedBy: doc.uploaded_by,
      vendorRequestId: doc.vendor_request_id,
      newData: {
        documentId: docId,
        type: docType,
        formatStatus: 'OK',
        contentStatus: comparison.contentStatus,
        summary: comparison.summaryMessage,
      },
    });

    // Salles cibles : Fournisseur propriétaire, projet, rôles internes autorisés
    const [reqRows] = await pool.query(
      'SELECT vendor_user_id, project_id FROM vendorrequest WHERE id = ?',
      [doc.vendor_request_id]
    );
    const vendorUserId = reqRows[0]?.vendor_user_id || doc.uploaded_by;
    const projectId = reqRows[0]?.project_id;
    const targetRooms = [];
    if (vendorUserId) targetRooms.push(`user:${vendorUserId}`);
    if (projectId) targetRooms.push(`project:${projectId}`);
    targetRooms.push('role:agent', 'role:manager');

    const analysisPayload = {
      documentId: docId,
      requestId: doc.vendor_request_id,
      format_status: 'OK',
      content_status: comparison.contentStatus,
      summaryMessage: comparison.summaryMessage,
      fields: comparison.fields,
      warnings: comparison.warnings,
      blockingErrors: comparison.blockingErrors,
      analyzedAt: comparison.analyzedAt,
    };

    // Notification en temps réel (Point 4)
    emitToRooms(targetRooms, 'document:analysis_updated', analysisPayload);
    emitToRooms(targetRooms, 'document:analyzed', analysisPayload);
    emitToRooms(['role:manager', 'manager'], 'manager:document_analysis_updated', analysisPayload);
    emitToRooms(['role:manager', 'manager'], 'manager:document_analysis_updated', analysisPayload);
  } catch (err) {
    await updateDocStatus(docId, {
      formatStatus: 'OK',
      contentStatus: 'A_VERIFIER',
      ocrStatus: 'UNVERIFIABLE',
      ocrError: `Erreur d'analyse : ${err.message}`,
      contentDetails: {
        summaryMessage: `Erreur d'analyse : ${err.message}`,
        fields: [],
        warnings: [`Erreur d'analyse : ${err.message}`],
        blockingErrors: [],
      },
    });
  }
}

/**
 * Réévaluation de toutes les pièces déjà déposées lors de la mise à jour du profil (Point 4)
 */
export async function reEvaluateDocumentsForRequest(requestId, updatedProfile, runner = pool, userId = null) {
  const [docs] = await runner.query(
    'SELECT * FROM documents WHERE vendor_request_id = ? AND is_current = TRUE',
    [requestId]
  );

  const [reqRows] = await runner.query(
    'SELECT vendor_user_id, project_id FROM vendorrequest WHERE id = ?',
    [requestId]
  );
  const vendorUserId = reqRows[0]?.vendor_user_id;
  const projectId = reqRows[0]?.project_id;
  const targetRooms = [];
  if (vendorUserId) targetRooms.push(`user:${vendorUserId}`);
  if (projectId) targetRooms.push(`project:${projectId}`);
  targetRooms.push('role:agent', 'role:manager');

  let reevaluatedCount = 0;
  const results = [];

  for (const doc of docs) {
    let entities = doc.extracted_data;
    if (typeof entities === 'string') {
      try {
        entities = JSON.parse(entities);
      } catch (_e) {
        entities = null;
      }
    }

    if (!entities) continue;

    const currentFingerprint = getComparedFingerprint(doc.type, updatedProfile);
    let existingDetails = doc.content_details;
    if (typeof existingDetails === 'string') {
      try {
        existingDetails = JSON.parse(existingDetails);
      } catch (_e) {
        existingDetails = null;
      }
    }

    // Évite les analyses inutiles si ni le fichier ni les champs comparés n'ont changé (Point 4)
    if (existingDetails?._compared_fingerprint && existingDetails._compared_fingerprint === currentFingerprint) {
      continue;
    }

    const classification = classifyDocumentType(entities.extractedSnippet || '', doc.type, entities);
    const comparison = compareDocumentWithProfile(doc.type, entities, updatedProfile, classification);
    comparison._compared_fingerprint = currentFingerprint;

    const ocrStatus = comparison.contentStatus === 'CONFORME'
      ? 'OK'
      : comparison.contentStatus === 'NON_CONFORME'
        ? 'ERROR'
        : 'UNVERIFIABLE';

    await updateDocStatus(
      doc.id,
      {
        formatStatus: 'OK',
        contentStatus: comparison.contentStatus,
        contentDetails: comparison,
        extractedData: entities,
        ocrStatus,
        ocrError: comparison.summaryMessage,
      },
      runner
    );

    reevaluatedCount++;
    results.push({
      docId: doc.id,
      type: doc.type,
      newContentStatus: comparison.contentStatus,
    });

    const analysisPayload = {
      documentId: doc.id,
      requestId,
      format_status: 'OK',
      content_status: comparison.contentStatus,
      summaryMessage: comparison.summaryMessage,
      fields: comparison.fields,
      warnings: comparison.warnings,
      blockingErrors: comparison.blockingErrors,
      analyzedAt: comparison.analyzedAt,
    };

    emitToRooms(targetRooms, 'document:analysis_updated', analysisPayload);
    emitToRooms(targetRooms, 'document:analyzed', analysisPayload);
    emitToRooms(['role:manager', 'manager'], 'manager:document_analysis_updated', analysisPayload);
  }

  if (reevaluatedCount > 0) {
    await createAuditLog({
      action: 'DOCUMENTS_REEVALUATED',
      performedBy: userId,
      vendorRequestId: requestId,
      newData: {
        count: reevaluatedCount,
        documents: results,
      },
    }, runner);
  }

  return results;
}

async function updateDocStatus(docId, { formatStatus, contentStatus, contentDetails, extractedData, ocrStatus, ocrError }, runner = pool) {
  await runner.query(
    `UPDATE documents SET
       format_status = COALESCE(?, format_status),
       content_status = COALESCE(?, content_status),
       content_details = ?,
       extracted_data = ?,
       ocr_status = COALESCE(?, ocr_status),
       ocr_error = ?,
       analyzed_at = NOW()
     WHERE id = ?`,
    [
      formatStatus || 'OK',
      contentStatus || 'EN_ANALYSE',
      contentDetails ? JSON.stringify(contentDetails) : null,
      extractedData ? JSON.stringify(extractedData) : null,
      ocrStatus || 'OK',
      ocrError || null,
      docId,
    ]
  );
}

/**
 * Compare les informations saisies dans le formulaire avec les pièces déposées
 * Rétrocompatible avec les tests existants et enrichi avec le nouveau content_status
 */
export function evaluateConsistency(profile, documents = []) {
  const checks = [];
  const blockingErrors = [];
  const warnings = [];

  const currentDocs = (documents || []).filter((d) => d.is_current);
  const ribDoc = currentDocs.find((d) => d.type === 'RIB');

  const getExtracted = (doc) => {
    if (!doc || !doc.extracted_data) return null;
    if (typeof doc.extracted_data === 'string') {
      try {
        return JSON.parse(doc.extracted_data);
      } catch (_e) {
        return null;
      }
    }
    return doc.extracted_data;
  };

  const ribExtracted = getExtracted(ribDoc);

  // 1. Contrôle IBAN formulaire vs RIB déposé
  if (!ribDoc) {
    checks.push({
      id: 'iban_rib_match',
      label: 'Concordance IBAN formulaire / RIB',
      status: 'ERROR',
      isBlocking: true,
      message: "Relevé d'Identité Bancaire (RIB) obligatoire manquant.",
    });
    blockingErrors.push("Relevé d'Identité Bancaire (RIB) manquant.");
  } else if (ribDoc.content_status === 'NON_CONFORME') {
    // Si le RIB a été marqué NON_CONFORME (ex: ne ressemble pas à un RIB ou IBAN différent)
    const errorMsg = ribDoc.ocr_error || "Ce fichier ne ressemble pas à un RIB ou l'IBAN ne correspond pas.";
    checks.push({
      id: 'iban_rib_match',
      label: 'Concordance IBAN formulaire / RIB',
      status: 'ERROR',
      isBlocking: true,
      message: errorMsg,
      extractedValue: ribExtracted?.iban ? maskIban(ribExtracted.iban) : null,
      formValue: profile?.iban ? maskIban(profile.iban) : null,
    });
    blockingErrors.push(errorMsg);
  } else if (ribExtracted?.iban && profile?.iban) {
    const cleanFormIban = String(profile.iban).replace(/\s+/g, '').toUpperCase();
    const cleanDocIban = String(ribExtracted.iban).replace(/\s+/g, '').toUpperCase();

    if (cleanFormIban === cleanDocIban) {
      checks.push({
        id: 'iban_rib_match',
        label: 'Concordance IBAN formulaire / RIB',
        status: 'OK',
        isBlocking: false,
        message: "L'IBAN saisi correspond parfaitement à l'IBAN extrait du RIB.",
        extractedValue: maskIban(cleanDocIban),
        formValue: maskIban(cleanFormIban),
      });
    } else {
      checks.push({
        id: 'iban_rib_match',
        label: 'Concordance IBAN formulaire / RIB',
        status: 'ERROR',
        isBlocking: true,
        message: `L'IBAN saisi (${maskIban(cleanFormIban)}) est différent de l'IBAN extrait du RIB déposé (${maskIban(cleanDocIban)}). La soumission est bloquée.`,
        extractedValue: maskIban(cleanDocIban),
        formValue: maskIban(cleanFormIban),
      });
      blockingErrors.push(`L'IBAN saisi ne correspond pas à l'IBAN figurant sur votre document RIB (${maskIban(cleanDocIban)}).`);
    }
  } else if (ribDoc.ocr_status === 'UNVERIFIABLE' || !ribExtracted?.iban) {
    checks.push({
      id: 'iban_rib_match',
      label: 'Concordance IBAN formulaire / RIB',
      status: 'UNVERIFIABLE',
      isBlocking: false,
      message: "L'IBAN n'a pas pu être extrait automatiquement du fichier RIB (document scanné ou image). Un contrôle manuel sera effectué par l'Agent Master Data.",
    });
  } else {
    checks.push({
      id: 'iban_rib_match',
      label: 'Concordance IBAN formulaire / RIB',
      status: 'OK',
      isBlocking: false,
      message: 'Pièce RIB déposée.',
    });
  }

  // 2. Contrôle de cohérence pays BIC / IBAN
  if (profile?.iban && profile?.swift_bic) {
    const cleanIban = String(profile.iban).replace(/\s+/g, '').toUpperCase();
    const cleanBic = String(profile.swift_bic).replace(/\s+/g, '').toUpperCase();

    if (cleanIban.length >= 2 && cleanBic.length >= 6) {
      const ibanCountry = cleanIban.substring(0, 2);
      const bicCountry = cleanBic.substring(4, 6);

      if (ibanCountry !== bicCountry) {
        checks.push({
          id: 'bic_country_match',
          label: 'Cohérence géographique BIC / Pays IBAN',
          status: 'ERROR',
          isBlocking: true,
          message: `Incohérence : le pays du code BIC (${bicCountry}) ne correspond pas au pays de domiciliation de l'IBAN (${ibanCountry}).`,
        });
        blockingErrors.push(`Le pays du code BIC (${bicCountry}) ne correspond pas au pays de l'IBAN (${ibanCountry}).`);
      } else {
        checks.push({
          id: 'bic_country_match',
          label: 'Cohérence géographique BIC / Pays IBAN',
          status: 'OK',
          isBlocking: false,
          message: `Code SWIFT / BIC (${bicCountry}) cohérent avec le pays de l'IBAN (${ibanCountry}).`,
        });
      }
    }
  }

  // 3. Contrôle de la TVA intracommunautaire (WARNING si incohérence)
  let foundVat = null;
  for (const doc of currentDocs) {
    const ext = getExtracted(doc);
    if (ext?.vatNumber) {
      foundVat = ext.vatNumber;
      break;
    }
  }

  if (foundVat && profile?.vat_number) {
    const cleanFormVat = String(profile.vat_number).replace(/\s+/g, '').toUpperCase();
    const cleanDocVat = String(foundVat).replace(/\s+/g, '').toUpperCase();
    if (cleanFormVat === cleanDocVat) {
      checks.push({
        id: 'vat_match',
        label: 'Numéro de TVA intracommunautaire',
        status: 'OK',
        isBlocking: false,
        message: 'Le numéro de TVA correspond au document justificatif.',
      });
    } else {
      checks.push({
        id: 'vat_match',
        label: 'Numéro de TVA intracommunautaire',
        status: 'WARNING',
        isBlocking: false,
        message: `Écart détecté : TVA saisie (${cleanFormVat}) vs TVA document (${cleanDocVat}).`,
      });
      warnings.push(`Écart sur le numéro de TVA (${cleanFormVat} vs ${cleanDocVat}).`);
    }
  }

  // 4. Titulaire de compte bancaire vs Raison sociale
  if (profile?.account_holder && profile?.company_name) {
    const holder = profile.account_holder.trim().toUpperCase();
    const company = profile.company_name.trim().toUpperCase();
    if (holder === company || holder.includes(company) || company.includes(holder)) {
      checks.push({
        id: 'holder_company_match',
        label: 'Concordance Titulaire / Raison Sociale',
        status: 'OK',
        isBlocking: false,
        message: "Le titulaire du compte correspond à la raison sociale de l'entreprise.",
      });
    } else {
      checks.push({
        id: 'holder_company_match',
        label: 'Concordance Titulaire / Raison Sociale',
        status: 'WARNING',
        isBlocking: false,
        message: `Le titulaire (${profile.account_holder}) est distinct de la raison sociale (${profile.company_name}).`,
      });
      warnings.push(`Le titulaire du compte (${profile.account_holder}) diffère de la raison sociale (${profile.company_name}).`);
    }
  }

  const canSubmit = blockingErrors.length === 0;

  return {
    canSubmit,
    blockingErrors,
    warnings,
    checks,
    notice: "Analyse documentaire réalisée par règles d'extraction et reconnaissance de texte (OCR sans IA).",
  };
}
