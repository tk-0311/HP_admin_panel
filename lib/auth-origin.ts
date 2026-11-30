export function trustedAdminOrigin(
  request: Request,
  configuredOrigin: string,
  deployment: { VERCEL_URL?: string; VERCEL_BRANCH_URL?: string } = {
    VERCEL_URL: process.env.VERCEL_URL,
    VERCEL_BRANCH_URL: process.env.VERCEL_BRANCH_URL,
  },
): string | null {
  const origins = [new URL(configuredOrigin)];
  for (const host of [deployment.VERCEL_URL, deployment.VERCEL_BRANCH_URL]) {
    if (host && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app$/i.test(host)) {
      origins.push(new URL(`https://${host}`));
    }
  }

  // Next.js can expose an internal URL; only accept Host values matching configured origins.
  const host = (request.headers.get('host') ?? new URL(request.url).host).toLowerCase();
  return origins.find((origin) => origin.host === host)?.origin ?? null;
}
