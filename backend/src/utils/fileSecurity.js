import crypto from 'node:crypto';

/**
 * Signatures binaires (magic bytes) des formats acceptés
 */
export const MAGIC_BYTES = {
  pdf: [0x25, 0x50, 0x44, 0x46], // %PDF
  png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], // .PNG....
  jpeg: [0xff, 0xd8, 0xff], // SOI marker
};

/**
 * Détecte le type MIME réel d'un fichier à partir de ses premiers octets
 */
export function detectFileTypeFromBuffer(buffer) {
  if (!buffer || buffer.length < 4) {
    return null;
  }

  // Vérification PDF
  if (
    buffer[0] === MAGIC_BYTES.pdf[0] &&
    buffer[1] === MAGIC_BYTES.pdf[1] &&
    buffer[2] === MAGIC_BYTES.pdf[2] &&
    buffer[3] === MAGIC_BYTES.pdf[3]
  ) {
    return { mime: 'application/pdf', ext: 'pdf' };
  }

  // Vérification PNG
  if (
    buffer.length >= 8 &&
    buffer[0] === MAGIC_BYTES.png[0] &&
    buffer[1] === MAGIC_BYTES.png[1] &&
    buffer[2] === MAGIC_BYTES.png[2] &&
    buffer[3] === MAGIC_BYTES.png[3] &&
    buffer[4] === MAGIC_BYTES.png[4] &&
    buffer[5] === MAGIC_BYTES.png[5] &&
    buffer[6] === MAGIC_BYTES.png[6] &&
    buffer[7] === MAGIC_BYTES.png[7]
  ) {
    return { mime: 'image/png', ext: 'png' };
  }

  // Vérification JPEG / JPG
  if (
    buffer[0] === MAGIC_BYTES.jpeg[0] &&
    buffer[1] === MAGIC_BYTES.jpeg[1] &&
    buffer[2] === MAGIC_BYTES.jpeg[2]
  ) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }

  return null;
}

/**
 * Calcule l'empreinte cryptographique SHA-256 d'un buffer
 */
export function calculateSha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/**
 * Point d'extension pour analyse antivirus (ClamAV, VirusTotal, etc.)
 * Implémentation no-op documentée pour conformité §8.2
 */
export async function scanFile(buffer, filename) {
  // Point d'extension no-op sécurisé
  // En production, brancher ici un client ICAP ou démon ClamAV clamd:
  // const result = await clamClient.scanBuffer(buffer);
  return {
    clean: true,
    engine: 'taima-antivirus-noop',
    scannedAt: new Date().toISOString(),
    filename,
  };
}

