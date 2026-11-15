import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import config from '../src/config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function checkHealth() {
  for (let i = 0; i < 20; i++) {
    try {
      const res = await fetch('http://localhost:5000/health');
      if (res.ok) return true;
    } catch (_err) {
      await wait(500);
    }
  }
  return false;
}

async function run() {
  console.log('========================================================');
  console.log('--- [6.f] TEST DE PERSISTANCE MYSQL APRÈS REDÉMARRAGE ---');
  console.log('========================================================\n');

  const testEmail = `requester.persist.${Date.now()}@tui.com`;
  const serverPath = path.resolve(__dirname, '../src/server.js');

  // 1. Démarrer le serveur backend
  console.log('1. Démarrage du serveur backend (Processus 1)...');
  let serverProcess = spawn('node', [serverPath], { stdio: 'inherit' });

  const ready = await checkHealth();
  if (!ready) {
    console.error('Le serveur n\'a pas répondu sur /health.');
    serverProcess.kill();
    process.exit(1);
  }
  console.log('  -> Serveur démarré et répond sur http://localhost:5000');

  // 2. Création d'un compte Requester via l'API REST /register
  console.log(`2. Création d'un compte Requester via POST /api/v1/auth/register (${testEmail})...`);
  const registerRes = await fetch('http://localhost:5000/api/v1/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Jean Test Persistance',
      email: testEmail,
      password: 'StrongPassword!2026',
      projectScope: ['WESTERN'],
      phone: '+33612345678',
    }),
  });

  const registerData = await registerRes.json();
  if (!registerRes.ok) {
    console.error('Erreur inscription :', registerData);
    serverProcess.kill();
    process.exit(1);
  }
  console.log('  -> Réponse 201 OK :', registerData.user);

  // 3. Arrêter le serveur
  console.log('\n3. ARRÊT COMPLET DU SERVEUR (kill process)...');
  serverProcess.kill('SIGTERM');
  await wait(1500);
  console.log('  -> Serveur arrêté.');

  // 4. Relancer le serveur
  console.log('\n4. RELANCE DU SERVEUR (Processus 2)...');
  serverProcess = spawn('node', [serverPath], { stdio: 'inherit' });
  const restarted = await checkHealth();
  if (!restarted) {
    console.error('Le serveur n\'a pas redémarré.');
    serverProcess.kill();
    process.exit(1);
  }
  console.log('  -> Serveur relancé et opérationnel.');

  // 5. Vérifier la persistance dans MySQL
  console.log('\n5. Vérification directe en base MySQL taimaProjet...');
  const conn = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    database: config.db.database,
  });

  try {
    const [rows] = await conn.query(
      'SELECT id, email, full_name, role, status, created_at FROM users WHERE email = ?',
      [testEmail]
    );

    if (rows.length === 1) {
      console.log('\x1b[32m[SUCCÈS PERSISTANCE]\x1b[0m L\'utilisateur est bien présent en base MySQL après redémarrage :');
      console.log('  ', rows[0]);
    } else {
      console.error('\x1b[31m[ÉCHEC]\x1b[0m Utilisateur introuvable après redémarrage !');
      process.exit(1);
    }
  } finally {
    await conn.end();
    serverProcess.kill('SIGTERM');
  }

  console.log('\n========================================================');
  console.log('\x1b[32m--- TEST 6.f DE PERSISTANCE RÉUSSI AVEC SUCCÈS --- \x1b[0m');
  console.log('========================================================');
}

run();

