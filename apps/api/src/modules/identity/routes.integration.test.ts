import cookieParser from 'cookie-parser';
import express from 'express';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.WEB_ORIGIN = 'http://localhost:3000';
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/privaops_identity_integration';
process.env.ACCESS_TOKEN_SECRET = 'integration-test-access-token-secret-32';
process.env.ACCESS_TOKEN_TTL_SECONDS = '900';
process.env.REFRESH_TOKEN_TTL_DAYS = '7';

const emailLogs: string[] = [];
const originalInfo = console.info;
const { User, Organization, Membership, EmailActionToken, RefreshSession, MfaChallenge } =
  await import('./models.js');
const { hashEmailActionToken } = await import('./email-token.js');
const { hashRefreshToken } = await import('./tokens.js');
const { encryptTotpSecret, generateTotpSecret } = await import('./totp.js');
const { hashRecoveryCode } = await import('./recovery-codes.js');
const { identityRouter } = await import('./routes.js');

const app = express();
app.set('trust proxy', 'loopback');
app.use(express.json());
app.use(cookieParser());
app.use('/api/v1', identityRouter);
let server: ReturnType<typeof app.listen>;
let baseUrl = '';
let sequence = 0;
let testIp = '198.51.100.10';
let requestSequence = 0;

function post(path: string, body: unknown) {
  return fetch(`${baseUrl}/api/v1${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://localhost:3000', 'x-forwarded-for': testIp },
    body: JSON.stringify(body),
  });
}

async function waitForToken(logOffset: number) {
  await vi.waitFor(() => expect(emailLogs.length).toBeGreaterThan(logOffset), { timeout: 5000 });
  const line = emailLogs.slice(logOffset).find((entry) => entry.includes('token='));
  if (!line) throw new Error('Development email action link was not logged.');
  const match = line.match(/https?:\/\/[^\s]+/);
  if (!match) throw new Error('Development email action URL was not found.');
  return new URL(match[0]).searchParams.get('token') ?? '';
}

async function registerAccount() {
  sequence += 1;
  const email = `identity-integration-${sequence}@example.test`;
  const response = await post('/auth/register', {
    fullName: 'Integration User',
    email,
    password: 'Integration-password-123!',
    organizationName: `Integration Workspace ${sequence}`,
  });
  expect(response.status).toBe(202);
  const user = await User.findOne({ email });
  expect(user).not.toBeNull();
  return { email, user: user! };
}

beforeAll(async () => {
  await mongoose.connect(process.env.MONGODB_URI!, { serverSelectionTimeoutMS: 5000 });
  await Promise.all([
    User.init(), Organization.init(), Membership.init(), EmailActionToken.init(),
    RefreshSession.init(), MfaChallenge.init(),
  ]);
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Integration server did not bind to a TCP port.');
  baseUrl = `http://127.0.0.1:${address.port}`;
  console.info = (...args: unknown[]) => {
    emailLogs.push(args.map(String).join(' '));
  };
});

afterAll(async () => {
  console.info = originalInfo;
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await mongoose.disconnect();
});

beforeEach(async () => {
  testIp = `198.51.100.${10 + (++requestSequence)}`;
  emailLogs.length = 0;
  await Promise.all([
    User.deleteMany({}), Organization.deleteMany({}), Membership.deleteMany({}),
    EmailActionToken.deleteMany({}), RefreshSession.deleteMany({}), MfaChallenge.deleteMany({}),
  ]);
});

