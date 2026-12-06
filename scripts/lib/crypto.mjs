// Public IDs and sealed references.
// - publicId: non-reversible ID shown on the website and GitHub (HMAC of the Jira issue ID).
// - seal/unseal: AES-256-GCM, so the Jira issue ID can be stored in public places
//   (store branch, GitHub issue marker) without being readable.
import { createHmac, createCipheriv, createDecipheriv, randomBytes, hkdfSync } from 'node:crypto';

const keyFor = (secret, info) => Buffer.from(hkdfSync('sha256', secret, 'public-roadmap', info, 32));

export function publicId(secret, jiraId) {
  return createHmac('sha256', keyFor(secret, 'id')).update(String(jiraId)).digest('hex').slice(0, 16);
}

export function seal(secret, text) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFor(secret, 'seal'), iv);
  const enc = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64url');
}

export function unseal(secret, token) {
  const raw = Buffer.from(token, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', keyFor(secret, 'seal'), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}
