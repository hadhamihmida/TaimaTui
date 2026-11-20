import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import app from '../src/app.js';
import config from '../src/config.js';

describe('Admin Users Management & Internal Roles Login (Phase 2)', () => {
  let adminToken;
  let testCreatedUserId;

  beforeAll(async () => {
    // Connexion Admin
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({
        email: config.admin.email,
        password: config.admin.password,
      });

    expect(res.status).toBe(200);
    adminToken = res.body.accessToken;
  });

  it('1. Connexion réelle de l\'Agent (seed .env) avec récupération de son profil et de ses projets', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({
        email: config.agent.email,
        password: config.agent.password,
      });

    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe('agent');
    expect(res.body.user.email).toBe(config.agent.email.toLowerCase());
    expect(res.body.user.projectScope).toEqual(expect.arrayContaining(['WESTERN', 'NORDIC', 'TGBST']));
  });

  it('2. Connexion réelle du Manager (seed .env) avec récupération de son profil', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({
        email: config.manager.email,
        password: config.manager.password,
      });

    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe('manager');
    expect(res.body.user.email).toBe(config.manager.email.toLowerCase());
    expect(res.body.user.projectScope).toEqual(expect.arrayContaining(['WESTERN', 'NORDIC', 'TGBST']));
  });

  it('3. L\'Administrateur crée un nouveau compte interne Agent avec mot de passe temporaire', async () => {
    const res = await request(app)
      .post('/api/v1/admin/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        fullName: 'Claire Agent Interne',
        email: `agent_new_${Date.now()}@tui-test.com`,
        role: 'agent',
        projects: ['WESTERN', 'NORDIC'],
        temporaryPassword: 'TempPassword!2026Secure',
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.user.role).toBe('agent');
    expect(res.body.user.mustChangePassword).toBe(true);
    expect(res.body.user.projects).toEqual(expect.arrayContaining(['WESTERN', 'NORDIC']));
    testCreatedUserId = res.body.user.id;
  });

  it('4. L\'Administrateur modifie le rôle d\'un utilisateur (agent -> manager)', async () => {
    const res = await request(app)
      .patch(`/api/v1/admin/users/${testCreatedUserId}/role`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ role: 'manager' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  it('5. L\'Administrateur met à jour les projets assignés', async () => {
    const res = await request(app)
      .put(`/api/v1/admin/users/${testCreatedUserId}/projects`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ projects: ['TGBST'] });

    expect(res.status).toBe(200);
    expect(res.body.projects).toEqual(['TGBST']);
  });

  it('6. L\'Administrateur désactive puis réactive le compte', async () => {
    const resDisable = await request(app)
      .patch(`/api/v1/admin/users/${testCreatedUserId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'DISABLED' });

    expect(resDisable.status).toBe(200);

    const resEnable = await request(app)
      .patch(`/api/v1/admin/users/${testCreatedUserId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'ACTIVE' });

    expect(resEnable.status).toBe(200);
  });
});
