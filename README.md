# Humor Project Admin Dashboard

The admin dashboard shares the Humor Project application's Supabase project and accounts. Every new account is a normal user. Only a project owner can promote an account to `admin`; neither sign-up metadata nor profile editing can grant admin access. The dashboard uses the same profile and caption records as the main app.

## Configure the shared Supabase project

1. Apply [`20261003000000_add_user_roles_and_admin_dashboard.sql`](../HumorProject_Hello_World/hello-world/supabase/migrations/20261003000000_add_user_roles_and_admin_dashboard.sql) to the same Supabase project used by `HumorProject_Hello_World/hello-world`. Existing app migrations should already be applied; do not rerun them.
2. Enable Google as a Supabase Auth provider. Add callback URL patterns that allow the PKCE flow ID query parameter to Supabase Auth's allowed redirect URLs: `http://localhost:4300/auth/callback*` for local development and `https://your-admin-host/auth/callback*` in production. The app's `SUPABASE_CALLBACK_URL` must still be the complete callback URL without a wildcard or query string.
3. Apply [`admin-image-caption-generation.sql`](./database/admin-image-caption-generation.sql) and [`operations-telemetry.sql`](./database/operations-telemetry.sql) to the shared Supabase project. The humor app's `caption-images` bucket and image-upload migration must also be installed.
4. Set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` in the admin app's server environment. Set `GEMINI_API_KEY` and `GEMINI_MODEL` there as well to enable image-based caption generation. The app also accepts `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. In production, set `SUPABASE_CALLBACK_URL` to the complete HTTPS URL, such as `https://hpadminpanel-theta.vercel.app/auth/callback`; do not omit the `https://` scheme.
5. Set `NEXT_PUBLIC_ADMIN_PANEL_URL` in the main app's environment to the admin app's origin (for example, `http://localhost:4300`). Admins see a dashboard link in their account menu; regular users do not.
6. Use **Node 22 LTS** (`nvm use` reads `.nvmrc`), then run `npm ci`. Run `npm run dev` for development, or `npm run build && npm start` for production. Both admin commands use port **4300**. Visit `http://localhost:4300`.

Standard Next.js `.env.local` files are supported. The existing ignored `local.env` is also loaded, without overriding existing environment variables. Do not commit environment files. In production use HTTPS and set `NODE_ENV=production`, which marks the session cookies Secure.

## Promote the first admin

First, create a normal account in the main app and confirm its email. As the Supabase project owner, promote that existing account in SQL Editor by replacing the email with its verified address:

```sql
update public.profiles as profile
set role = 'admin'
from auth.users as auth_user
where profile.user_id = auth_user.id
  and lower(auth_user.email) = lower('you@example.com');
```

The admin can then sign in to the dashboard with Google using the promoted Supabase account. The admin dashboard requires Google to be linked to that same account; email/password-only accounts cannot sign in to it until a Google identity has been linked. To demote an admin, run the same query with `role = 'user'`. The project owner remains the only role manager.

## Security and behavior

- Supabase Auth uses Google OAuth with PKCE flow IDs and Supabase SSR's chunked HttpOnly cookies for per-flow OAuth state and access/refresh tokens, so overlapping sign-in attempts cannot overwrite each other's verifier and sign-in works across serverless instances. The Auth redirect allow-list must accept the `sb_flow_id` query parameter. A proxy refreshes the Supabase session; server pages and API routes independently verify the user and admin role. Mutations use a separate HttpOnly CSRF cookie.
- `profiles.role` defaults to `user`; authenticated clients can read their role but cannot update it. The migration exposes a database function that checks the current user's role, and admin dashboard functions independently check that role before returning private data or changing generations.
- The admin dashboard can view up to 1,000 recent profiles, 500 recent generations, 500 recent votes, and activity analytics. It can create, edit, and delete captions stored in `public.ai_generations`. It does not expose individual vote identities to normal users or make private prompts public.
- New admin captions use an uploaded photo as Gemini's source and offer three generated options to choose from. The selected caption and photo are attached to the shared public feed; photos are limited to JPEG, PNG, or WebP up to 3 MiB. Image bytes are validated before they are sent to Gemini or uploaded to the private `caption-images` bucket.
- The Operations view displays request totals, failure rates, p50/p95/p99 durations by route and method, AI caption-generation outcomes by model, and common error categories/provider status codes for the last 24 hours or 7 days. The Humor Project's authenticated server actions record aggregate telemetry through `record_app_telemetry`; no user IDs, request bodies, prompts, captions, image data, or tokens are collected. Events older than 30 days are pruned opportunistically. Data is limited to instrumented authenticated operations and is not a complete public traffic log.
- `/admin` authenticates before rendering; every `/api/*` handler re-checks the database role, including unknown routes and mutations. Media writes and logout require the session CSRF token and reject mismatched Origin headers. The app never uses a service-role key or client-side authorization bypass.
- OAuth state, PKCE verifiers, and Supabase sessions are persisted in secure, HttpOnly cookies rather than process memory, allowing the dashboard to run on serverless or multi-instance hosting.

## Validation

```sh
npm run build
npm run typecheck
npm test
```

`npm test` runs validation unit checks and starts the production Next server on port 4300 against a local mock Supabase HTTP service. Build first and keep port 4300 free. The mock tests cover Google PKCE, replay/invalid callbacks, opaque HttpOnly/Secure sessions, strict database-role checks, revocation, CSRF and Origin rejection, JSON validation, caption CRUD, logout, and protected page/API responses. The tests do not exercise real Google credentials, hosted Supabase RLS, or a browser interaction flow; verify those against your configured project before deployment.
