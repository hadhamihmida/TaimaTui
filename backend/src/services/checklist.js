import { validateIban, validateSwiftBic, validateVat, maskIban } from '../utils/validators.js';
import { calculateSimilarity, normalizeCompanyName } from '../utils/similarity.js';
import { pool } from '../db/mysql.js';

/**
 * Calcule la liste des champs de profil manquants :
 * pays, forme juridique, n° d'immatriculation, adresse, code postal, ville, contact.
 */
export function getMissingProfileFields(profile) {
  const missing = [];
  if (!profile?.country || !String(profile.country).trim()) {
    missing.push('country');
  }
  if (!profile?.legal_form || !String(profile.legal_form).trim()) {
    missing.push('legal_form');
  }
  if (!profile?.registration_number || !String(profile.registration_number).trim()) {
    missing.push('registration_number');
  }
  if (!profile?.address_line || !String(profile.address_line).trim()) {
    missing.push('address_line');
  }
  if (!profile?.postal_code || !String(profile.postal_code).trim()) {
    missing.push('postal_code');
  }
  if (!profile?.city || !String(profile.city).trim()) {
    missing.push('city');
  }
  const hasContact = Boolean(
    (profile?.contact_first_name && String(profile.contact_first_name).trim()) ||
    (profile?.contact_last_name && String(profile.contact_last_name).trim()) ||
    (profile?.contact_email && String(profile.contact_email).trim())
  );
  if (!hasContact) {
    missing.push('contact');
  }
  return missing;
}

