'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { PROVIDERS, type AiModel, type AiProvider, type ModelCatalog } from '../../lib/ai-models';

export default function ModelsPanel({ csrf }: { csrf: string }) {
  const [catalog, setCatalog] = useState<ModelCatalog>({ models: [] });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [search, setSearch] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const [dialogError, setDialogError] = useState('');
  const [provider, setProvider] = useState<AiProvider>('gemini');
  const [keyModel, setKeyModel] = useState<AiModel | null>(null);
  const keyDialog = useRef<HTMLDialogElement>(null);
  const keyInput = useRef<HTMLInputElement>(null);
  const [keyError, setKeyError] = useState('');

  async function api(path: string, options: RequestInit = {}) {
    const response = await fetch(path, { ...options, cache: 'no-store', signal: AbortSignal.timeout(20000), headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || 'Could not update models.');
    return body;
  }
  async function refresh() {
    setLoading(true); setError('');
    try { setCatalog(await api('/api/models')); }
    catch (cause) { setError((cause as Error).message); }
    finally { setLoading(false); }
  }
  useEffect(() => { void refresh(); }, []);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    setBusy(true); setDialogError(''); setMessage('');
    try {
      await api('/api/models', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form))) });
      dialog.current?.close(); form.reset(); setProvider('gemini');
      setMessage('Model added to the shared catalog.');
      await refresh();
    } catch (cause) { setDialogError((cause as Error).message); }
    finally { setBusy(false); }
  }
  async function saveKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !keyModel) return;
    setBusy(true); setKeyError(''); setMessage('');
    const form = event.currentTarget;
    try {
      await api(`/api/models/${keyModel.id}`, { method: 'PUT', body: JSON.stringify(Object.fromEntries(new FormData(form))) });
      keyDialog.current?.close(); form.reset();
      setMessage(`API key settings updated for ${keyModel.name}.`); await refresh();
    } catch (cause) { setKeyError((cause as Error).message); }
    finally { setBusy(false); }
  }
  async function remove(model: AiModel) {
    if (!confirm(`Remove “${model.name}” from the shared model catalog?`)) return;
    setBusy(true); setError(''); setMessage('');
    try {
      await api(`/api/models/${model.id}`, { method: 'DELETE' });
      setMessage('Model removed from the shared catalog.'); await refresh();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  const filtered = catalog.models.filter(model => `${model.name} ${model.model_id} ${PROVIDERS[model.provider]}`.toLowerCase().includes(search.trim().toLowerCase()));
  return <>
    <div className="page-heading compact-heading">
      <div><h1>AI <em>models.</em></h1></div>
      <button className="button button-dark" disabled={loading || busy || !!error} onClick={() => { setDialogError(''); dialog.current?.showModal(); nameInput.current?.focus(); }}><span>＋</span> Add model</button>
    </div>
    <article className="panel table-panel model-library" aria-busy={loading || busy}>
      <div className="table-heading"><h2>Model catalog</h2><div className="search-box table-search"><span>⌕</span><input type="search" aria-label="Search models" placeholder="Find a model…" value={search} onChange={event => setSearch(event.target.value)} /></div></div>
      <div className="table-scroll"><table><thead><tr><th>MODEL</th><th>PROVIDER</th><th>API KEY</th><th>APP CHAIN STEPS</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>
        {filtered.map(model => {
          const links = catalog.usage?.[model.id] ?? [];
          return <tr key={model.id}><td><strong>{model.name}</strong><code className="model-id">{model.model_id}</code></td><td>{PROVIDERS[model.provider]}{model.api_base_url && <code className="model-id">{model.api_base_url}</code>}</td><td><span className="model-muted">{model.has_api_key ? 'Saved securely' : 'Uses server key'}</span><button className="text-link model-key-button" disabled={busy || loading} onClick={() => { setKeyModel(model); setKeyError(''); keyDialog.current?.showModal(); keyInput.current?.focus(); }}>{model.has_api_key ? 'Change key' : 'Add key'}</button></td><td><div className="model-badges">{links.length ? links.map((link,index) => <span className="status-pill status-published" key={`${link}-${index}`}>{link}</span>) : <span className="model-muted">—</span>}</div></td><td><button className="button button-quiet" disabled={busy || loading || links.length > 0} title={links.length ? 'Reassign this model’s steps in Prompt Studio before deleting it.' : `Delete ${model.name}`} aria-label={`Delete ${model.name}`} onClick={() => void remove(model)}>Delete</button></td></tr>;
        })}
      </tbody></table></div>
      {loading ? <p className="operations-empty" role="status">Loading models…</p> : !filtered.length && <p className="operations-empty">{search ? 'No models match your search.' : 'No models yet. Add a model to get started.'}</p>}
    </article>
    {error && <div className="model-feedback" role="alert"><p>{error}</p><button className="button button-quiet" disabled={busy || loading} onClick={() => void refresh()}>Retry</button></div>}
    <p className="model-feedback" role="status">{message}</p>
    <dialog className="model-dialog" ref={dialog} aria-labelledby="add-model-title" onCancel={event => { if (busy) event.preventDefault(); }} onClose={() => { const input=dialog.current?.querySelector<HTMLInputElement>('input[name="api_key"]'); if(input) input.value=''; }}>
      <form onSubmit={add} className="caption-create-form">
        <div><span className="eyebrow">MODEL LIBRARY</span><h2 id="add-model-title">Add an AI model</h2></div>
        <label>Display name<input ref={nameInput} name="name" required maxLength={80} disabled={busy} placeholder="My caption model" /></label>
        <label>Provider<select name="provider" value={provider} disabled={busy} onChange={event => setProvider(event.target.value as AiProvider)}>{Object.entries(PROVIDERS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
        <label>Model ID<input name="model_id" required maxLength={100} disabled={busy} placeholder="Exact model ID from your provider" /></label>
        {provider === 'openai_compatible' && <label>API base URL<input name="api_base_url" type="url" required maxLength={500} disabled={busy} placeholder="https://openrouter.ai/api/v1" /><span className="caption-form-help">Use the base URL for an OpenAI-compatible Chat Completions API.</span></label>}
        <label>API key<input name="api_key" type="password" autoComplete="new-password" spellCheck={false} required={provider === 'openai_compatible'} maxLength={4096} disabled={busy} placeholder={provider === 'openai_compatible' ? 'Paste this provider’s API key' : 'Paste a key, or leave blank to use the server key'} /></label>
        {dialogError && <p className="form-error" role="alert">{dialogError}</p>}
        <div className="form-actions"><button type="button" className="button button-quiet" disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button><button className="button button-dark" disabled={busy}>{busy ? 'Adding…' : 'Add model'}</button></div>
      </form>
    </dialog>
    <dialog className="model-dialog" ref={keyDialog} aria-labelledby="model-key-title" onCancel={event => { if(busy) event.preventDefault(); }} onClose={() => { if(keyInput.current) keyInput.current.value=''; }}>
      <form onSubmit={saveKey} className="caption-create-form">
        <div><span className="eyebrow">{keyModel && PROVIDERS[keyModel.provider]}</span><h2 id="model-key-title">API key for {keyModel?.name}</h2></div>
        <label>API key<input ref={keyInput} name="api_key" type="password" autoComplete="new-password" spellCheck={false} maxLength={4096} required={keyModel?.provider === 'openai_compatible'} disabled={busy} placeholder="Enter a new API key" /></label>
        <p className="caption-form-help">Enter a key to replace the saved key in both apps.{keyModel?.provider !== 'openai_compatible' && ' Leave blank to remove the saved key and use each server’s provider key instead.'}</p>
        {keyError && <p role="alert" className="form-error">{keyError}</p>}
        <div className="form-actions"><button type="button" className="button button-quiet" disabled={busy} onClick={() => keyDialog.current?.close()}>Cancel</button><button className="button button-dark" disabled={busy}>{busy ? 'Saving…' : 'Save key settings'}</button></div>
      </form>
    </dialog>
  </>;
}
