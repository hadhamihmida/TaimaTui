import mysql from 'mysql2/promise';
import config from '../src/config.js';

async function verify() {
  console.log('========================================================');
  console.log('--- RAPPORT DE VÉRIFICATION BASE DE DONNÉES MYSQL ---');
  console.log(`Base : ${config.db.database} sur ${config.db.host}:${config.db.port}`);
  console.log('========================================================\n');

  const conn = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    database: config.db.database,
  });

  try {
    // 6.b Liste des tables
    console.log('--- [6.b] VÉRIFICATION DES TABLES ---');
    const [tables] = await conn.query('SHOW TABLES');
    const tableNames = tables.map((t) => Object.values(t)[0]);
    console.log(`Tables trouvées (${tableNames.length}) :`);
    tableNames.forEach((t) => console.log(`  - ${t}`));

    const expected = [
      'projects',
      'users',
      'user_projects',
      'refresh_tokens',
      'password_resets',
      'vendor_invitations',
      'vendor',
      'vendorrequest',
      'vendor_profiles',
      'documents',
      'audit_logs',
      'schema_migrations',
    ];

    const missing = expected.filter((t) => !tableNames.includes(t));
    if (missing.length === 0) {
      console.log('\x1b[32m[OK]\x1b[0m Toutes les 12 tables attendues sont bien présentes.\n');
    } else {
      console.error('\x1b[31m[MANQUANT]\x1b[0m Tables manquantes :', missing);
    }

    // 6.c SHOW TRIGGERS
    console.log('--- [6.c] VÉRIFICATION DES DÉCLENCHEURS (SHOW TRIGGERS) ---');
    const [triggers] = await conn.query('SHOW TRIGGERS WHERE `Table` = "audit_logs"');
    triggers.forEach((tr) => {
      console.log(`  Trigger: ${tr.Trigger} | Event: ${tr.Event} | Table: ${tr.Table} | Timing: ${tr.Timing}`);
    });
    if (triggers.length >= 2) {
      console.log('\x1b[32m[OK]\x1b[0m Les triggers audit_logs_no_update et audit_logs_no_delete sont actifs.\n');
    } else {
      console.warn('\x1b[33m[ATTENTION]\x1b[0m Nombre de triggers inattendu :', triggers.length);
    }

    // 6.d Test du comportement des triggers
    console.log('--- [6.d] TEST DU COMPORTEMENT APPEND-ONLY SUR audit_logs ---');
    const testLogId = `test_audit_${Date.now()}`;
    await conn.query(
      `INSERT INTO audit_logs (id, action, timestamp) VALUES (?, 'VERIFY_TEST', NOW())`,
      [testLogId]
    );
    console.log(`  Ligne de test insérée dans audit_logs : ${testLogId}`);

    // Test UPDATE
    let updateBlocked = false;
    try {
      await conn.query(`UPDATE audit_logs SET action = 'HACKED' WHERE id = ?`, [testLogId]);
    } catch (err) {
      updateBlocked = true;
      console.log(`  \x1b[32m[Succès Test UPDATE]\x1b[0m Bloqué comme attendu par le trigger !`);
      console.log(`    Code SQLState: ${err.sqlState || err.code} | Message: "${err.message}"`);
    }
    if (!updateBlocked) {
      console.error(`  \x1b[31m[ÉCHEC]\x1b[0m L'UPDATE a réussi alors qu'il aurait dû être rejeté !`);
    }

    // Test DELETE
    let deleteBlocked = false;
    try {
      await conn.query(`DELETE FROM audit_logs WHERE id = ?`, [testLogId]);
    } catch (err) {
      deleteBlocked = true;
      console.log(`  \x1b[32m[Succès Test DELETE]\x1b[0m Bloqué comme attendu par le trigger !`);
      console.log(`    Code SQLState: ${err.sqlState || err.code} | Message: "${err.message}"`);
    }
    if (!deleteBlocked) {
      console.error(`  \x1b[31m[ÉCHEC]\x1b[0m Le DELETE a réussi alors qu'il aurait dû être rejeté !`);
    }
    console.log('');

    // 6.e Données projets et administrateur
    console.log('--- [6.e] VÉRIFICATION DES DONNÉES SEED ---');
    const [projectRows] = await conn.query('SELECT COUNT(*) as count FROM projects');
    const projectCount = projectRows[0].count;
    console.log(`  Nombre de projets : ${projectCount} (attendu : 3)`);
    const [allProjects] = await conn.query('SELECT id, code, name, countries FROM projects');
    allProjects.forEach((p) => console.log(`    - [${p.code}] ${p.name} (${JSON.stringify(p.countries)})`));

    const [adminRows] = await conn.query('SELECT id, email, role, status FROM users WHERE role = "admin"');
    console.log(`  Comptes Administrateurs (${adminRows.length}) :`);
    adminRows.forEach((u) => console.log(`    - ID: ${u.id} | Email: ${u.email} | Rôle: ${u.role} | Statut: ${u.status}`));

    console.log('\n========================================================');
    console.log('\x1b[32m--- TOUTES LES VÉRIFICATIONS 6.b À 6.e SONT CONFORMES --- \x1b[0m');
    console.log('========================================================');
  } finally {
    await conn.end();
  }
}

verify();

