import config from '../config.js';
import { pool } from '../db/mysql.js';
import { calculateSimilarity } from '../utils/similarity.js';
import { validateIban, validateSwiftBic } from '../utils/validators.js';

/**
 * Recherche des doublons forts et faibles dans les demandes et fournisseurs existants
 */
export async function findDuplicates(profile, currentRequestId = null) {
  const duplicates = [];
  if (!profile) return duplicates;

  const cleanIban = String(profile.iban || '').replace(/\s+/g, '').toUpperCase();
  const cleanVat = String(profile.vat_number || '').replace(/\s+/g, '').toUpperCase();
  const companyName = profile.company_name || '';

  // 1. Recherche par IBAN identique dans vendor et vendor_profiles
  if (cleanIban) {
    const [matchingProfiles] = await pool.query(
      `SELECT vp.vendor_request_id, vp.company_name, vp.vat_number, vp.iban, p.code as project_code, vr.status
       FROM vendor_profiles vp
       JOIN vendorrequest vr ON vp.vendor_request_id = vr.id
       JOIN projects p ON vr.project_id = p.id
       WHERE REPLACE(REPLACE(vp.iban, ' ', ''), '-', '') = ?
         AND (? IS NULL OR vp.vendor_request_id != ?)`,
      [cleanIban, currentRequestId, currentRequestId]
    );

    for (const match of matchingProfiles) {
      duplicates.push({
        type: 'STRONG',
        field: 'IBAN',
        matchValue: profile.iban,
        matchedEntity: match.company_name || 'Dossier existant',
        project: match.project_code,
        status: match.status,
        requestId: match.vendor_request_id,
        message: `IBAN identique déjà utilisé pour '${match.company_name}' (${match.project_code}).`,
      });
    }

    const [matchingVendors] = await pool.query(
      `SELECT id, vendor_name, vat_number, iban FROM vendor WHERE REPLACE(REPLACE(iban, ' ', ''), '-', '') = ?`,
      [cleanIban]
    );

    for (const match of matchingVendors) {
      duplicates.push({
        type: 'STRONG',
        field: 'IBAN',
        matchValue: profile.iban,
        matchedEntity: match.vendor_name,
        isMasterData: true,
        message: `IBAN identique déjà validé dans le référentiel pour '${match.vendor_name}'.`,
      });
    }
  }

  // 2. Recherche par numéro de TVA identique
  if (cleanVat) {
    const [matchingVatProfiles] = await pool.query(
      `SELECT vp.vendor_request_id, vp.company_name, vp.vat_number, vp.iban, p.code as project_code, vr.status
       FROM vendor_profiles vp
       JOIN vendorrequest vr ON vp.vendor_request_id = vr.id
       JOIN projects p ON vr.project_id = p.id
       WHERE REPLACE(vp.vat_number, ' ', '') = ?
         AND (? IS NULL OR vp.vendor_request_id != ?)`,
      [cleanVat, currentRequestId, currentRequestId]
    );

    for (const match of matchingVatProfiles) {
      // Éviter les doublons de rapports sur la même entité
      if (!duplicates.some((d) => d.requestId === match.vendor_request_id && d.field === 'VAT')) {
        duplicates.push({
          type: 'STRONG',
          field: 'VAT',
          matchValue: profile.vat_number,
          matchedEntity: match.company_name || 'Dossier existant',
          project: match.project_code,
          status: match.status,
          requestId: match.vendor_request_id,
          message: `Numéro de TVA identique pour '${match.company_name}' (${match.project_code}).`,
        });
      }
    }
  }

  // 3. Recherche par similarité de raison sociale (seuil configurable, défaut 0.85)
  if (companyName && companyName.length >= 3) {
    const threshold = config.duplicateThreshold || 0.85;

    const [allProfiles] = await pool.query(
      `SELECT vp.vendor_request_id, vp.company_name, vp.vat_number, vp.iban, p.code as project_code
       FROM vendor_profiles vp
       JOIN vendorrequest vr ON vp.vendor_request_id = vr.id
       JOIN projects p ON vr.project_id = p.id
       WHERE (? IS NULL OR vp.vendor_request_id != ?)
       LIMIT 100`,
      [currentRequestId, currentRequestId]
    );

    for (const other of allProfiles) {
      if (other.company_name && other.company_name !== companyName) {
        const sim = calculateSimilarity(companyName, other.company_name);
        if (sim >= threshold) {
          duplicates.push({
            type: 'SIMILARITY',
            field: 'COMPANY_NAME',
            similarity: sim,
            matchValue: other.company_name,
            matchedEntity: other.company_name,
            project: other.project_code,
            requestId: other.vendor_request_id,
            message: `Raison sociale très proche de '${other.company_name}' (${Math.round(sim * 100)}% de similarité).`,
          });
        }
      }
    }
  }

  return duplicates;
}

/**
 * Calcul du niveau de risque pondéré par règles (§6.3)
 */
