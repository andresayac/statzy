import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';

/**
 * Encrypts secrets at rest with AES-256-GCM, and signs texts, with the
 * installation's key (SECRET_KEY). While the key is being replaced, the
 * keys it replaces (SECRET_KEY_PREVIOUS) still open what they sealed and
 * still pass what they signed; everything new uses the current key, and
 * `npm run cli -- secret-key reseal` seals again what the old ones sealed.
 */
export class SecretBox {
  readonly #key: Buffer;
  readonly #previous: Buffer[];

  constructor(key: Buffer, previous: readonly Buffer[] = []) {
    for (const k of [key, ...previous]) if (k.length !== 32) throw new Error('SecretBox needs 32-byte keys');
    this.#key = key;
    this.#previous = [...previous];
  }

  /** Whether keys being replaced are still accepted. */
  get rotating(): boolean {
    return this.#previous.length > 0;
  }

  seal(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv);
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return 'v1:' + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
  }

  /**
   * A signature of a text for one purpose (base64url), with a key of its own
   * derived from the installation's: what is signed for one purpose never
   * passes for another.
   */
  mac(purpose: string, text: string): string {
    return macWith(this.#key, purpose, text);
  }

  /** The signatures a text may carry: with the current key first, then with each key being replaced. */
  macs(purpose: string, text: string): string[] {
    return [this.#key, ...this.#previous].map((k) => macWith(k, purpose, text));
  }

  open(sealed: string): string {
    if (!sealed.startsWith('v1:')) throw new Error('Unknown secret format');
    const raw = Buffer.from(sealed.slice(3), 'base64');
    let last: unknown;
    // The current key opens what it sealed; a key being replaced, what it sealed before.
    for (const key of [this.#key, ...this.#previous]) {
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
        decipher.setAuthTag(raw.subarray(12, 28));
        return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
      } catch (err) {
        last = err;
      }
    }
    throw last;
  }
}

function macWith(key: Buffer, purpose: string, text: string): string {
  const derived = createHmac('sha256', key).update(`purpose:${purpose}`).digest();
  return createHmac('sha256', derived).update(text, 'utf8').digest('base64url');
}

/** Personal access tokens. Only the hash is stored; the token is shown once. */
export function newToken(): { token: string; prefix: string; hash: string } {
  const token = 'pt_' + randomBytes(32).toString('base64url');
  return { token, prefix: token.slice(0, 11), hash: hashToken(token) };
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}
