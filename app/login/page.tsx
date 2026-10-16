export default async function Login({searchParams}:{searchParams:Promise<{error?:string}>}){const {error}=await searchParams;return <div className="login-page">
    <main className="login-shell">
      <a className="brand login-brand" href="/login"><span className="brand-mark">hp</span><span>humor project<span className="brand-light"> / admin</span></span></a>
      <section className="login-card">
        <span className="eyebrow">PRIVATE WORKSPACE</span>
        <h1>Good to have<br />you <em>back.</em></h1>
        <p>Sign in with your approved Google account to enter the Humor Project admin dashboard.</p>
        {error && <div className="login-message" role="status">{error === "forbidden" ? "This Google account does not have admin access in the configured Supabase project." : "Google sign-in could not be completed. Check the admin callback URL and Supabase Auth logs, then try again."}</div>}
        <a className="google-button" href="/auth/google">
          <span className="google-g" aria-hidden="true">G</span>
          Continue with Google
          <span className="arrow">↗</span>
        </a>
        <div className="login-note"><span className="lock-icon">⌑</span> Only project-owner-approved admins can access this space.</div>
      </section>
      <div className="login-footer"><span>HUMOR PROJECT ADMIN</span><span>YOUR CREATIVE SIGNAL, IN ONE PLACE.</span></div>
    </main>
    </div>;}