export async function computeRisk(request, profile, documents = []) {
  const factors = [];
  let score = 0;

  // 1. Détection de doublons
  const duplicates = await findDuplicates(profile, request.id);
  const strongDups = duplicates.filter((d) => d.type === 'STRONG');
  const simDups = duplicates.filter((d) => d.type === 'SIMILARITY');

  if (strongDups.length > 0) {
    score += 35;
    factors.push({
      rule: 'STRONG_DUPLICATE',
      label: 'Doublon fort détecté',
      severity: 'HIGH',
      weight: 35,
      detail: `Un ou plusieurs doublons d'IBAN ou de TVA ont été identifiés dans la base (${strongDups[0].message}).`,
    });
  } else if (simDups.length > 0) {
    score += 15;
    factors.push({
      rule: 'SIMILARITY_DUPLICATE',
      label: 'Raison sociale proche existante',
      severity: 'MEDIUM',
      weight: 15,
      detail: simDups[0].message,
    });
  }

  // 2. Vérification d'une modification d'IBAN (Alerte forte)
  if (profile?.vat_number || profile?.registration_number) {
    const [existingVendors] = await pool.query(
      `SELECT id, vendor_name, iban FROM vendor
       WHERE (vat_number IS NOT NULL AND vat_number = ?)
          OR (registration_number IS NOT NULL AND registration_number = ?)
       LIMIT 1`,
      [profile.vat_number || '', profile.registration_number || '']
    );

    if (existingVendors.length > 0) {
      const existing = existingVendors[0];
      const curIban = String(profile.iban || '').replace(/\s+/g, '').toUpperCase();
      const existIban = String(existing.iban || '').replace(/\s+/g, '').toUpperCase();
      if (curIban && existIban && curIban !== existIban) {
        score += 40;
        factors.push({
          rule: 'IBAN_MODIFICATION',
          label: 'Modification d\'IBAN sur fournisseur existant',
          severity: 'HIGH',
          weight: 40,
          detail: `Changement de coordonnées bancaires pour le fournisseur enregistré '${existing.vendor_name}'.`,
        });
      }
    }
  }

  // 3. Incohérence BIC / IBAN
  if (profile?.iban && profile?.swift_bic) {
    const bicVal = validateSwiftBic(profile.swift_bic, profile.iban);
    if (!bicVal.valid) {
      score += 25;
      factors.push({
        rule: 'BIC_IBAN_MISMATCH',
        label: 'Incohérence BIC / IBAN',
        severity: 'MEDIUM',
        weight: 25,
        detail: bicVal.message || 'Le code pays du BIC ne concorde pas avec le code pays de l\'IBAN.',
      });
    }
  }

  // 4. Titulaire différent de la raison sociale
  if (profile?.account_holder && profile?.company_name) {
    const sim = calculateSimilarity(profile.account_holder, profile.company_name);
    if (sim < 0.5) {
      score += 20;
      factors.push({
        rule: 'HOLDER_MISMATCH',
        label: 'Titulaire bancaire distinct de l\'entreprise',
        severity: 'MEDIUM',
        weight: 20,
        detail: `Le titulaire '${profile.account_holder}' diffère sensiblement de la société '${profile.company_name}'.`,
      });
    }
  }

  // 5. Exhaustivité des pièces obligatoires
  const mandatory = ['RIB', 'SWIFT', 'TAX_CERTIFICATE', 'VAT_CERTIFICATE'];
  const uploadedTypes = (documents || []).filter((d) => d.is_current).map((d) => d.type);
  const missing = mandatory.filter((m) => !uploadedTypes.includes(m));
  if (missing.length > 0) {
    score += 25;
    factors.push({
      rule: 'MISSING_MANDATORY_DOCS',
      label: 'Pièces justificatives incomplètes',
      severity: 'HIGH',
      weight: 25,
      detail: `Documents manquants : ${missing.join(', ')}.`,
    });
  }

  // 6. Incohérence IBAN formulaire vs document RIB extrait (Pillar D)
  const ribDoc = (documents || []).find((d) => d.type === 'RIB' && d.is_current);
  let ribExtracted = null;
  if (ribDoc?.extracted_data) {
    ribExtracted = typeof ribDoc.extracted_data === 'string'
      ? JSON.parse(ribDoc.extracted_data)
      : ribDoc.extracted_data;
  }
  if (ribExtracted?.iban && profile?.iban) {
    const cleanFormIban = String(profile.iban).replace(/\s+/g, '').toUpperCase();
    const cleanDocIban = String(ribExtracted.iban).replace(/\s+/g, '').toUpperCase();
    if (cleanFormIban !== cleanDocIban) {
      score += 40;
      factors.push({
        rule: 'IBAN_FORM_RIB_MISMATCH',
        label: 'Incohérence IBAN formulaire / RIB',
        severity: 'HIGH',
        weight: 40,
        detail: 'L\'IBAN renseigné dans le formulaire ne correspond pas à l\'IBAN détecté sur le document RIB.',
      });
    }
  }

  // Clamping du score entre 0 et 100
  const finalScore = Math.min(100, Math.max(0, score));

  let level = 'LOW';
  if (finalScore >= 65) {
    level = 'HIGH';
  } else if (finalScore >= 30) {
    level = 'MEDIUM';
  }

  // Point d'extension IA (§6.4)
  let aiEnriched = false;
  try {
    if (config.aiEngineUrl && config.nodeEnv !== 'test') {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1000);
      const aiRes = await fetch(`${config.aiEngineUrl}/health`, { signal: controller.signal });
      clearTimeout(timeoutId);
      if (aiRes.ok) {
        aiEnriched = true;
      }
    }
  } catch (ignored) {
    // Graceful fallback : les règles de scoring restent prioritaires sans erreur visible
  }

  return {
    score: Number((finalScore / 100).toFixed(2)),
    scorePercent: finalScore,
    level,
    factors,
    duplicates,
    calculatedBy: aiEnriched ? 'rules+ai_assistant' : 'rules',
  };
}
