import type { NextConfig } from 'next';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
if (existsSync('local.env')) for (const [key, value] of Object.entries(parseEnv(readFileSync('local.env', 'utf8')))) process.env[key] ??= value;
const config: NextConfig = { experimental: { agentUpgrade: 'security' }, poweredByHeader: false, async headers() { return [{ source: '/:path*', headers: [{key:'X-Content-Type-Options',value:'nosniff'},{key:'X-Frame-Options',value:'DENY'},{key:'Referrer-Policy',value:'strict-origin-when-cross-origin'},{key:'Permissions-Policy',value:'camera=(), microphone=(), geolocation=()'}] }]; } };
export default config;
