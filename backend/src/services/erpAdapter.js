import crypto from 'node:crypto';
import config from '../config.js';
import { maskIban } from '../utils/tokens.js';

/**
 * Dérive le code pays ISO à 2 lettres à partir de l'IBAN si absent.
 */
export function deriveCountryFromIban(iban, fallback = 'FR') {
  if (!iban) return fallback;
  const clean = String(iban).replace(/[\s-]+/g, '').toUpperCase();
  if (clean.length >= 2 && /^[A-Z]{2}/.test(clean)) {
    return clean.slice(0, 2);
  }
  return fallback;
}

/**
 * Adaptateur d'export ERP / SAP remplaçable (§6.4)
 */
export async function send(payload) {
  // L'export ERP simulé ne part jamais avec country null : dérivé de l'IBAN si absent
  let country = (payload.country && String(payload.country).trim()) ? String(payload.country).trim() : null;
  if (!country) {
    country = deriveCountryFromIban(payload.iban);
  }
  payload.country = country;

  const safePayload = {
    ...payload,
    country,
    iban: payload.iban ? maskIban(payload.iban) : null,
  };

  console.log(`[ERP Adaptateur] Déclenchement export ERP (Mode: ${config.erp.mode}) pour dossier ${payload.requestId}`);
  console.log(`[ERP Adaptateur] Données (IBAN masqué) :`, JSON.stringify(safePayload));

  if (config.erp.mode === 'http') {
    if (!config.erp.url) {
      throw new Error('ERP_URL non configuré en mode HTTP.');
    }
    const response = await fetch(config.erp.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: config.erp.token ? `Bearer ${config.erp.token}` : undefined,
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Échec ERP HTTP (${response.status}): ${errText}`);
    }

    const data = await response.json();
    return {
      ackReference: data.reference || data.ackReference || `SAP-HTTP-${Date.now()}`,
      status: 'SYNCED',
    };
  }

  // Mode mock / simulation
  if (config.erp.mockFailRate > 0 && Math.random() < config.erp.mockFailRate) {
    throw new Error('Simulation échec export ERP (ERP_MOCK_FAIL_RATE)');
  }

  const ackReference = `SAP-TUI-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  return {
    ackReference,
    status: 'SYNCED',
  };
}

export default { send };
