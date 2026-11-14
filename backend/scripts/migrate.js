import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import config from '../src/config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function splitSqlStatements(sqlText) {
  const statements = [];
  let currentStatement = '';
  let inString = false;
  let stringChar = '';
  let inLineComment = false;
  let inBlockComment = false;
  let inBeginBlock = false;

  const len = sqlText.length;
  for (let i = 0; i < len; i++) {
    const char = sqlText[i];
    const nextChar = i + 1 < len ? sqlText[i + 1] : '';

    if (inLineComment) {
      if (char === '\n') {
        inLineComment = false;
      }
      continue;
    }

    if (inBlockComment) {
      if (char === '*' && nextChar === '/') {
        inBlockComment = false;
        i++;
      }
      continue;
    }

    if (!inString) {
      if (char === '-' && nextChar === '-') {
        inLineComment = true;
        i++;
        continue;
      }
      if (char === '/' && nextChar === '*') {
        inBlockComment = true;
        i++;
        continue;
      }
    }

    if (char === "'" || char === '"' || char === '`') {
      if (!inString) {
        inString = true;
        stringChar = char;
      } else if (stringChar === char) {
        if (sqlText[i - 1] !== '\\') {
          inString = false;
        }
      }
    }

    currentStatement += char;

    if (!inString) {
      const trimmedUpper = currentStatement.trim().toUpperCase();
      if (/\bBEGIN\b$/i.test(trimmedUpper)) {
        inBeginBlock = true;
      } else if (inBeginBlock && /\bEND\b$/i.test(trimmedUpper)) {
        inBeginBlock = false;
      }

      if (char === ';' && !inBeginBlock) {
        const stmt = currentStatement.trim();
        if (stmt.length > 0 && stmt !== ';') {
          statements.push(stmt);
        }
        currentStatement = '';
      }
    }
  }

  const remainder = currentStatement.trim();
  if (remainder.length > 0 && remainder !== ';') {
    statements.push(remainder);
  }

  return statements;
}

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
    console.log(`[OK] Base de données \`${config.db.database}\` vérifiée/créée (utf8mb4 / utf8mb4_unicode_ci).`);
  } finally {
    await serverConn.end();
  }

  const dbConn = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    database: config.db.database,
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
      const rawSql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      const statements = splitSqlStatements(rawSql);

      try {
        for (let idx = 0; idx < statements.length; idx++) {
          const stmt = statements[idx];
          try {
            await dbConn.query(stmt);
          } catch (stmtErr) {
            console.error(`\x1b[31m[ERREUR DANS L'INSTRUCTION ${idx + 1}]\x1b[0m Fichier: ${file}`);
            console.error(`Message MySQL : ${stmtErr.message}`);
            console.error(`SQL : ${stmt.slice(0, 160)}...`);
            throw stmtErr;
          }
        }

        await dbConn.query('INSERT INTO schema_migrations (name) VALUES (?)', [file]);
        console.log(`  \x1b[32m[Succès]\x1b[0m ${file} appliquée avec succès (${statements.length} instructions).`);
        appliedCount++;
      } catch (err) {
        console.error(`\x1b[31m[ÉCHEC MIGRATION]\x1b[0m Fichier : ${file}`);
        process.exit(1);
      }
    }

    // Afficher la liste de toutes les migrations appliquées
    const [allApplied] = await dbConn.query('SELECT name, applied_at FROM schema_migrations ORDER BY id ASC');
    console.log('\n--- Liste des migrations enregistrées en base ---');
    for (const m of allApplied) {
      console.log(`  ✓ ${m.name} (appliquée le ${new Date(m.applied_at).toLocaleString()})`);
    }

    if (appliedCount === 0) {
      console.log('\nToutes les migrations sont déjà à jour.');
    } else {
      console.log(`\n\x1b[32m[Terminé]\x1b[0m ${appliedCount} nouvelle(s) migration(s) appliquée(s).`);
    }
  } catch (err) {
    console.error(`\x1b[31m[ERREUR GLOBALE]\x1b[0m ${err.message}`);
    process.exit(1);
  } finally {
    await dbConn.end();
  }
}

runMigrations();
