import { describe, expect, it } from 'vitest';
import { pool } from '../../src/db/pool.js';
import { ADMIN, ANALYST, api, ASHA, bearer, freshCustomer, MEERA, PASSWORD, reauth, SUPPORT } from '../helpers.js';

const login = (email: string, password = PASSWORD) => api().post('/api/v1/auth/login').send({ email, password });

describe('identity and authorization', () => {
  it('customers sign in with a password; passwords are stored only as bcrypt hashes', async () => {
    const res = await login(ASHA);
    expect(res.status).toBe(200);
    expect(res.body.data.user).toMatchObject({ email: ASHA, role: 'customer' });
    const { rows } = await pool.query('SELECT password_hash FROM users WHERE email = $1', [ASHA]);
    expect(rows[0].password_hash).toMatch(/^\$2[aby]\$/);
    expect(rows[0].password_hash).not.toContain(PASSWORD);
  });

  it('staff must complete the simulated MFA step; wrong codes are counted', async () => {
    const step1 = await login(SUPPORT);
    expect(step1.body.data).toMatchObject({ mfaRequired: true, channel: 'sms' });
    expect(step1.body.data.accessToken).toBeUndefined();
    const wrong = await api()
      .post('/api/v1/auth/mfa/verify')
      .send({ challengeId: step1.body.data.challengeId, code: step1.body.data.devCode === '999999' ? '000000' : '999999' });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.details.attemptsLeft).toBe(4);
    const ok = await api()
      .post('/api/v1/auth/mfa/verify')
      .send({ challengeId: step1.body.data.challengeId, code: step1.body.data.devCode });
    expect(ok.body.data.user.role).toBe('support_agent');
    const reuse = await api()
      .post('/api/v1/auth/mfa/verify')
      .send({ challengeId: step1.body.data.challengeId, code: step1.body.data.devCode });
    expect(reuse.body.error.code).toBe('MFA_ALREADY_USED');
    const stored = await pool.query('SELECT code_hash FROM mfa_challenges WHERE id = $1', [step1.body.data.challengeId]);
    expect(stored.rows[0].code_hash).not.toBe(step1.body.data.devCode);
  });

  it('locks the account after 5 wrong passwords', async () => {
    const c = await freshCustomer(0);
    for (let i = 0; i < 5; i++) expect((await login(c.email, 'Wrong-password-1')).status).toBe(401);
    const locked = await login(c.email);
    expect(locked.status).toBe(423);
    expect(locked.body.error.code).toBe('ACCOUNT_LOCKED');
  });

  it('gives the same answer for unknown emails and wrong passwords', async () => {
    const a = await login('nobody@fincore.test');
    const b = await login(MEERA, 'Wrong-password-1');
    expect(a.body.error.code).toBe(b.body.error.code);
    expect(a.body.error.message).toBe(b.body.error.message);
  });

  it('rotates refresh tokens and revokes the session when an old one is replayed', async () => {
    const first = await login(MEERA);
    const r1 = first.body.data.refreshToken;
    const second = await api().post('/api/v1/auth/refresh').send({ refreshToken: r1 });
    expect(second.status).toBe(200);
    await pool.query(
      `UPDATE refresh_tokens SET rotated_at = now() - interval '1 hour' WHERE token_hash = encode(sha256($1::bytea), 'hex')`,
      [r1],
    );
    const replay = await api().post('/api/v1/auth/refresh').send({ refreshToken: r1 });
    expect(replay.body.error.code).toBe('TOKEN_REUSED');
    const after = await api().get('/api/v1/auth/me').set('Authorization', `Bearer ${second.body.data.accessToken}`);
    expect(after.body.error.code).toBe('SESSION_REVOKED');
  });

  it('logout revokes the access token immediately', async () => {
    const s = await login(MEERA);
    const h = { Authorization: `Bearer ${s.body.data.accessToken}` };
    expect((await api().get('/api/v1/auth/me').set(h)).status).toBe(200);
    await api().post('/api/v1/auth/logout').set(h).send({});
    expect((await api().get('/api/v1/auth/me').set(h)).status).toBe(401);
  });

  it('sensitive actions need a fresh password; a wrong password does not unlock them', async () => {
    const c = await freshCustomer(0);
    const h = await bearer(c.email);
    await pool.query(`UPDATE sessions SET reauth_at = NULL WHERE user_id = $1`, [c.userId]);
    const blocked = await api().post('/api/v1/beneficiaries').set(h).send({ accountNumber: 'FC1000000001', nickname: 'Asha' });
    expect(blocked.body.error.code).toBe('REAUTH_REQUIRED');
    expect((await api().post('/api/v1/auth/reauth').set(h).send({ password: 'nope' })).status).toBe(401);
    await reauth(c.email);
    const ok = await api().post('/api/v1/beneficiaries').set(h).send({ accountNumber: 'FC1000000001', nickname: 'Asha' });
    expect(ok.status).toBe(201);
    expect(ok.body.data.holderName).toBe('Asha V.'); // name partly masked
    const dup = await api().post('/api/v1/beneficiaries').set(h).send({ accountNumber: 'FC1000000001', nickname: 'Asha again' });
    expect(dup.body.error.code).toBe('BENEFICIARY_EXISTS');
    const unknown = await api().post('/api/v1/beneficiaries').set(h).send({ accountNumber: 'FC9999999999', nickname: 'Ghost' });
    expect(unknown.body.error.code).toBe('ACCOUNT_NOT_FOUND');
  });

  it('password change needs reauth, enforces strength and signs out other sessions', async () => {
    const c = await freshCustomer(0);
    const other = await login(c.email);
    const h = await bearer(c.email);
    const weak = await api().post('/api/v1/auth/change-password').set(h).send({ newPassword: 'short' });
    expect(weak.status).toBe(400);
    const ok = await api().post('/api/v1/auth/change-password').set(h).send({ newPassword: 'A-much-better-passw0rd' });
    expect(ok.body.data.otherSessionsRevoked).toBeGreaterThanOrEqual(1);
    expect((await api().get('/api/v1/auth/me').set('Authorization', `Bearer ${other.body.data.accessToken}`)).status).toBe(401);
  });

  it('role changes by the platform admin take effect immediately and are audited', async () => {
    const c = await freshCustomer(0);
    const h = await bearer(c.email);
    expect((await api().get('/api/v1/ops/customers').set(h)).status).toBe(403);
    await reauth(ADMIN);
    const res = await api()
      .patch(`/api/v1/ops/users/${c.userId}`)
      .set(await bearer(ADMIN))
      .send({ role: 'support_agent' });
    expect(res.body.data).toMatchObject({ role: 'support_agent', mfa_enabled: true });
    expect((await api().get('/api/v1/auth/me').set(h)).status).toBe(401); // sessions revoked on role change
    const audit = await pool.query(`SELECT action FROM audit_events WHERE entity_id = $1`, [c.userId]);
    expect(audit.rows.map((r) => r.action)).toContain('user.updated');
  });

  it('rejects missing, forged and tampered tokens', async () => {
    expect((await api().get('/api/v1/wallets')).status).toBe(401);
    expect((await api().get('/api/v1/wallets').set('Authorization', 'Bearer abc.def.ghi')).body.error.code).toBe('TOKEN_INVALID');
    const token = (await bearer(ANALYST)).Authorization.slice(7);
    const [h, p, s] = token.split('.');
    const forged = JSON.parse(Buffer.from(p!, 'base64url').toString());
    forged.role = 'platform_admin';
    const tampered = `${h}.${Buffer.from(JSON.stringify(forged)).toString('base64url')}.${s}`;
    expect((await api().get('/api/v1/ops/users').set('Authorization', `Bearer ${tampered}`)).status).toBe(401);
  });
});
