import cookieParser from 'cookie-parser';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  userFindOne: vi.fn(), userCreate: vi.fn(), userFindOneAndUpdate: vi.fn(),
  organizationCreate: vi.fn(), organizationDeleteOne: vi.fn(), organizationFindOne: vi.fn(),
  membershipCreate: vi.fn(), membershipFindOne: vi.fn(),
  actionTokenCreate: vi.fn(), actionTokenDeleteMany: vi.fn(), actionTokenFindOneAndDelete: vi.fn(),
  refreshCreate: vi.fn(), refreshDeleteMany: vi.fn(), refreshFindOneAndDelete: vi.fn(), refreshDeleteOne: vi.fn(),
  mfaCreate: vi.fn(), mfaDeleteMany: vi.fn(), mfaFindOneAndDelete: vi.fn(),
  sendEmail: vi.fn(), createActionToken: vi.fn(), hashActionToken: vi.fn(),
  argonHash: vi.fn(), verifyPassword: vi.fn(),
  createAccessToken: vi.fn(), createRefreshToken: vi.fn(), hashRefreshToken: vi.fn(),
  getRefreshCookieOptions: vi.fn(), createMfaChallengeToken: vi.fn(), verifyMfaChallengeToken: vi.fn(),
  buildOtpAuthUri: vi.fn(), decryptTotpSecret: vi.fn(), encryptTotpSecret: vi.fn(),
  generateTotpSecret: vi.fn(), verifyTotp: vi.fn(), generateRecoveryCodes: vi.fn(), hashRecoveryCode: vi.fn(),
}));

vi.mock('./models.js', () => ({
  User: { findOne: mocks.userFindOne, create: mocks.userCreate, findOneAndUpdate: mocks.userFindOneAndUpdate },
  Organization: { create: mocks.organizationCreate, deleteOne: mocks.organizationDeleteOne, findOne: mocks.organizationFindOne },
  Membership: { create: mocks.membershipCreate, findOne: mocks.membershipFindOne },
  EmailActionToken: { create: mocks.actionTokenCreate, deleteMany: mocks.actionTokenDeleteMany, findOneAndDelete: mocks.actionTokenFindOneAndDelete },
  RefreshSession: { create: mocks.refreshCreate, deleteMany: mocks.refreshDeleteMany, findOneAndDelete: mocks.refreshFindOneAndDelete, deleteOne: mocks.refreshDeleteOne },
  MfaChallenge: { create: mocks.mfaCreate, deleteMany: mocks.mfaDeleteMany, findOneAndDelete: mocks.mfaFindOneAndDelete },
}));
vi.mock('./email.js', () => ({
  createEmailActionToken: mocks.createActionToken,
  hashEmailActionToken: mocks.hashActionToken,
  sendAccountActionEmail: mocks.sendEmail,
}));
vi.mock('./password.js', () => ({ verifyPassword: mocks.verifyPassword }));
vi.mock('argon2', () => ({ default: { hash: mocks.argonHash, argon2id: 2 } }));
vi.mock('./tokens.js', () => ({
  createAccessToken: mocks.createAccessToken,
  createMfaChallengeToken: mocks.createMfaChallengeToken,
  createRefreshToken: mocks.createRefreshToken,
  getRefreshCookieOptions: mocks.getRefreshCookieOptions,
  hashRefreshToken: mocks.hashRefreshToken,
  verifyMfaChallengeToken: mocks.verifyMfaChallengeToken,
}));
vi.mock('./middleware.js', () => ({
  authenticate: (_request: unknown, _response: unknown, next: () => void) => next(),
  requireOrganizationScope: (_request: unknown, _response: unknown, next: () => void) => next(),
  requirePermission: () => (_request: unknown, _response: unknown, next: () => void) => next(),
}));
vi.mock('./totp.js', () => ({
  buildOtpAuthUri: mocks.buildOtpAuthUri,
  decryptTotpSecret: mocks.decryptTotpSecret,
  encryptTotpSecret: mocks.encryptTotpSecret,
  generateTotpSecret: mocks.generateTotpSecret,
  verifyTotp: mocks.verifyTotp,
}));
vi.mock('./recovery-codes.js', () => ({
  generateRecoveryCodes: mocks.generateRecoveryCodes,
  hashRecoveryCode: mocks.hashRecoveryCode,
}));

process.env.NODE_ENV = 'test';
process.env.WEB_ORIGIN = 'http://localhost:3000';
process.env.ACCESS_TOKEN_SECRET = 'test-only-access-token-secret-with-32-chars';

const { identityRouter } = await import('./routes.js');
const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/api/v1', identityRouter);
let server: ReturnType<typeof app.listen>;
let baseUrl = '';

