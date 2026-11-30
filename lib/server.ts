import { randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from 'next/navigation';
import { adminDestination, adminLoginPath } from './admin-navigation';
import { trustedAdminOrigin } from './auth-origin';
import { createClient } from "./supabase";
import { isAdmin } from "./validation";

export type Row = Record<string, any>;
export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
export const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
};

export function random() {
  return randomBytes(32).toString("base64url");
}

export async function requireAdmin() {
  const client = await createClient();
  const { data: { user }, error: authError } = await client.auth.getUser();

  if (authError || !user) {
    throw new HttpError(401, "Google sign-in required.");
  }

  const { data: profile, error: profileError } = await client
    .from("profiles")
    .select("user_id,username,role,created_at")
    .eq("user_id", user.id)
    .maybeSingle();

  if (profileError) {
    console.error("Admin profile lookup failed:", profileError.message);
    throw new HttpError(502, "Could not verify admin access.");
  }

  if (!isAdmin(profile)) {
    throw new HttpError(403, "Admin access required.");
  }

  const jar = await cookies();
  const csrf = jar.get("studio_admin_csrf")?.value;
  if (!csrf) {
    throw new HttpError(401, "Admin session is missing its request token.");
  }

  return {
    client,
    profile: { ...profile, email: user.email },
    csrf,
  };
}

export async function requireAdminPage(destination = '/admin') {
  try { await requireAdmin(); }
  catch (error) {
    if (error instanceof HttpError && [401, 403].includes(error.status)) {
      redirect(adminLoginPath(destination, error.status === 403 ? 'forbidden' : undefined));
    }
    throw error;
  }
}

export async function checkCsrf(request: Request, csrf: string) {
  const jar = await cookies();
  const cookie = jar.get("studio_admin_csrf")?.value ?? "";
  const supplied = Buffer.from(request.headers.get("x-csrf-token") ?? "");
  const expected = Buffer.from(csrf);
  const stored = Buffer.from(cookie);
  const configuredOrigin = process.env.SUPABASE_CALLBACK_URL
    ? new URL(process.env.SUPABASE_CALLBACK_URL).origin
    : new URL(request.url).origin;
  const requestOrigin = trustedAdminOrigin(request, configuredOrigin);
  const origin = request.headers.get("origin");

  if (
    !requestOrigin ||
    (origin !== null && origin !== requestOrigin) ||
    supplied.length !== expected.length ||
    stored.length !== expected.length ||
    !timingSafeEqual(supplied, expected) ||
    !timingSafeEqual(stored, expected)
  ) {
    throw new HttpError(403, "Invalid request token.");
  }
}

export async function beginLogin(request: Request) {
  const callbackUrl = process.env.SUPABASE_CALLBACK_URL;
  if (process.env.NODE_ENV === "production" && !callbackUrl) {
    throw new HttpError(503, "SUPABASE_CALLBACK_URL must be set in production.");
  }

  const redirectTo = callbackUrl || new URL("/auth/callback", request.url).toString();
  let parsedRedirect: URL;
  try {
    parsedRedirect = new URL(redirectTo);
  } catch {
    throw new HttpError(503, "SUPABASE_CALLBACK_URL must be an absolute URL.");
  }
  if (
    parsedRedirect.pathname !== "/auth/callback" ||
    (process.env.NODE_ENV === "production" && parsedRedirect.protocol !== "https:")
  ) {
    throw new HttpError(503, "SUPABASE_CALLBACK_URL must be the HTTPS admin callback URL.");
  }

  const requestOrigin = trustedAdminOrigin(request, parsedRedirect.origin);
  if (!requestOrigin) {
    throw new HttpError(400, "This hostname is not configured for admin sign-in.");
  }
  parsedRedirect = new URL(`${parsedRedirect.pathname}${parsedRedirect.search}`, requestOrigin);

  const client = await createClient();
  const next = adminDestination(new URL(request.url).searchParams.get('next'));
  parsedRedirect.searchParams.delete('next');
  if (next !== '/admin') parsedRedirect.searchParams.set('next', next);
  const { data, error } = await client.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: parsedRedirect.toString() },
  });

  if (error || !data.url) {
    console.error("Admin OAuth setup failed:", error?.message ?? "Supabase returned no sign-in URL.");
    throw new HttpError(502, "Could not start Google sign-in.");
  }

  return data.url;
}

export async function completeLogin(url: URL) {
  const code = url.searchParams.get("code");
  const flowId = url.searchParams.get("sb_flow_id");
  if (!code || !flowId || url.searchParams.has("error")) {
    throw new HttpError(400, "OAuth callback did not contain a valid authorization code.");
  }

  const client = await createClient();
  const { error: exchangeError } = await client.auth.exchangeCodeForSession(code, { flowId });
  if (exchangeError) {
    console.error("Admin OAuth code exchange failed:", exchangeError.message);
    throw new HttpError(401, "Could not exchange the Google sign-in code.");
  }

  const { data: { user }, error: authError } = await client.auth.getUser();
  if (authError || !user) {
    console.error("Admin OAuth user lookup failed:", authError?.message ?? "No user was returned.");
    throw new HttpError(401, "Could not verify the signed-in user.");
  }

  if (!user.identities?.some((identity) => identity.provider === "google")) {
    throw new HttpError(403, "Google sign-in is required.");
  }

  const { data: profile, error: profileError } = await client
    .from("profiles")
    .select("role")
    .eq("user_id", user.id)
    .maybeSingle();

  if (profileError) {
    console.error("Admin role lookup failed:", profileError.message);
    throw new HttpError(502, "Could not verify admin access.");
  }
  if (!isAdmin(profile)) {
    await client.auth.signOut();
    throw new HttpError(403, "Admin access required.");
  }

  const jar = await cookies();
  jar.set("studio_admin_csrf", random(), { ...cookieOptions, maxAge: 28800 });
}

export async function logout() {
  const client = await createClient();
  const { error } = await client.auth.signOut();
  if (error) {
    console.error("Admin sign-out failed:", error.message);
    throw new HttpError(502, "Could not sign out.");
  }

  (await cookies()).delete("studio_admin_csrf");
}

export function normalizeProfile(profile: Row) {
  const name = [profile.f_name, profile.l_name]
    .filter((part: unknown) => typeof part === "string" && part.trim())
    .join(" ");

  return {
    ...profile,
    id: profile.user_id || profile.id,
    name: profile.name || name || profile.username || profile.email || "Creator",
    avatar: profile.avatar_url,
    joinedAt: profile.joined_at || profile.created_at,
    is_superadmin: profile.role === "admin",
  };
}
