import crypto from 'node:crypto';

export interface RecoveryHandoffPayload {
  matchId: string;
  claimantUserId: string;
  tokenId: string;
  expiresAt: string;
}

export function generateRecoveryPin(): string {
  return crypto.randomInt(100000, 1000000).toString();
}

export function hashRecoveryPin(pin: string, matchId: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(`${matchId}:${pin}`).digest('hex');
}

export function verifyRecoveryPin(
  pin: string,
  matchId: string,
  expectedHash: string,
  secret: string,
): boolean {
  if (!/^\d{6}$/.test(pin) || !expectedHash) return false;
  const candidate = hashRecoveryPin(pin, matchId, secret);
  const a = Buffer.from(candidate, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function deriveAesKey(secret: string): Buffer {
  return crypto.createHash('sha256').update(secret).digest();
}

export function sealSecretText(plaintext: string, secret: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveAesKey(secret), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${authTag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function unsealSecretText(sealed: string, secret: string): string | null {
  const parts = sealed.split('.');
  if (parts.length !== 3) return null;
  const [ivB64, tagB64, dataB64] = parts;
  if (!ivB64 || !tagB64 || !dataB64) return null;
  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      deriveAesKey(secret),
      Buffer.from(ivB64, 'base64url'),
    );
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64url')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function signHandoffToken(payload: RecoveryHandoffPayload, secret: string): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', secret)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${signature}`;
}

export function verifyHandoffToken(
  token: string,
  secret: string,
  now = new Date(),
): RecoveryHandoffPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(encoded)
    .digest('base64url');

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    ) as RecoveryHandoffPayload;

    if (!parsed.matchId || !parsed.claimantUserId || !parsed.tokenId || !parsed.expiresAt) {
      return null;
    }

    if (new Date(parsed.expiresAt).getTime() <= now.getTime()) {
      return null;
    }

    return parsed;
  } catch {
    return null;
  }
}
