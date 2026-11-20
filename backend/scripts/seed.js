import mysql from 'mysql2/promise';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import config from '../src/config.js';

async function seed() {
  console.log('--- Lancement du seed MySQL Taima ---');
  let conn;
  try {
    conn = await mysql.createConnection({
      host: config.db.host,
      port: config.db.port,
      user: config.db.user,
      password: config.db.password,
      database: config.db.database,
    });
  } catch (err) {
    console.error(`[ERREUR] Impossible de se connecter à la base ${config.db.database}: ${err.message}`);
    process.exit(1);
  }

  try {
    // 1. Projets TUI Group
    const projects = [
      { id: 'project-western', code: 'WESTERN', name: 'Western', countries: JSON.stringify(['FR', 'BE', 'NL']) },
      { id: 'project-nordic', code: 'NORDIC', name: 'Nordic', countries: JSON.stringify(['SE', 'NO', 'DK', 'FI']) },
      { id: 'project-tgbst', code: 'TGBST', name: 'TGBST', countries: JSON.stringify(['TN']) },
    ];

    for (const proj of projects) {
      await conn.query(
        `INSERT INTO projects (id, code, name, countries, is_active)
         VALUES (?, ?, ?, ?, TRUE)
         ON DUPLICATE KEY UPDATE name = VALUES(name), countries = VALUES(countries), is_active = VALUES(is_active);`,
        [proj.id, proj.code, proj.name, proj.countries]
      );
    }
    console.log('[OK] Projets référentiels (WESTERN, NORDIC, TGBST) initialisés.');

    // 2. Administrateur depuis .env
    const adminEmail = (config.admin.email || '').trim().toLowerCase();
    const adminPassword = config.admin.password;

    if (!adminEmail || !adminPassword) {
      console.warn('[ATTENTION] ADMIN_EMAIL ou ADMIN_PASSWORD non défini dans .env, création de l\'admin ignorée.');
    } else {
      const [existingUsers] = await conn.query('SELECT id, email FROM users WHERE LOWER(email) = ?', [adminEmail]);
      let adminId;
      if (existingUsers.length > 0) {
        adminId = existingUsers[0].id;
        console.log(`[Info] L'administrateur ${adminEmail} existe déjà (id: ${adminId}).`);
      } else {
        const passwordHash = await bcrypt.hash(adminPassword, 12);
        adminId = `usr_${crypto.randomUUID()}`;
        await conn.query(
          `INSERT INTO users (id, email, password_hash, role, full_name, status, locale)
           VALUES (?, ?, ?, 'admin', 'Administrateur Principal', 'ACTIVE', 'fr')`,
          [adminId, adminEmail, passwordHash]
        );
        console.log(`\x1b[32m[Succès]\x1b[0m Compte Administrateur créé : ${adminEmail}`);
      }

      // Rattachement garanti aux 3 projets
      for (const proj of projects) {
        await conn.query(
          `INSERT INTO user_projects (user_id, project_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE user_id=user_id`,
          [adminId, proj.id]
        );
      }
    }

    // 3. Agent Master Data depuis .env (§12)
    const agentEmail = (config.agent?.email || '').trim().toLowerCase();
    const agentPassword = config.agent?.password;

    if (agentEmail && agentPassword) {
      const [existingAgent] = await conn.query('SELECT id FROM users WHERE LOWER(email) = ?', [agentEmail]);
      let agentId;
      if (existingAgent.length > 0) {
        agentId = existingAgent[0].id;
        console.log(`[Info] L'Agent ${agentEmail} existe déjà (id: ${agentId}).`);
      } else {
        const passwordHash = await bcrypt.hash(agentPassword, 12);
        agentId = `usr_${crypto.randomUUID()}`;
        await conn.query(
          `INSERT INTO users (id, email, password_hash, role, full_name, status, locale)
           VALUES (?, ?, ?, 'agent', 'Agent Master Data', 'ACTIVE', 'fr')`,
          [agentId, agentEmail, passwordHash]
        );
        console.log(`\x1b[32m[Succès]\x1b[0m Compte Agent Master Data créé : ${agentEmail}`);
      }

      // Rattachement aux 3 projets
      for (const proj of projects) {
        await conn.query(
          `INSERT INTO user_projects (user_id, project_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE user_id=user_id`,
          [agentId, proj.id]
        );
      }
    }

    // 4. Manager depuis .env (§12)
    const managerEmail = (config.manager?.email || '').trim().toLowerCase();
    const managerPassword = config.manager?.password;

    if (managerEmail && managerPassword) {
      const [existingManager] = await conn.query('SELECT id FROM users WHERE LOWER(email) = ?', [managerEmail]);
      let managerId;
      if (existingManager.length > 0) {
        managerId = existingManager[0].id;
        console.log(`[Info] Le Manager ${managerEmail} existe déjà (id: ${managerId}).`);
      } else {
        const passwordHash = await bcrypt.hash(managerPassword, 12);
        managerId = `usr_${crypto.randomUUID()}`;
        await conn.query(
          `INSERT INTO users (id, email, password_hash, role, full_name, status, locale)
           VALUES (?, ?, ?, 'manager', 'Manager Validation & Finance', 'ACTIVE', 'fr')`,
          [managerId, managerEmail, passwordHash]
        );
        console.log(`\x1b[32m[Succès]\x1b[0m Compte Manager créé : ${managerEmail}`);
      }

      // Rattachement aux 3 projets
      for (const proj of projects) {
        await conn.query(
          `INSERT INTO user_projects (user_id, project_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE user_id=user_id`,
          [managerId, proj.id]
        );
      }
    }

    console.log('--- Initialisation terminée avec succès ---');
  } catch (err) {
    console.error(`[ERREUR SEED] ${err.message}`);
    process.exit(1);
  } finally {
    await conn.end();
  }
}

seed();
