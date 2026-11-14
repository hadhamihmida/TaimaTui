import request from 'supertest';
import { describe, it, expect, beforeEach } from 'vitest';
import app from '../src/app.js';
import { resetStore } from '../src/db/store.js';

beforeEach(() => {
  resetStore();
});

describe('auth routes', () => {
  it('registers a requester account', async () => {
    const res = await request(app)
      .post('/api/v1/auth/register')
      .send({
        fullName: 'Réseau Test',
        email: 'requester@example.com',
        password: 'StrongPass!123',
        projectScope: ['WESTERN'],
      });

    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('REQUESTER');
    expect(res.body.user.status).toBe('PENDING_APPROVAL');
  });

  it('rejects incorrect login credentials with a generic error', async () => {
    await request(app).post('/api/v1/auth/register').send({
      fullName: 'Réseau Test',
      email: 'requester@example.com',
      password: 'StrongPass!123',
      projectScope: ['WESTERN'],
    });

    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'requester@example.com', password: 'WrongPass!123' });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });
});
