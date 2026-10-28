export function normalizeSignupDomain(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Enter an email domain such as columbia.edu.');
  const domain = value.trim().toLowerCase().replace(/^@/, '');
  const labels = domain.split('.');
  if (domain.length > 253 || labels.length < 2 || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    || labels.at(-1)!.length < 2 || /^[0-9]+$/.test(labels.at(-1)!)) {
    throw new Error('Enter a valid email domain, without an email address, URL, or wildcard.');
  }
  return domain;
}

export function signupDomainPayload(value: unknown): { domain: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('domain' in value)) throw new Error('Enter an email domain.');
  return { domain: normalizeSignupDomain(value.domain) };
}

export function signupPolicyPayload(value: unknown): { restrict_signup: boolean } {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('restrictSignup' in value) || typeof value.restrictSignup !== 'boolean') throw new Error('Choose whether signup domain restrictions are enabled.');
  return { restrict_signup: value.restrictSignup };
}
