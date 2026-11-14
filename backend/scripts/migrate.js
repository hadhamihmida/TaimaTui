import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import config from '../src/config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function runMigrations() {
  console.log('--- Lancement des migrations MySQL Taima ---');
  console.log(`Cible : ${config.db.host}:${config.db.port} | Base : ${config.db.database}`);

  let serverConn;
  try {
    serverConn = await mysql.createConnection({
      host: config.db.host,
      port: config.db.port,
      user: config.db.user,
      password: config.db.password,
    });
  } catch (err) {
    console.error(`\x1b[31m[ERREUR]\x1b[0m Impossible de se connecter au serveur MySQL sur ${config.db.host}:${config.db.port}.`);
    console.error('Assurez-vous que le service MySQL (XAMPP) est bien démarré.');
    console.error(`Détail : ${err.message}`);
    process.exit(1);
  }

  try {
    await serverConn.query(
      `CREATE DATABASE IF NOT EXISTS \`${config.db.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`
    );
    console.log(`[OK] Base de données \`${config.db.database}\` vérifiée/créée.`);
  } finally {
    await serverConn.end();
  }

  const dbConn = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    database: config.db.database,
    multipleStatements: true,
  });

  try {
    await dbConn.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(255) NOT NULL UNIQUE,
        applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    const [appliedRows] = await dbConn.query('SELECT name FROM schema_migrations ORDER BY id ASC');
    const appliedSet = new Set(appliedRows.map((r) => r.name));

    const migrationsDir = path.resolve(__dirname, '../migrations');
    if (!fs.existsSync(migrationsDir)) {
      console.log('Aucun dossier de migrations trouvé.');
      return;
    }

    const files = fs
      .readdirSync(migrationsDir)
      .filter((file) => file.endsWith('.sql'))
      .sort();

    let appliedCount = 0;
    for (const file of files) {
      if (appliedSet.has(file)) {
        console.log(`  [Passée] ${file} (déjà appliquée)`);
        continue;
      }

      console.log(`  [Application] ${file}...`);
      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      
      await dbConn.query(sql);
      await dbConn.query('INSERT INTO schema_migrations (name) VALUES (?)', [file]);
      console.log(`  \x1b[32m[Succès]\x1b[0m ${file} appliquée.`);
      appliedCount++;
    }

    if (appliedCount === 0) {
      console.log('Toutes les migrations sont déjà à jour.');
    } else {
      console.log(`\x1b[32m[Terminé]\x1b[0m ${appliedCount} migration(s) appliquée(s) avec succès.`);
    }
  } catch (err) {
    console.error(`\x1b[31m[ERREUR MIGRATION]\x1b[0m ${err.message}`);
    process.exit(1);
  } finally {
    await dbConn.end();
  }
}

runMigrations();
