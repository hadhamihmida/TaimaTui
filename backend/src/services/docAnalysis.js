import fs from 'node:fs';
import path from 'node:path';
import { PDFParse } from 'pdf-parse';
import { createWorker } from 'tesseract.js';
import { pool, getDocumentById } from '../db/mysql.js';
import { validateIban, validateSwiftBic, maskIban } from '../utils/validators.js';
import { emitToRooms } from '../realtime.js';

/**
 * Nettoie une chaîne de caractères pour la recherche
 */
function cleanText(str) {
  if (!str) return '';
  return str.replace(/[\r\n\t]+/g, ' ').trim();
}

/**
 * Extraction par expressions régulières et règles métier
 */
function extractFieldsFromText(text) {
  const result = {
    iban: null,
    bic: null,
    vatNumber: null,
    registrationNumber: null,
    holderName: null,
    extractedSnippet: null,
  };

  if (!text || typeof text !== 'string') return result;

  // 1. Recherche d'IBAN (ex: FR76..., BE68..., DE89...) avec contrôle Modulo 97
  const ibanRegex = /\b([A-Z]{2}[0-9]{2}[\sA-Z0-9]{11,35})\b/gi;
  let match;
  while ((match = ibanRegex.exec(text)) !== null) {
    const candidate = match[1].replace(/\s+/g, '').toUpperCase();
    if (candidate.length >= 15 && candidate.length <= 34) {
      const ibanValidation = validateIban(candidate);
      if (ibanValidation.valid) {
        result.iban = ibanValidation.normalized;
        break; // Premier IBAN valide retenu
      }
    }
  }

  // 2. Recherche de code BIC / SWIFT (8 ou 11 caractères)
  const bicRegex = /\b([A-Z]{4}[A-Z]{2}[A-Z0-9]{2}(?:[A-Z0-9]{3})?)\b/g;
  while ((match = bicRegex.exec(text)) !== null) {
    const candidate = match[1].toUpperCase();
    if (!result.iban || !result.iban.includes(candidate)) {
      const bicCheck = validateSwiftBic(candidate, result.iban);
      if (bicCheck.valid) {
        result.bic = bicCheck.normalized;
        break;
      }
    }
  }

  // 3. Recherche de numéro de TVA intracommunautaire (ex: FR12345678901)
  const vatRegex = /\b([A-Z]{2}[\s]?[0-9A-Z]{8,12})\b/gi;
  while ((match = vatRegex.exec(text)) !== null) {
    const candidate = match[1].replace(/\s+/g, '').toUpperCase();
    if (!candidate.startsWith('IB') && !candidate.startsWith('BIC')) {
      result.vatNumber = candidate;
      break;
    }
  }

  // 4. Recherche de numéro d'immatriculation (SIRET 14 chiffres ou SIREN 9 chiffres)
  const sirenRegex = /\b([0-9]{9}|[0-9]{14})\b/g;
  while ((match = sirenRegex.exec(text)) !== null) {
    // Évite de confondre avec des chiffres d'un IBAN
    if (!result.iban || !result.iban.includes(match[1])) {
      result.registrationNumber = match[1];
      break;
    }
  }

  // 5. Recherche du titulaire / raison sociale (lignes situées près des mots clés)
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].toUpperCase();
    if (
      line.includes('TITULAIRE') ||
      line.includes('BENEFICIAIRE') ||
      line.includes('COMPTE DE') ||
      line.includes('RAISON SOCIALE') ||
      line.includes('DOMICILIATION')
    ) {
      const candidateLine = cleanText(lines[i + 1] || lines[i]);
      if (candidateLine && candidateLine.length > 3 && candidateLine.length < 80) {
        result.holderName = candidateLine.replace(/^(TITULAIRE\s*:?|BENEFICIAIRE\s*:?)/i, '').trim();
        break;
      }
    }
  }

  result.extractedSnippet = text.slice(0, 300).trim();
  return result;
}

/**
 * Tâche asynchrone d'analyse d'un document (texte PDF ou OCR Image)
 */
