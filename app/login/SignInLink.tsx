'use client';

import { adminDestination, adminSignInPath } from '../../lib/admin-navigation';

export default function SignInLink({ destination }: { destination: string }) {
  return <a className="google-button" href={adminSignInPath(destination)} onClick={event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    // Redirects to sign-in can carry a legacy /admin#view fragment along.
    const next = destination === '/admin' && window.location.hash
      ? adminDestination(`/admin${window.location.hash}`) : destination;
    event.preventDefault();
    window.location.assign(adminSignInPath(next));
  }}>
    <span className="google-g" aria-hidden="true">G</span>
    Continue with Google
    <span className="arrow">↗</span>
  </a>;
}