function post(path: string, body: unknown) {
  return fetch(`${baseUrl}/api/v1${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
    body: JSON.stringify(body),
  });
}

function queryResult<T>(value: T) {
  return { select: vi.fn().mockResolvedValue(value) };
}

beforeAll(async () => {
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind to a TCP port.');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.actionTokenDeleteMany.mockResolvedValue({ deletedCount: 1 });
  mocks.actionTokenCreate.mockResolvedValue({});
  mocks.sendEmail.mockResolvedValue(undefined);
  mocks.createActionToken.mockReturnValue({ token: 'a'.repeat(43), tokenHash: 'b'.repeat(64) });
  mocks.hashActionToken.mockImplementation((token: string) => `sha256:${token}`);
  mocks.argonHash.mockResolvedValue('argon2id-hash');
  mocks.verifyPassword.mockResolvedValue(true);
  mocks.getRefreshCookieOptions.mockReturnValue({ httpOnly: true, sameSite: 'strict' });
  mocks.createRefreshToken.mockReturnValue('opaque-refresh-token');
  mocks.hashRefreshToken.mockReturnValue('refresh-token-hash');
  mocks.createAccessToken.mockResolvedValue('access-token');
});

describe('email verification and password recovery HTTP workflows', () => {
  it('creates a pending account without issuing an authenticated session', async () => {
    mocks.userFindOne.mockReturnValue(queryResult(null));
    mocks.userCreate.mockResolvedValue({ _id: 'user-1', fullName: 'Test User', email: 'new@example.com' });
    mocks.organizationCreate.mockResolvedValue({ _id: 'org-1' });
    mocks.membershipCreate.mockResolvedValue({});
    const response = await post('/auth/register', {
      fullName: 'Test User', email: 'new@example.com', password: 'a-secure-password-123', organizationName: 'Test Workspace',
    });
    expect(response.status).toBe(202);
    expect((await response.json()).data.emailVerificationRequired).toBe(true);
    expect(mocks.userCreate).toHaveBeenCalledWith(expect.objectContaining({ emailVerified: false }));
    expect(mocks.refreshCreate).not.toHaveBeenCalled();
  });

  it('returns the same forgot-password response for known and unknown accounts', async () => {
    mocks.userFindOne.mockReturnValue(queryResult(null));
    const unknown = await post('/auth/password/forgot', { email: 'unknown@example.com' });
    const unknownBody = await unknown.json();
    mocks.userFindOne.mockReturnValue(queryResult({ _id: 'user-1', fullName: 'Test User', email: 'known@example.com' }));
    const known = await post('/auth/password/forgot', { email: 'known@example.com' });
    const knownBody = await known.json();
    expect(unknown.status).toBe(202);
    expect(known.status).toBe(202);
    expect(knownBody).toEqual(unknownBody);
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('consumes an email-verification token once and rejects replay', async () => {
    mocks.actionTokenFindOneAndDelete
      .mockResolvedValueOnce({ userId: 'user-1' })
      .mockResolvedValueOnce(null);
    mocks.userFindOneAndUpdate.mockResolvedValue({ _id: 'user-1' });
    const first = await post('/auth/email/verify', { token: 'v'.repeat(43) });
    const second = await post('/auth/email/verify', { token: 'v'.repeat(43) });
    expect(first.status).toBe(200);
    expect((await first.json()).data.verified).toBe(true);
    expect(second.status).toBe(400);
    expect(mocks.actionTokenFindOneAndDelete).toHaveBeenCalledTimes(2);
  });

  it('hashes a new password and revokes refresh sessions and pending MFA challenges', async () => {
    mocks.actionTokenFindOneAndDelete.mockResolvedValue({ userId: 'user-1' });
    mocks.userFindOneAndUpdate.mockResolvedValue({ _id: 'user-1' });
    mocks.refreshDeleteMany.mockResolvedValue({ deletedCount: 2 });
    mocks.mfaDeleteMany.mockResolvedValue({ deletedCount: 1 });
    const response = await post('/auth/password/reset', { token: 'r'.repeat(43), password: 'a-different-secure-password-456' });
    expect(response.status).toBe(200);
    expect(mocks.argonHash).toHaveBeenCalledWith('a-different-secure-password-456', expect.objectContaining({ type: 2, memoryCost: 19456, timeCost: 2 }));
    expect(mocks.refreshDeleteMany).toHaveBeenCalledWith({ userId: 'user-1' });
    expect(mocks.mfaDeleteMany).toHaveBeenCalledWith({ userId: 'user-1' });
    expect((await response.json()).data.sessionsRevoked).toBe(true);
  });

  it('blocks an unverified account before membership or session creation', async () => {
    mocks.userFindOne.mockReturnValue(queryResult({
      _id: 'user-1', fullName: 'Test User', email: 'pending@example.com', passwordHash: 'stored-hash', emailVerified: false,
    }));
    const response = await post('/auth/login', { email: 'pending@example.com', password: 'correct-password' });
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe('EMAIL_NOT_VERIFIED');
    expect(mocks.refreshCreate).not.toHaveBeenCalled();
    expect(mocks.membershipFindOne).not.toHaveBeenCalled();
  });
});