describe('MongoDB-backed identity email security workflows', () => {
  it('registers as unverified, blocks login, verifies once, then permits login', async () => {
    const emailLogOffset = emailLogs.length;
    const { email, user } = await registerAccount();
    expect(user.emailVerified).toBe(false);
    expect(await Membership.countDocuments({ userId: user._id, role: 'owner' })).toBe(1);
    const token = await waitForToken(emailLogOffset);

    const blocked = await post('/auth/login', { email, password: 'Integration-password-123!' });
    expect(blocked.status).toBe(403);
    expect((await blocked.json()).error.code).toBe('EMAIL_NOT_VERIFIED');

    const organization = await Organization.findOne({ name: /Integration Workspace/ });
    expect(organization).not.toBeNull();
    const pendingRefreshToken = 'pending-user-refresh-token-value';
    await RefreshSession.create({
      userId: user._id, organizationId: organization!._id,
      tokenHash: hashRefreshToken(pendingRefreshToken),
      expiresAt: new Date(Date.now() + 60_000), revokedAt: null,
    });
    const restore = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: {
        origin: 'http://localhost:3000',
        cookie: `privaops_refresh=${pendingRefreshToken}`,
      },
    });
    expect(restore.status).toBe(401);
    expect((await restore.json()).error.code).toBe('ACCESS_REVOKED');
    expect(await RefreshSession.countDocuments({ userId: user._id })).toBe(0);

    const verified = await post('/auth/email/verify', { token });
    expect(verified.status).toBe(200);
    expect((await verified.json()).data.verified).toBe(true);
    expect((await User.findById(user._id))?.emailVerified).toBe(true);
    expect(await EmailActionToken.countDocuments({ userId: user._id, purpose: 'email_verification' })).toBe(0);

    const replay = await post('/auth/email/verify', { token });
    expect(replay.status).toBe(400);
    const login = await post('/auth/login', { email, password: 'Integration-password-123!' });
    expect(login.status).toBe(200);
    expect(await RefreshSession.countDocuments({ userId: user._id })).toBe(1);
  });

  it('keeps forgot-password responses generic and resets password while revoking refresh and MFA sessions', async () => {
    const { email, user } = await registerAccount();
    await User.updateOne({ _id: user._id }, { $set: { emailVerified: true } });

    const unknown = await post('/auth/password/forgot', { email: 'nobody@example.test' });
    const unknownBody = await unknown.json();
    const emailLogOffset = emailLogs.length;
    const known = await post('/auth/password/forgot', { email });
    const knownBody = await known.json();
    expect(unknown.status).toBe(202);
    expect(known.status).toBe(202);
    expect(knownBody).toEqual(unknownBody);
    const token = await waitForToken(emailLogOffset);

    const organization = await Organization.findOne({ name: /Integration Workspace/ });
    expect(organization).not.toBeNull();
    await RefreshSession.create({
      userId: user._id, organizationId: organization!._id, tokenHash: `refresh-${user._id}`,
      expiresAt: new Date(Date.now() + 60_000), revokedAt: null,
    });
    await MfaChallenge.create({
      tokenId: `challenge-${user._id}`, userId: user._id, organizationId: organization!._id,
      expiresAt: new Date(Date.now() + 60_000),
    });

    const reset = await post('/auth/password/reset', { token, password: 'New-integration-password-456!' });
    expect(reset.status).toBe(200);
    expect((await reset.json()).data.sessionsRevoked).toBe(true);
    expect(await RefreshSession.countDocuments({ userId: user._id })).toBe(0);
    expect(await MfaChallenge.countDocuments({ userId: user._id })).toBe(0);
    expect(await EmailActionToken.countDocuments({ userId: user._id, purpose: 'password_reset' })).toBe(0);

    const oldPasswordLogin = await post('/auth/login', { email, password: 'Integration-password-123!' });
    expect(oldPasswordLogin.status).toBe(401);
    const newPasswordLogin = await post('/auth/login', { email, password: 'New-integration-password-456!' });
    expect(newPasswordLogin.status).toBe(200);
  });

  it('rejects expired password-reset tokens without changing the password', async () => {
    const { user } = await registerAccount();
    await User.updateOne({ _id: user._id }, { $set: { emailVerified: true } });
    const expiredToken = 'expired-token-value-that-is-long-enough-for-validation';
    await EmailActionToken.create({
      userId: user._id, purpose: 'password_reset', tokenHash: hashEmailActionToken(expiredToken),
      expiresAt: new Date(Date.now() - 60_000),
    });
    const response = await post('/auth/password/reset', {
      token: expiredToken, password: 'Another-password-456!',
    });
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe('INVALID_OR_EXPIRED_TOKEN');
    expect(await EmailActionToken.countDocuments({ userId: user._id, purpose: 'password_reset' })).toBe(1);
  });

  it('allows only one concurrent consumer of a password-reset token', async () => {
    const { email, user } = await registerAccount();
    await User.updateOne({ _id: user._id }, { $set: { emailVerified: true } });
    const emailLogOffset = emailLogs.length;
    const forgot = await post('/auth/password/forgot', { email });
    expect(forgot.status).toBe(202);
    const token = await waitForToken(emailLogOffset);

    const attempts = await Promise.all([
      post('/auth/password/reset', { token, password: 'Concurrent-reset-password-111!' }),
      post('/auth/password/reset', { token, password: 'Concurrent-reset-password-222!' }),
    ]);
    expect(attempts.map((response) => response.status).sort()).toEqual([200, 400]);
    expect(await EmailActionToken.countDocuments({ userId: user._id, purpose: 'password_reset' })).toBe(0);
    const firstPassword = await post('/auth/login', { email, password: 'Concurrent-reset-password-111!' });
    const secondPassword = await post('/auth/login', { email, password: 'Concurrent-reset-password-222!' });
    expect([firstPassword.status, secondPassword.status].filter((status) => status === 200)).toHaveLength(1);
  });

  it('rate-limits repeated verification-resend requests without revealing account existence', async () => {
    const unknownEmail = 'not-registered@example.test';
    const responses = await Promise.all(Array.from({ length: 11 }, () =>
      post('/auth/email/verification/resend', { email: unknownEmail }),
    ));
    const statuses = responses.map((response) => response.status).sort((a, b) => a - b);
    expect(statuses).toEqual([...Array(10).fill(202), 429]);
    const limitedResponse = responses.find((response) => response.status === 429)!;
    const limitedBody = await limitedResponse.json();
    expect(limitedBody.error.code).toBe('RATE_LIMITED');
  });


  it('preserves MFA recovery-code login and invalidates a pending MFA challenge after password reset', async () => {
    const { email, user } = await registerAccount();
    const recoveryCode = 'a'.repeat(32);
    await User.updateOne({ _id: user._id }, {
      $set: {
        emailVerified: true,
        totpEnabled: true,
        totpSecretEncrypted: encryptTotpSecret(generateTotpSecret()),
        recoveryCodeHashes: [hashRecoveryCode(recoveryCode)],
      },
    });

    const firstLogin = await post('/auth/login', { email, password: 'Integration-password-123!' });
    expect(firstLogin.status).toBe(202);
    const firstChallenge = (await firstLogin.json()).data.challengeToken as string;
    const mfaLogin = await post('/auth/mfa/verify-login', { challengeToken: firstChallenge, recoveryCode });
    expect(mfaLogin.status).toBe(200);
    expect(await RefreshSession.countDocuments({ userId: user._id })).toBe(1);
    expect((await User.findById(user._id).select('+recoveryCodeHashes'))?.recoveryCodeHashes).toHaveLength(0);

    const nextRecoveryCode = 'b'.repeat(32);
    await User.updateOne({ _id: user._id }, { $set: { recoveryCodeHashes: [hashRecoveryCode(nextRecoveryCode)] } });
    const secondLogin = await post('/auth/login', { email, password: 'Integration-password-123!' });
    expect(secondLogin.status).toBe(202);
    const pendingChallenge = (await secondLogin.json()).data.challengeToken as string;
    const emailLogOffset = emailLogs.length;
    const forgot = await post('/auth/password/forgot', { email });
    expect(forgot.status).toBe(202);
    const resetToken = await waitForToken(emailLogOffset);
    const reset = await post('/auth/password/reset', {
      token: resetToken, password: 'MFA-reset-password-789!',
    });
    expect(reset.status).toBe(200);
    expect(await MfaChallenge.countDocuments({ userId: user._id })).toBe(0);
    expect((await User.findById(user._id).select('+totpEnabled +recoveryCodeHashes'))?.totpEnabled).toBe(true);

    const staleChallenge = await post('/auth/mfa/verify-login', {
      challengeToken: pendingChallenge, recoveryCode: nextRecoveryCode,
    });
    expect(staleChallenge.status).toBe(401);
    expect((await staleChallenge.json()).error.code).toBe('MFA_CHALLENGE_USED');
  });

});
