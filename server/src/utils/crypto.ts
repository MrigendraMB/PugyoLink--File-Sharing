import crypto from 'crypto';

export function generateOpaqueToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexKey] = parts;
  if (!salt || !hexKey) return false;
  const keyBuf = Buffer.from(hexKey, 'hex');
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  if (keyBuf.length !== derived.length) return false;
  return crypto.timingSafeEqual(keyBuf, derived);
}

function deriveAesKey(secret: string, purpose: string): Buffer {
  return crypto.createHash('sha256').update(`${purpose}:${secret}`, 'utf8').digest();
}

export function encryptPresignedUrl(plaintextUrl: string, secret: string): string {
  const key = deriveAesKey(secret, 'presigned-url');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintextUrl, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptPresignedUrl(ciphertext: string, secret: string): string | null {
  try {
    const parts = ciphertext.split('.');
    if (parts.length !== 3) return null;
    const [ivStr, tagStr, dataStr] = parts;
    const key = deriveAesKey(secret, 'presigned-url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivStr, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagStr, 'base64url'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataStr, 'base64url')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function signHmacEnvelope(payload: string, secret: string): string {
  const sig = crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyHmacEnvelope(envelope: string, secret: string): string | null {
  const idx = envelope.lastIndexOf('.');
  if (idx <= 0) return null;
  const payload = envelope.slice(0, idx);
  const sig = envelope.slice(idx + 1);
  const expectedSig = crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('base64url');
  if (!timingSafeEqualStr(sig, expectedSig)) return null;
  return payload;
}

export function signShareUnlockToken(
  shareId: string,
  tokenHash: string,
  secret: string,
  ttlSeconds = 300
): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = Buffer.from(JSON.stringify({ s: shareId, h: tokenHash, exp }), 'utf8').toString('base64url');
  return signHmacEnvelope(payload, secret);
}

export function verifyShareUnlockToken(
  token: string | undefined,
  expectedShareId: string,
  expectedTokenHash: string,
  secret: string
): boolean {
  if (!token) return false;
  const payload = verifyHmacEnvelope(token, secret);
  if (!payload) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      s?: string;
      h?: string;
      exp?: number;
    };
    if (parsed.s !== expectedShareId || parsed.h !== expectedTokenHash) return false;
    if (!parsed.exp || Math.floor(Date.now() / 1000) > parsed.exp) return false;
    return true;
  } catch {
    return false;
  }
}