export async function analyzeDocumentAsync(docId, filePath, docType, mimeType) {
  try {
    if (!fs.existsSync(filePath)) {
      await updateDocOcrStatus(docId, 'UNVERIFIABLE', 'Fichier introuvable sur le disque', null);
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
        // Le PDF est peut-être scanné ou protégé
      }
    }

    // B. OCR via Tesseract.js pour images ou PDF scannés sans flux texte
    if (!extractedText || extractedText.trim().length < 20) {
      if (mimeType.startsWith('image/') || filePath.match(/\.(png|jpe?g|bmp|webp)$/i)) {
        try {
          const worker = await createWorker('fra+eng', 1, {
            errorHandler: () => {},
          });
          const ret = await worker.recognize(buffer);
          extractedText = ret.data.text || '';
          await worker.terminate();
        } catch (ocrErr) {
          // Erreur d'exécution OCR
          extractedText = '';
        }
      }
    }

    // C. Si aucune extraction possible
    if (!extractedText || extractedText.trim().length < 5) {
      await updateDocOcrStatus(
        docId,
        'UNVERIFIABLE',
        'Reconnaissance automatique impossible : document scanné ou image illisible. Un examen visuel sera réalisé par l\'Agent.',
        null
      );
      return;
    }

    // D. Extraction des données financières et légales par règles
    const fields = extractFieldsFromText(extractedText);

    let ocrStatus = 'OK';
    let ocrError = null;

    if (docType === 'RIB') {
      if (fields.iban) {
        ocrStatus = 'OK';
      } else {
        ocrStatus = 'UNVERIFIABLE';
        ocrError = 'Aucun IBAN valide n\'a pu être extrait automatiquement de ce document.';
      }
    } else {
      if (fields.vatNumber || fields.registrationNumber || fields.holderName || fields.bic) {
        ocrStatus = 'OK';
      } else {
        ocrStatus = 'UNVERIFIABLE';
        ocrError = 'Données textuelles non indexées.';
      }
    }

    await updateDocOcrStatus(docId, ocrStatus, ocrError, fields);

    // Notification en temps réel
    const doc = await getDocumentById(docId);
    if (doc) {
      emitToRooms(
        [`user:${doc.vendor_request_id}`, 'role:agent', 'role:manager'],
        'document:analyzed',
        {
          action: 'DOCUMENT_ANALYZED',
          requestId: doc.vendor_request_id,
          docId,
          version: ocrStatus,
        }
      );
    }
  } catch (err) {
    await updateDocOcrStatus(docId, 'UNVERIFIABLE', `Erreur d'analyse : ${err.message}`, null);
  }
}

async function updateDocOcrStatus(docId, status, error, data) {
  await pool.query(
    `UPDATE documents SET
       ocr_status = ?,
       ocr_error = ?,
       extracted_data = ?,
       analyzed_at = NOW()
     WHERE id = ?`,
    [status, error, data ? JSON.stringify(data) : null, docId]
  );
}

/**
 * Compare les informations saisies dans le formulaire avec les pièces déposées
 *
 * RÈGLES DE VALIDATION (Pillar D) :
 * - IBAN formulaire != IBAN RIB extrait : ERROR (Bloquant soumission)
 * - BIC et pays IBAN incohérents : ERROR (Bloquant)
 * - TVA, titulaire, raison sociale ou immatriculation différents : WARNING (Non bloquant)
 * - Pièce illisible : UNVERIFIABLE (Non bloquant, signalé à l'agent, pas de faux OK)
 */
export function evaluateConsistency(profile, documents = []) {
  const checks = [];
  const blockingErrors = [];
  const warnings = [];

  const currentDocs = (documents || []).filter((d) => d.is_current);
  const ribDoc = currentDocs.find((d) => d.type === 'RIB');

  // Parse extracted data si nécessaire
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
      message: 'Relevé d\'Identité Bancaire (RIB) obligatoire manquant.',
    });
    blockingErrors.push('Relevé d\'Identité Bancaire (RIB) manquant.');
  } else if (ribExtracted?.iban && profile?.iban) {
    const cleanFormIban = String(profile.iban).replace(/\s+/g, '').toUpperCase();
    const cleanDocIban = String(ribExtracted.iban).replace(/\s+/g, '').toUpperCase();

    if (cleanFormIban === cleanDocIban) {
      checks.push({
        id: 'iban_rib_match',
        label: 'Concordance IBAN formulaire / RIB',
        status: 'OK',
        isBlocking: false,
        message: 'L\'IBAN saisi correspond parfaitement à l\'IBAN extrait du RIB.',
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
      message: 'L\'IBAN n\'a pas pu être extrait automatiquement du fichier RIB (document scanné ou image). Un contrôle manuel sera effectué par l\'Agent Master Data.',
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
        message: 'Le titulaire du compte correspond à la raison sociale de l\'entreprise.',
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
    notice: 'Analyse documentaire réalisée par règles d\'extraction et reconnaissance de texte (OCR sans IA).',
  };
}
