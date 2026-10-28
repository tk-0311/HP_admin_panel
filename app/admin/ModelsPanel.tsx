'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { PROVIDERS, type AiModel, type AiProvider, type ModelCatalog, type ModelSurface } from '../../lib/ai-models';

const surfaces = [{ id: 'admin_panel', name: 'Admin Panel' }, { id: 'humor_project', name: 'Humor Project' }] as const;

export default function ModelsPanel({ csrf }: { csrf: string }) {
  const [catalog, setCatalog] = useState<ModelCatalog>({ models: [], defaults: {} });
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
      setMessage('Model added. It is now available in both apps.');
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
  async function setDefault(surface: ModelSurface, id: string) {
    setBusy(true); setError(''); setMessage('');
    try {
      await api('/api/models/defaults', { method: 'PUT', body: JSON.stringify({ surface, model_id: id }) });
      setMessage(`${surfaces.find(item => item.id === surface)?.name} default updated.`);
      await refresh();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  async function remove(model: AiModel) {
    if (!confirm(`Delete “${model.name}”? It will no longer be available in either app. Existing captions will be kept.`)) return;
    setBusy(true); setError(''); setMessage('');
    try {
      await api(`/api/models/${model.id}`, { method: 'DELETE' });
      setMessage('Model deleted from both apps.'); await refresh();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  const filtered = catalog.models.filter(model => `${model.name} ${model.model_id} ${PROVIDERS[model.provider]}`.toLowerCase().includes(search.trim().toLowerCase()));
  return <>
    <div className="page-heading compact-heading">
      <div><span className="eyebrow">SHARED ACROSS YOUR WORKSPACE</span><h1>AI <em>models.</em></h1><p className="heading-sub">Choose the models behind the Admin Panel and Humor Project.</p></div>
      <button className="button button-dark" disabled={loading || busy || !!error} onClick={() => { setDialogError(''); dialog.current?.showModal(); nameInput.current?.focus(); }}><span>＋</span> Add model</button>
    </div>
    <div className="model-defaults">
      {surfaces.map(surface => <article className="panel model-default-card" key={surface.id}>
        <span className="eyebrow">NEW-LINK DEFAULT</span><h2>{surface.name}</h2>
        <label htmlFor={`default-${surface.id}`}>Prefills new links; existing links keep their assigned models</label>
        <select id={`default-${surface.id}`} disabled={loading || busy || !catalog.models.length} value={catalog.defaults[surface.id] || ''} onChange={event => void setDefault(surface.id, event.target.value)}>
          <option value="" disabled>Choose a default model</option>
          {catalog.models.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}
        </select>
      </article>)}
    </div>
    <article className="panel table-panel model-library" aria-busy={loading || busy}>
      <div className="table-heading"><div><span className="eyebrow">MODEL LIBRARY</span><h2>Available in both apps</h2></div><div className="search-box table-search"><span>⌕</span><input type="search" aria-label="Search models" placeholder="Find a model…" value={search} onChange={event => setSearch(event.target.value)} /></div></div>
      <div className="table-scroll"><table><thead><tr><th>MODEL</th><th>PROVIDER</th><th>API KEY</th><th>USED BY</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>
        {filtered.map(model => {
          const usedBy = surfaces.filter(surface => catalog.defaults[surface.id] === model.id);
          const links = catalog.usage?.[model.id] ?? [];
          return <tr key={model.id}><td><strong>{model.name}</strong><code className="model-id">{model.model_id}</code></td><td>{PROVIDERS[model.provider]}{model.api_base_url && <code className="model-id">{model.api_base_url}</code>}</td><td><span className="model-muted">{model.has_api_key ? 'Saved securely' : 'Uses server key'}</span><button className="text-link model-key-button" disabled={busy || loading} onClick={() => { setKeyModel(model); setKeyError(''); keyDialog.current?.showModal(); keyInput.current?.focus(); }}>{model.has_api_key ? 'Change key' : 'Add key'}</button></td><td><div className="model-badges">{usedBy.length ? usedBy.map(surface => <span className="status-pill status-published" key={surface.id}>{surface.name} new links</span>) : !links.length && <span className="model-muted">Optional</span>}{links.map((link,index) => <span className="status-pill status-published" key={`${link}-${index}`}>{link}</span>)}</div></td><td><button className="button button-quiet" disabled={busy || loading || usedBy.length > 0 || links.length > 0} title={usedBy.length || links.length ? 'Reassign this model’s prompt links and new-link defaults before deleting it.' : `Delete ${model.name}`} aria-label={`Delete ${model.name}`} onClick={() => void remove(model)}>Delete</button></td></tr>;
        })}
      </tbody></table></div>
      {loading ? <p className="operations-empty" role="status">Loading models…</p> : !filtered.length && <p className="operations-empty">{search ? 'No models match your search.' : 'No models yet. Add a model to get started.'}</p>}
      <p className="model-note">Assign models to individual links in Prompt Studio. Links that receive a photo need an image-capable model. Saved API keys are encrypted and shared by both apps. Built-in providers can also use a key configured on each server. Reassign prompt links and new-link defaults before deleting a model in use.</p>
    </article>
    {error && <div className="model-feedback" role="alert"><p>{error}</p><button className="button button-quiet" disabled={busy || loading} onClick={() => void refresh()}>Retry</button></div>}
    <p className="model-feedback" role="status">{message}</p>
    <dialog className="model-dialog" ref={dialog} aria-labelledby="add-model-title" onCancel={event => { if (busy) event.preventDefault(); }} onClose={() => { const input=dialog.current?.querySelector<HTMLInputElement>('input[name="api_key"]'); if(input) input.value=''; }}>
      <form onSubmit={add} className="caption-create-form">
        <div><span className="eyebrow">MODEL LIBRARY</span><h2 id="add-model-title">Add an AI model</h2><p className="caption-form-help">Choose a provider, enter its model ID, and connect your API key.</p></div>
        <label>Display name<input ref={nameInput} name="name" required maxLength={80} disabled={busy} placeholder="My caption model" /></label>
        <label>Provider<select name="provider" value={provider} disabled={busy} onChange={event => setProvider(event.target.value as AiProvider)}>{Object.entries(PROVIDERS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
        <label>Model ID<input name="model_id" required maxLength={100} disabled={busy} placeholder="Exact model ID from your provider" aria-describedby="model-id-help" /></label>
        <p className="caption-form-help" id="model-id-help">Models used on photo links must accept image input. Models used on final links must support structured JSON output (or return the required JSON for compatible providers).</p>
        {provider === 'openai_compatible' && <label>API base URL<input name="api_base_url" type="url" required maxLength={500} disabled={busy} placeholder="https://openrouter.ai/api/v1" /><span className="caption-form-help">Use the base URL for an OpenAI-compatible Chat Completions API.</span></label>}
        <label>API key<input name="api_key" type="password" autoComplete="new-password" spellCheck={false} required={provider === 'openai_compatible'} maxLength={4096} disabled={busy} placeholder={provider === 'openai_compatible' ? 'Paste this provider’s API key' : 'Paste a key, or leave blank to use the server key'} /></label>
        <p className="caption-form-help">Keys are encrypted when saved and are never displayed again. Saving does not test the key or spend API credits.</p>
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
