import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/server/config.js';
import {
  hashPassword,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from '../../src/server/auth/session.js';
import {
  generateRecoveryPin,
  hashRecoveryPin,
  sealSecretText,
  signHandoffToken,
  unsealSecretText,
  verifyHandoffToken,
  verifyRecoveryPin,
} from '../../src/server/security/cryptoTokens.js';
import {
  InvalidImageError,
  validateImageUpload,
} from '../../src/server/security/fileValidation.js';

const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

const VALID_JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);

describe('Security primitives & upload hardening', () => {
  it('validates genuine PNG and JPEG magic bytes and assigns UUID filenames', () => {
    const png = validateImageUpload(VALID_PNG_BYTES, 'image/png');
    expect(png.mimeType).toBe('image/png');
    expect(png.extension).toBe('png');
    expect(png.safeFilename).toMatch(/^[0-9a-f-]+\.png$/);

    const jpg = validateImageUpload(VALID_JPEG_BYTES, 'image/jpeg');
    expect(jpg.mimeType).toBe('image/jpeg');
    expect(jpg.extension).toBe('jpg');
  });

  it('rejects disguised SVG/HTML payloads and oversized buffers', () => {
    const fakeSvg = Buffer.from('<svg onload="alert(1)"></svg>', 'utf8');
    expect(() => validateImageUpload(fakeSvg, 'image/png')).toThrow(InvalidImageError);

    expect(() => validateImageUpload(VALID_PNG_BYTES, 'image/jpeg')).toThrow(
      InvalidImageError,
    );

    const tooBig = Buffer.alloc(6 * 1024 * 1024, 0);
    expect(() => validateImageUpload(tooBig, 'image/png')).toThrow(InvalidImageError);
  });

  it('hashes and verifies 6-digit recovery PINs with match-scoped HMAC', () => {
    const secret = 'test-recovery-secret-32-chars-minimum';
    const pin = generateRecoveryPin();
    expect(pin).toMatch(/^\d{6}$/);

    const hash = hashRecoveryPin(pin, 'match-123', secret);
    expect(verifyRecoveryPin(pin, 'match-123', hash, secret)).toBe(true);
    expect(verifyRecoveryPin(pin, 'match-999', hash, secret)).toBe(false);
    expect(verifyRecoveryPin('000000', 'match-123', hash, secret)).toBe(false);
  });

  it('seals and unseals PIN secrets with AES-256-GCM and verifies signed handoff tokens', () => {
    const secret = 'test-recovery-secret-32-chars-minimum';
    const sealed = sealSecretText('482910', secret);
    expect(sealed).not.toContain('482910');
    expect(unsealSecretText(sealed, secret)).toBe('482910');
    expect(unsealSecretText(sealed, 'wrong-secret')).toBeNull();

    const future = new Date(Date.now() + 60_000).toISOString();
    const token = signHandoffToken(
      {
        matchId: 'match-1',
        claimantUserId: 'user-1',
        tokenId: 'tok-1',
        expiresAt: future,
      },
      secret,
    );
    const verified = verifyHandoffToken(token, secret);
    expect(verified?.matchId).toBe('match-1');
    expect(verifyHandoffToken(`${token}tampered`, secret)).toBeNull();

    const expiredToken = signHandoffToken(
      {
        matchId: 'match-1',
        claimantUserId: 'user-1',
        tokenId: 'tok-2',
        expiresAt: new Date(Date.now() - 10_000).toISOString(),
      },
      secret,
    );
    expect(verifyHandoffToken(expiredToken, secret)).toBeNull();
  });

  it('hashes passwords via scrypt and verifies signed session tokens', () => {
    const hash = hashPassword('CorrectHorseBattery99!');
    expect(verifyPassword('CorrectHorseBattery99!', hash)).toBe(true);
    expect(verifyPassword('WrongPassword', hash)).toBe(false);

    const secret = 'session-secret-32-chars-minimum!';
    const tok = signSessionToken(
      { userId: 'u-1', role: 'member', exp: Date.now() + 30_000 },
      secret,
    );
    expect(verifySessionToken(tok, secret)?.userId).toBe('u-1');
    expect(verifySessionToken(tok, 'other-secret')).toBeNull();
  });

  it('rejects missing/placeholder/identical secrets and disables demo users in production (R02 & R15)', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        SESSION_SECRET: 'replace-with-strong-random-32-plus-char-secret',
        RECOVERY_TOKEN_SECRET: 'valid-production-recovery-secret-32-chars!',
      } as NodeJS.ProcessEnv),
    ).toThrow(/SESSION_SECRET/i);

    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        SESSION_SECRET: 'identical-production-secret-minimum-32-chars!!',
        RECOVERY_TOKEN_SECRET: 'identical-production-secret-minimum-32-chars!!',
      } as NodeJS.ProcessEnv),
    ).toThrow(/distinct/i);

    const prodCfg = loadConfig({
      NODE_ENV: 'production',
      SESSION_SECRET: 'prod-session-secret-a1b2c3d4e5f6g7h8i9j0k1',
      RECOVERY_TOKEN_SECRET: 'prod-recovery-secret-z9y8x7w6v5u4t3s2r1q0',
      ENABLE_DEMO_USERS: 'true',
    } as NodeJS.ProcessEnv);
    expect(prodCfg.isProduction).toBe(true);
    expect(prodCfg.enableDemoUsers).toBe(false);
  });
});
