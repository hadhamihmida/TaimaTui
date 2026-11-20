/**
 * Normalisation de la raison sociale pour comparaison
 */
export function normalizeCompanyName(name) {
  if (!name) return '';
  return String(name)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // Supprime les accents
    .toLowerCase()
    // Supprime les points entre lettres d'acronymes (ex: s.a.s. -> sas)
    .replace(/([a-z])\.(?=[a-z]|\s|$)/gi, '$1')
    .replace(/[^a-z0-9\s]/g, ' ') // Supprime la ponctuation restante
    .replace(/\b(sas|sarl|sa|sasu|eurl|ltd|llc|inc|gmbh|corp|corporation|bv|nv|sl|srl|spa)\b/g, '') // Supprime les formes juridiques
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Calcul du coefficient de similarité de Sørensen-Dice sur bigrammes (0 à 1)
 */
export function calculateSimilarity(str1, str2) {
  const s1 = normalizeCompanyName(str1);
  const s2 = normalizeCompanyName(str2);

  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;

  if (s1.length === 1 || s2.length === 1) {
    return s1 === s2 ? 1 : 0;
  }

  const bigrams1 = new Map();
  for (let i = 0; i < s1.length - 1; i++) {
    const bigram = s1.slice(i, i + 2);
    bigrams1.set(bigram, (bigrams1.get(bigram) || 0) + 1);
  }

  let intersection = 0;
  for (let i = 0; i < s2.length - 1; i++) {
    const bigram = s2.slice(i, i + 2);
    const count = bigrams1.get(bigram) || 0;
    if (count > 0) {
      bigrams1.set(bigram, count - 1);
      intersection++;
    }
  }

  const total = (s1.length - 1) + (s2.length - 1);
  return Number(((2 * intersection) / total).toFixed(3));
}
