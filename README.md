# Humor Project Admin Dashboard

The admin dashboard shares the Humor Project application's Supabase project and accounts. Every new account is a normal user. Only a project owner can promote an account to `admin`; neither sign-up metadata nor profile editing can grant admin access. The dashboard uses the same profile and caption records as the main app.

## Configure the shared Supabase project

1. Apply [`20261003000000_add_user_roles_and_admin_dashboard.sql`](../HumorProject_Hello_World/hello-world/supabase/migrations/20261003000000_add_user_roles_and_admin_dashboard.sql) to the same Supabase project used by `HumorProject_Hello_World/hello-world`. Existing app migrations should already be applied; do not rerun them.
2. Enable Google as a Supabase Auth provider. Add the admin app's callback URL (`http://localhost:4300/auth/callback` for local development and the HTTPS URL in production) to Supabase Auth's allowed redirect URLs.
3. Set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` in the admin app's server environment. The app also accepts `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. Set `SUPABASE_CALLBACK_URL` when the app is not running at `http://localhost:4300`.
4. Set `NEXT_PUBLIC_ADMIN_PANEL_URL` in the main app's environment to the admin app's origin (for example, `http://localhost:4300`). Admins see a dashboard link in their account menu; regular users do not.
5. Use **Node 22 LTS** (`nvm use` reads `.nvmrc`), then run `npm ci`. Run `npm run dev` for development, or `npm run build && npm start` for production. Both admin commands use port **4300**. Visit `http://localhost:4300`.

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

- Supabase Auth uses Google OAuth with PKCE. The app keeps access/refresh tokens server-side, uses HttpOnly SameSite cookies, rotates expired tokens, and adds CSRF checks to mutations.
- `profiles.role` defaults to `user`; authenticated clients can read their role but cannot update it. The migration exposes a database function that checks the current user's role, and admin dashboard functions independently check that role before returning private data or changing generations.
- The admin dashboard can view up to 1,000 recent profiles, 500 recent generations, 500 recent votes, and activity analytics. It can create, edit, and delete captions stored in `public.ai_generations`. It does not expose individual vote identities to normal users or make private prompts public.
- `/admin` authenticates before rendering; every `/api/*` handler re-checks the database role, including unknown routes and mutations. Media writes and logout require the session CSRF token and reject mismatched Origin headers. The app never uses a service-role key or client-side authorization bypass.
- Opaque session IDs are the only authentication data in browser cookies; access/refresh tokens remain in process memory. Sessions last eight hours, OAuth attempts ten minutes. Restarting the process signs everyone out. Use a shared server-side session store before multi-instance/serverless deployment; this implementation is intended for a single long-running process.

## Validation

```sh
npm run build
npm run typecheck
npm test
```

`npm test` runs validation unit checks and starts the production Next server on port 4300 against a local mock Supabase HTTP service. Build first and keep port 4300 free. The mock tests cover Google PKCE, replay/invalid callbacks, opaque HttpOnly/Secure sessions, strict database-role checks, revocation, CSRF and Origin rejection, JSON validation, caption CRUD, logout, and protected page/API responses. The tests do not exercise real Google credentials, hosted Supabase RLS, or a browser interaction flow; verify those against your configured project before deployment.
