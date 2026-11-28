import { describe, it, expect } from 'vitest';
import { calculateSimilarity, normalizeCompanyName } from '../src/utils/similarity.js';
import { computeChecklist, getMissingProfileFields } from '../src/services/checklist.js';
import { computeRisk } from '../src/services/riskScoring.js';
import { deriveCountryFromIban, send as sendErp } from '../src/services/erpAdapter.js';

describe('Decision Services (Checklist, Similarity, Risk Scoring - Phase 3)', () => {
  it('1. Normalisation et calcul de similarité de raisons sociales', () => {
    expect(normalizeCompanyName('ACME SUPPLIES S.A.S.')).toBe('acme supplies');
    expect(normalizeCompanyName('Acme Supplies Ltd')).toBe('acme supplies');

    const simExact = calculateSimilarity('ACME SUPPLIES S.A.S.', 'Acme Supplies Ltd');
    expect(simExact).toBe(1);

    const simClose = calculateSimilarity('Société Générale de Distribution', 'Sté Générale de Distribution');
    expect(simClose).toBeGreaterThan(0.7);

    const simDiff = calculateSimilarity('Airbus France', 'Total Énergies');
    expect(simDiff).toBeLessThan(0.3);
  });

  it('2. computeChecklist valide un dossier complet et conforme', async () => {
    const profile = {
      iban: 'FR7630006000011234567890189',
      swift_bic: 'BNPAFRPPXXX',
      vat_number: 'FR32123456789',
      country: 'FR',
      account_holder: 'Acme France SAS',
      company_name: 'Acme France SAS',
      legal_form: 'SAS',
      registration_number: '123456789',
      address_line: '1 Rue de Paris',
      postal_code: '75001',
      city: 'Paris',
      contact_first_name: 'Jean',
      contact_last_name: 'Dupont',
      contact_email: 'jean.dupont@acme.fr',
    };
    const docs = [
      { type: 'RIB', is_current: true, extracted_data: JSON.stringify({ iban: profile.iban }) },
      { type: 'SWIFT', is_current: true },
      { type: 'TAX_CERTIFICATE', is_current: true },
      { type: 'VAT_CERTIFICATE', is_current: true },
    ];

    const checklist = await computeChecklist({ id: 'test_req' }, profile, docs);
    expect(checklist).toHaveLength(7);
    expect(checklist.every((c) => c.status === 'OK')).toBe(true);
  });

  it('3. computeChecklist signale une erreur si documents obligatoires manquants et IBAN invalide', async () => {
    const profile = {
      iban: 'FR7611111111111111111111111', // Modulo 97 invalide
      swift_bic: 'BNPAFRPPXXX',
      vat_number: 'FR32123456789',
      account_holder: 'Monsieur Paul Hacker',
      company_name: 'Acme Corp SAS',
    };
    const docs = [{ type: 'RIB', is_current: true }]; // Manque 3 documents

    const checklist = await computeChecklist({ id: 'test_req' }, profile, docs);
    const ibanItem = checklist.find((c) => c.id === 'iban_check');
    const docsItem = checklist.find((c) => c.id === 'docs_check');
    const holderItem = checklist.find((c) => c.id === 'holder_check');

    expect(ibanItem.status).toBe('ERROR');
    expect(docsItem.status).toBe('ERROR');
    expect(holderItem.status).toBe('ERROR');
  });

  it('4. computeRisk calcule un niveau LOW pour un dossier propre sans doublon', async () => {
    const profile = {
      company_name: 'Brand New Unique Entity 2026',
      iban: 'FR1420041010050500013M02606',
      swift_bic: 'BNPAFRPPXXX',
      vat_number: 'FR99887766554',
      account_holder: 'Brand New Unique Entity 2026',
    };
    const docs = [
      { type: 'RIB', is_current: true, extracted_data: JSON.stringify({ iban: profile.iban }) },
      { type: 'SWIFT', is_current: true },
      { type: 'TAX_CERTIFICATE', is_current: true },
      { type: 'VAT_CERTIFICATE', is_current: true },
    ];

    const risk = await computeRisk({ id: 'req_unique_test_4' }, profile, docs);
    expect(risk.level).toBe('LOW');
    expect(risk.scorePercent).toBeLessThan(30);
    expect(risk.factors).toHaveLength(0);
    expect(risk.calculatedBy).toBe('rules');
  });

  it('5. computeRisk calcule un niveau HIGH en cas d\'incohérences multiples et documents manquants', async () => {
    const profile = {
      company_name: 'Fake Vendor SAS',
      iban: 'FR7630006000011234567890189',
      swift_bic: 'DEUTDEDDXXX', // BIC Allemand avec IBAN Français
      vat_number: 'FR11223344556',
      account_holder: 'Personne Inconnue',
    };
    const docs = []; // Tout manque

    const risk = await computeRisk({ id: 'req_risky' }, profile, docs);
    expect(risk.level).toBe('HIGH');
    expect(risk.scorePercent).toBeGreaterThanOrEqual(65);
    expect(risk.factors.length).toBeGreaterThanOrEqual(2);
  });

  it('6. getMissingProfileFields détecte l\'ensemble des champs manquants spécifiés', () => {
    const emptyProfile = {};
    const missing = getMissingProfileFields(emptyProfile);
    expect(missing).toEqual([
      'country',
      'legal_form',
      'registration_number',
      'address_line',
      'postal_code',
      'city',
      'contact',
    ]);

    const completeProfile = {
      country: 'FR',
      legal_form: 'SARL',
      registration_number: '987654321',
      address_line: '12 Avenue Victor Hugo',
      postal_code: '69001',
      city: 'Lyon',
      contact_first_name: 'Marie',
    };
    expect(getMissingProfileFields(completeProfile)).toEqual([]);
  });

  it('7. deriveCountryFromIban et sendErp garantissent que country n\'est jamais null', async () => {
    expect(deriveCountryFromIban('FR7630006000011234567890189')).toBe('FR');
    expect(deriveCountryFromIban('DE89370400440532013000')).toBe('DE');
    expect(deriveCountryFromIban('ES9121000418450200051332')).toBe('ES');
    expect(deriveCountryFromIban(null)).toBe('FR');

    // Export ERP avec country absent : dérivé de l'IBAN
    const payload = {
      requestId: 'req_erp_test_country',
      projectCode: 'WESTERN',
      companyName: 'Test ERP Country SAS',
      iban: 'DE89370400440532013000',
      country: null,
    };
    const res = await sendErp(payload);
    expect(res.status).toBe('SYNCED');
    expect(payload.country).toBe('DE');
    expect(payload.country).not.toBeNull();
  });
});
