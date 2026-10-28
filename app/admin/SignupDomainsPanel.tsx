'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { normalizeSignupDomain } from '../../lib/signup-domains';

type Domain = { id: string; domain: string; created_at: string; updated_at: string };

export default function SignupDomainsPanel({ csrf }: { csrf: string }) {
  const [domains, setDomains] = useState<Domain[]>([]);
  const [restricted, setRestricted] = useState<boolean | null>(null);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [newDomain, setNewDomain] = useState('');
  const [editing, setEditing] = useState('');
  const [editDomain, setEditDomain] = useState('');
  const inFlight = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true); setError('');
      try {
        const query = new URLSearchParams({ q: search, offset: String(offset) });
        const response = await fetch(`/api/signup-domains?${query}`, { cache: 'no-store', signal: controller.signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Could not load signup domains.');
        setDomains(result.domains); setTotal(result.total); setRestricted(result.restrictSignup);
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not load signup domains.');
      } finally { if (!controller.signal.aborted) setLoading(false); }
    }
    void load();
    return () => controller.abort();
  }, [search, offset, revision]);

  async function mutate(path: string, method: 'POST' | 'PUT' | 'DELETE', body: unknown, success: string, onSaved: () => void) {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(''); setMessage('');
    try {
      const response = await fetch(path, { method, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: body === undefined ? undefined : JSON.stringify(body) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not save signup domains.');
      onSaved(); setMessage(success); setRevision(value => value + 1);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save signup domains.'); }
    finally { inFlight.current = false; setBusy(false); }
  }

  function create(event: FormEvent) {
    event.preventDefault();
    let domain: string;
    try { domain = normalizeSignupDomain(newDomain); } catch (cause) { setError((cause as Error).message); return; }
    void mutate('/api/signup-domains', 'POST', { domain }, `${domain} added.`, () => { setNewDomain(''); setOffset(0); setSearch(''); });
  }

  function save(row: Domain) {
    let domain: string;
    try { domain = normalizeSignupDomain(editDomain); } catch (cause) { setError((cause as Error).message); return; }
    void mutate(`/api/signup-domains/${row.id}`, 'PUT', { domain }, 'Signup domain updated.', () => setEditing(''));
  }

  function remove(row: Domain) {
    if (!window.confirm(`Remove ${row.domain} from allowed signup domains? Existing users will keep access.`)) return;
    void mutate(`/api/signup-domains/${row.id}`, 'DELETE', undefined, `${row.domain} removed.`, () => {
      if (editing === row.id) setEditing('');
      if (domains.length === 1 && offset > 0) setOffset(value => Math.max(0, value - 25));
    });
  }

  return <div className="signup-domains">
    <section className="panel signup-domain-policy" aria-labelledby="signup-domain-policy-title">
      <div><h2 id="signup-domain-policy-title">Restrict new signups</h2>
        <p id="signup-domain-policy-help">{restricted === null ? 'Loading the current signup policy…' : restricted ? 'New accounts must match an allowed signup domain or a whitelisted email address. If both lists are empty, new signups are blocked.' : 'Restrictions are off. New accounts can use any email address.'}</p>
        <p>Applies to email and Google signup. Existing users keep their access.</p>
      </div>
      <button type="button" role="switch" aria-checked={restricted === true} aria-describedby="signup-domain-policy-help" className={`button ${restricted ? 'button-dark' : 'button-quiet'}`} disabled={busy || loading || restricted === null} onClick={() => void mutate('/api/signup-domain-policy', 'PUT', { restrictSignup: !restricted }, restricted ? 'Signup domain restrictions disabled.' : 'Signup domain restrictions enabled.', () => setRestricted(!restricted))}>
        {restricted ? 'Restrictions on' : 'Restrictions off'}
      </button>
    </section>
    <form className="panel signup-domain-create" onSubmit={create}>
      <label htmlFor="new-signup-domain">Add an allowed domain<input id="new-signup-domain" value={newDomain} onChange={event => setNewDomain(event.target.value)} placeholder="columbia.edu" maxLength={254} required disabled={busy} autoCapitalize="none" autoCorrect="off" spellCheck={false} /></label>
      <button type="submit" className="button button-dark" disabled={busy || !newDomain.trim()}>Add domain</button>
      <p>Domains match exactly, ignoring case. Add subdomains separately. Email addresses, URLs, and wildcards are not accepted.</p>
    </form>
    {error && <p className="form-error" role="alert">{error}</p>}
    {message && <p className="signup-domain-message" role="status">{message}</p>}
    <section className="panel table-panel" aria-label="Allowed signup domains" aria-busy={loading}>
      <div className="signup-domain-list-heading"><label htmlFor="signup-domain-search">Search domains<input id="signup-domain-search" type="search" value={search} onChange={event => { setSearch(event.target.value); setOffset(0); setEditing(''); }} placeholder="Find a domain…" maxLength={253} disabled={busy} /></label><button type="button" className="button button-quiet" disabled={busy || loading} onClick={() => setRevision(value => value + 1)}>Refresh</button></div>
      <div className="table-scroll"><table><thead><tr><th>ALLOWED DOMAIN</th><th>LAST UPDATED</th><th>ACTIONS</th></tr></thead><tbody>
        {domains.map(row => <tr key={row.id}><td>{editing === row.id ? <input className="signup-domain-edit" aria-label={`Edit ${row.domain}`} value={editDomain} maxLength={254} disabled={busy} autoFocus autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={event => setEditDomain(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); save(row); } else if (event.key === 'Escape') setEditing(''); }} /> : <strong>{row.domain}</strong>}</td>
          <td>{new Date(row.updated_at).toLocaleString('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
          <td><div className="signup-domain-actions">{editing === row.id ? <><button type="button" className="text-link" disabled={busy || !editDomain.trim()} onClick={() => save(row)}>Save</button><button type="button" className="text-link" disabled={busy} onClick={() => setEditing('')}>Cancel</button></> : <><button type="button" className="text-link" disabled={busy} aria-label={`Edit ${row.domain}`} onClick={() => { setEditing(row.id); setEditDomain(row.domain); setError(''); }}>Edit</button><button type="button" className="text-link signup-domain-delete" disabled={busy} aria-label={`Delete ${row.domain}`} onClick={() => remove(row)}>Delete</button></>}</div></td>
        </tr>)}
        {!domains.length && <tr><td colSpan={3} className="request-history-empty">{loading ? 'Loading domains…' : search ? 'No domains match your search.' : 'No allowed domains have been added yet.'}</td></tr>}
      </tbody></table></div>
      <div className="request-pagination"><span role="status">{loading ? 'Loading…' : `${total ? offset + 1 : 0}–${Math.min(offset + domains.length, total)} of ${total} domains`}</span><div><button type="button" className="button button-secondary" disabled={busy || loading || offset === 0} onClick={() => { setOffset(value => Math.max(0, value - 25)); setEditing(''); }}>Previous</button><button type="button" className="button button-secondary" disabled={busy || loading || offset + domains.length >= total} onClick={() => { setOffset(value => value + 25); setEditing(''); }}>Next</button></div></div>
    </section>
  </div>;
}
