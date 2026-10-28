import { normalizeSignupDomain } from './signup-domains';

export function normalizeSignupEmail(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Enter a complete email address.');
  const email = value.trim().toLowerCase();
  const parts = email.split('@');
  const local = parts[0];
  if (email.length > 254 || parts.length !== 2 || !local || local.length > 64
    || !/^[a-z0-9.!#$%&'+/=?^_`{|}~-]+$/.test(local)
    || local.startsWith('.') || local.endsWith('.') || local.includes('..')) {
    throw new Error('Enter a valid email address. Wildcards and URLs are not accepted.');
  }
  try {
    if (normalizeSignupDomain(parts[1]) !== parts[1]) throw new Error();
  } catch { throw new Error('Enter a valid email address with a complete domain.'); }
  return email;
}

export function signupEmailPayload(value: unknown): { email: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('email' in value)) throw new Error('Enter an email address.');
  return { email: normalizeSignupEmail(value.email) };
}
