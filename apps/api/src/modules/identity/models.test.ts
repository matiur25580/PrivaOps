import { describe, expect, it } from 'vitest';
import { EmailActionToken, MfaChallenge, User } from './models.js';

describe('account security persistence schemas', () => {
  it('stores only a unique, non-selectable email action token hash with TTL expiry', () => {
    const tokenHash = EmailActionToken.schema.path('tokenHash');
    expect(tokenHash.options.select).toBe(false);
    expect(tokenHash.options.unique).toBe(true);
    expect(EmailActionToken.schema.path('expiresAt').options.expires).toBe(0);
    expect(EmailActionToken.schema.path('purpose').options.enum).toEqual(['email_verification', 'password_reset']);
  });

  it('keeps existing accounts verified unless explicitly marked pending', () => {
    expect((User.schema.path('emailVerified') as unknown as { defaultValue?: unknown }).defaultValue).toBe(true);
  });

  it('stores expiring MFA challenges so password reset can revoke pending challenges', () => {
    expect(MfaChallenge.schema.path('expiresAt').options.expires).toBe(0);
    expect(MfaChallenge.schema.path('tokenId').options.select).toBe(false);
  });
});