export async function computeChecklist(request, profile, documents = []) {
  const items = [];

  // 1. Contrôle IBAN & Cohérence BIC
  const iban = profile?.iban;
  const bic = profile?.swift_bic;
  if (!iban) {
    items.push({
      id: 'iban_check',
      label: 'Validité de l\'IBAN',
      status: 'ERROR',
      message: 'Aucun IBAN renseigné.',
    });
  } else {
    const ibanVal = validateIban(iban);
    if (!ibanVal.valid) {
      items.push({
        id: 'iban_check',
        label: 'Validité de l\'IBAN (Modulo 97)',
        status: 'ERROR',
        message: ibanVal.message || 'IBAN invalide.',
      });
    } else {
      const bicVal = validateSwiftBic(bic, iban);
      if (!bicVal.valid) {
        items.push({
          id: 'iban_check',
          label: 'Cohérence IBAN et Code BIC',
          status: 'WARNING',
          message: bicVal.message || 'Incohérence entre l\'IBAN et le code pays du BIC.',
        });
      } else {
        items.push({
          id: 'iban_check',
          label: 'Validité IBAN & Cohérence BIC',
          status: 'OK',
          message: 'IBAN valide (Modulo 97) et cohérent avec le code pays du BIC.',
        });
      }
    }
  }

  // 2. Contrôle TVA intracommunautaire
  const vatNumber = profile?.vat_number;
  if (!vatNumber) {
    items.push({
      id: 'vat_check',
      label: 'Format de la TVA intracommunautaire',
      status: 'WARNING',
      message: 'Numéro de TVA absent (dispense ou exonération à justifier).',
    });
  } else {
    const vatVal = validateVat(vatNumber, profile.country);
    if (!vatVal.valid) {
      items.push({
        id: 'vat_check',
        label: 'Format de la TVA intracommunautaire',
        status: 'WARNING',
        message: vatVal.message || 'Format de TVA non conforme au pays sélectionné.',
      });
    } else {
      items.push({
        id: 'vat_check',
        label: 'Format de la TVA intracommunautaire',
        status: 'OK',
        message: 'Format de TVA conforme aux standards européens.',
      });
    }
  }

  // 3. Rapprochement Titulaire du compte / Raison sociale
  const holder = profile?.account_holder || '';
  const company = profile?.company_name || '';
  if (!holder || !company) {
    items.push({
      id: 'holder_check',
      label: 'Concordance Titulaire / Raison sociale',
      status: 'WARNING',
      message: 'Titulaire ou raison sociale non renseigné.',
    });
  } else {
    const sim = calculateSimilarity(holder, company);
    const normHolder = normalizeCompanyName(holder);
    const normCompany = normalizeCompanyName(company);

    if (normHolder === normCompany || sim >= 0.8) {
      items.push({
        id: 'holder_check',
        label: 'Concordance Titulaire / Raison sociale',
        status: 'OK',
        message: `Identité concordante (${Math.round(sim * 100)}% de similarité).`,
      });
    } else if (sim >= 0.5) {
      items.push({
        id: 'holder_check',
        label: 'Concordance Titulaire / Raison sociale',
        status: 'WARNING',
        message: `Différence constatée entre le titulaire (${holder}) et la raison sociale (${company}).`,
      });
    } else {
      items.push({
        id: 'holder_check',
        label: 'Concordance Titulaire / Raison sociale',
        status: 'ERROR',
        message: `Titulaire du compte bancaire (${holder}) distinct de la société (${company}). Risque de fraude au RIB.`,
      });
    }
  }

  // 4. Exhaustivité des pièces justificatives obligatoires
  const mandatory = ['RIB', 'SWIFT', 'TAX_CERTIFICATE', 'VAT_CERTIFICATE'];
  const currentDocs = (documents || []).filter((d) => d.is_current).map((d) => d.type);
  const missingDocs = mandatory.filter((m) => !currentDocs.includes(m));

  if (missingDocs.length === 0) {
    items.push({
      id: 'docs_check',
      label: 'Pièces justificatives obligatoires',
      status: 'OK',
      message: 'Les 4 pièces justificatives obligatoires sont présentes et à jour.',
    });
  } else {
    items.push({
      id: 'docs_check',
      label: 'Pièces justificatives obligatoires',
      status: 'ERROR',
      message: `Documents obligatoires manquants : ${missingDocs.join(', ')}.`,
    });
  }

  // 4b. Contrôle OCR de concordance IBAN formulaire / RIB déposé
  const ribDoc = (documents || []).find((d) => d.type === 'RIB' && (d.is_current === undefined || d.is_current === true || d.is_current === 1));
  let ribExtracted = null;
  if (ribDoc && ribDoc.extracted_data) {
    try {
      ribExtracted = typeof ribDoc.extracted_data === 'string' ? JSON.parse(ribDoc.extracted_data) : ribDoc.extracted_data;
    } catch (_e) {
      ribExtracted = null;
    }
  }

  if (!ribDoc) {
    items.push({
      id: 'ocr_iban_check',
      label: 'Concordance IBAN formulaire / Pièce RIB',
      status: 'ERROR',
      message: 'Pièce justificative RIB manquante pour vérifier l\'IBAN.',
      formValue: profile?.iban ? maskIban(profile.iban) : null,
      extractedValue: null,
    });
  } else if (ribExtracted?.iban && profile?.iban) {
    const cleanForm = String(profile.iban).replace(/\s+/g, '').toUpperCase();
    const cleanDoc = String(ribExtracted.iban).replace(/\s+/g, '').toUpperCase();

    if (cleanForm === cleanDoc) {
      items.push({
        id: 'ocr_iban_check',
        label: 'Concordance IBAN formulaire / Pièce RIB',
        status: 'OK',
        message: 'L\'IBAN saisi correspond à l\'IBAN extrait de la pièce RIB.',
        formValue: maskIban(cleanForm),
        extractedValue: maskIban(cleanDoc),
      });
    } else {
      items.push({
        id: 'ocr_iban_check',
        label: 'Concordance IBAN formulaire / Pièce RIB',
        status: 'ERROR',
        message: `Discordance : L'IBAN saisi (${maskIban(cleanForm)}) ne correspond pas au RIB (${maskIban(cleanDoc)}).`,
        formValue: maskIban(cleanForm),
        extractedValue: maskIban(cleanDoc),
      });
    }
  } else if (ribDoc.ocr_status === 'UNVERIFIABLE' || !ribExtracted?.iban) {
    items.push({
      id: 'ocr_iban_check',
      label: 'Concordance IBAN formulaire / Pièce RIB',
      status: 'UNVERIFIABLE',
      message: 'L\'IBAN n\'a pas pu être extrait automatiquement du document RIB (document scanné ou image). Un contrôle visuel est requis.',
      formValue: profile?.iban ? maskIban(profile.iban) : null,
      extractedValue: 'Non extractible (contrôle visuel)',
    });
  } else {
    items.push({
      id: 'ocr_iban_check',
      label: 'Concordance IBAN formulaire / Pièce RIB',
      status: 'OK',
      message: 'Document RIB présent.',
      formValue: profile?.iban ? maskIban(profile.iban) : null,
      extractedValue: null,
    });
  }

  // 5. Détection de modification d'IBAN par rapport à un fournisseur existant (Alerte forte)
  let ibanModificationDetected = false;
  let previousIban = null;

  if (profile?.vat_number || profile?.registration_number) {
    const [existingVendors] = await pool.query(
      `SELECT id, vendor_name, iban, vat_number, registration_number
       FROM vendor
       WHERE (vat_number IS NOT NULL AND vat_number = ?)
          OR (registration_number IS NOT NULL AND registration_number = ?)
       LIMIT 1`,
      [profile.vat_number || '', profile.registration_number || '']
    );

    if (existingVendors.length > 0) {
      const existing = existingVendors[0];
      const cleanCurrentIban = String(profile.iban || '').replace(/\s+/g, '').toUpperCase();
      const cleanExistingIban = String(existing.iban || '').replace(/\s+/g, '').toUpperCase();

      if (cleanExistingIban && cleanCurrentIban && cleanExistingIban !== cleanCurrentIban) {
        ibanModificationDetected = true;
        previousIban = existing.iban;
        items.push({
          id: 'iban_change_check',
          label: 'Alerte : Modification d\'IBAN détectée',
          status: 'ERROR',
          message: `Le fournisseur '${existing.vendor_name}' est déjà enregistré avec un IBAN différent (${existing.iban.slice(0, 4)}...${existing.iban.slice(-4)}). Vérification renforcée requise.`,
        });
      }
    }
  }

  if (!ibanModificationDetected) {
    items.push({
      id: 'iban_change_check',
      label: 'Historique bancaire fournisseur',
      status: 'OK',
      message: 'Aucun changement d\'IBAN suspect détecté par rapport au référentiel existant.',
    });
  }

  // 6. Incohérences non bloquantes issues de l'analyse documentaire (Kbis, Régularité fiscale, TVA...)
  for (const doc of documents || []) {
    if (doc.type === 'RIB') continue; // RIB géré spécifiquement par ocr_iban_check
    let details = doc.content_details;
    if (typeof details === 'string') {
      try { details = JSON.parse(details); } catch (_e) { details = null; }
    }
    if (details?.warnings && Array.isArray(details.warnings) && details.warnings.length > 0) {
      for (const warn of details.warnings) {
        items.push({
          id: `doc_warning_${doc.type.toLowerCase()}`,
          label: `Avertissement document (${doc.type})`,
          status: 'WARNING',
          message: warn,
          documentId: doc.id,
        });
      }
    } else if (doc.content_status === 'A_VERIFIER' || doc.content_status === 'NON_CONFORME') {
      items.push({
        id: `doc_check_${doc.type.toLowerCase()}`,
        label: `À vérifier (${doc.type})`,
        status: 'WARNING',
        message: details?.summaryMessage || `Document ${doc.type} présentant des écarts avec le profil saisi.`,
        documentId: doc.id,
      });
    }
  }

  // 7. Contrôle de complétude du profil (M4-02 & M9-01)
  const missingProfileFields = getMissingProfileFields(profile);
  if (missingProfileFields.length > 0) {
    const fieldLabels = {
      country: 'pays',
      legal_form: 'forme juridique',
      registration_number: "n° d'immatriculation",
      address_line: 'adresse',
      postal_code: 'code postal',
      city: 'ville',
      contact: 'contact',
    };
    const missingLabels = missingProfileFields.map((f) => fieldLabels[f] || f);
    items.push({
      id: 'profile_completeness',
      label: 'Complétude des données du profil',
      status: 'WARNING',
      message: `Champs obligatoires manquants dans le profil : ${missingLabels.join(', ')}.`,
      missingFields: missingProfileFields,
    });
  } else {
    items.push({
      id: 'profile_completeness',
      label: 'Complétude des données du profil',
      status: 'OK',
      message: 'Toutes les informations obligatoires du profil sont renseignées.',
      missingFields: [],
    });
  }

  return items;
}
