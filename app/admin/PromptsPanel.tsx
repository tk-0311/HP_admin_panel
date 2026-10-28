'use client';

import { Fragment, useEffect, useRef, useState } from 'react';
import { buildCaptionStagePrompt, DEFAULT_CAPTION_PROMPT_CHAIN } from '../../lib/prompt-chain';
import { PROVIDERS, type ModelCatalog } from '../../lib/ai-models';

type Surface = 'humor_project' | 'admin_panel';
type PromptStep = { id?: string; title: string; prompt: string; enabled: boolean; modelId: string | null; includeImage: boolean };
type PromptChain = { surface: Surface; steps: PromptStep[] };

const surfaces: { id: Surface; label: string; description: string }[] = [
  { id: 'humor_project', label: 'Humor Project', description: 'Used when community members create captions.' },
  { id: 'admin_panel', label: 'Admin Panel', description: 'Used when admins create captions.' },
];

function builtInChains(): PromptChain[] {
  return surfaces.map(({ id }) => ({
    surface: id,
    steps: DEFAULT_CAPTION_PROMPT_CHAIN.steps.map((step) => ({ ...step, enabled: true })),
  }));
}

function errorMessage(value: unknown): string {
  return value instanceof Error ? value.message : 'Could not load prompt chains.';
}

export default function PromptsPanel({ csrf }: { csrf: string }) {
  const [chains, setChains] = useState<PromptChain[]>([]);
  const [surface, setSurface] = useState<Surface>('humor_project');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [canEdit, setCanEdit] = useState(false);
  const [migrationRequired, setMigrationRequired] = useState(false);
  const [catalog, setCatalog] = useState<ModelCatalog>({ models: [], defaults: {} });
  const [editingPrompt, setEditingPrompt] = useState<{ surface: Surface; index: number; step: PromptStep } | null>(null);
  const [newPromptDraft, setNewPromptDraft] = useState<Omit<PromptStep, 'id' | 'enabled'> | null>(null);
  const promptDialogRef = useRef<HTMLDialogElement>(null);
  const createDialogRef = useRef<HTMLDialogElement>(null);
  const chain = chains.find((item) => item.surface === surface);
  const activeSteps = chain?.steps.filter((step) => step.enabled) ?? [];
  const inactiveSteps = chain?.steps.filter((step) => !step.enabled) ?? [];
  const previewChain = chain ? { executionMode: 'sequential' as const, steps: activeSteps } : null;
  const previewPrompts = previewChain && activeSteps.length
    ? activeSteps.map((_, index) => buildCaptionStagePrompt(
      previewChain,
      'all',
      index,
      index ? `[Output from step ${index}]` : '',
    ))
    : [];

  async function request(path: string, options: RequestInit = {}) {
    const response = await fetch(path, {
      ...options,
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, ...options.headers },
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Request failed.');
    return result;
  }

  async function load() {
    if (!csrf) return;
    setLoading(true);
    setError('');
    try {
      const [result, models] = await Promise.all([request('/api/prompt-chains'), request('/api/models')]);
      if (result.chains.some((item: PromptChain) => item.steps.some(step => typeof step.modelId !== 'string' || typeof step.includeImage !== 'boolean'))) throw new Error('Apply the prompt-link model migration before editing links.');
      setChains(result.chains as PromptChain[]);
      setCatalog(models);
      setCanEdit(true);
      setMigrationRequired(false);
    } catch (cause) {
      const message = errorMessage(cause);
      if (message.toLowerCase().includes('migration')) {
        setChains(builtInChains());
        setCanEdit(false);
        setMigrationRequired(true);
      } else {
        setError(message);
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, [csrf]);

  useEffect(() => {
    const promptDialog = promptDialogRef.current;
    if (promptDialog && editingPrompt && !promptDialog.open) promptDialog.showModal();
    if (promptDialog && !editingPrompt && promptDialog.open) promptDialog.close();

    const createDialog = createDialogRef.current;
    if (createDialog && newPromptDraft && !createDialog.open) createDialog.showModal();
    if (createDialog && !newPromptDraft && createDialog.open) createDialog.close();
  }, [editingPrompt, newPromptDraft]);

  function openPromptEditor(index: number) {
    const step = chain?.steps[index];
    if (!step || !canEdit) return;
    setEditingPrompt({ surface, index, step: { ...step } });
    setError('');
  }

  function closePromptEditor() {
    if (!saving) setEditingPrompt(null);
  }

  function updatePromptDraft(update: Partial<PromptStep>) {
    setEditingPrompt((current) => current ? { ...current, step: { ...current.step, ...update } } : current);
    setNotice('');
  }

  function openCreatePrompt() {
    if (!chain || !canEdit || chain.steps.length >= 5) return;
    setNewPromptDraft({
      title: `Chain link ${chain.steps.length + 1}`,
      prompt: 'Describe what this link should do with the previous link’s output. Use {{style}} to include dry, wholesome, and absurd humor, with three captions per style.',
      modelId: catalog.defaults[surface] ?? chain.steps.at(-1)?.modelId ?? null,
      includeImage: false,
    });
    setError('');
  }

  function closeCreatePrompt() {
    if (!saving) setNewPromptDraft(null);
  }

  function updateNewPromptDraft(update: Partial<PromptStep>) {
    setNewPromptDraft((current) => current ? { ...current, ...update } : current);
    setNotice('');
  }

  async function persistSteps(targetSurface: Surface, steps: PromptStep[], successMessage: string): Promise<boolean> {
    if (saving || !canEdit) return false;
    if (steps.some(step => !catalog.models.some(model => model.id === step.modelId))) { setError('Choose a registered model for every link.'); return false; }
    if (!steps.find(step => step.enabled)?.includeImage) { setError('The first active link must include the photo. Edit its photo setting before changing the chain.'); return false; }
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await request('/api/prompt-chains', {
        method: 'PUT',
        body: JSON.stringify({ surface: targetSurface, steps }),
      });
      setNotice(successMessage);
      await load();
      return true;
    } catch (cause) {
      setError(errorMessage(cause));
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function savePrompt() {
    if (!editingPrompt || !editingPrompt.step.title.trim() || !editingPrompt.step.prompt.trim()) return;
    const currentChain = chains.find((item) => item.surface === editingPrompt.surface);
    if (!currentChain) return;
    const steps = currentChain.steps.map((step, index) => index === editingPrompt.index ? editingPrompt.step : step);
    const saved = await persistSteps(editingPrompt.surface, steps, `${editingPrompt.step.title} prompt saved and active.`);
    if (saved) setEditingPrompt(null);
  }

  async function createPrompt() {
    if (!chain || !newPromptDraft || chain.steps.length >= 5 || !newPromptDraft.title.trim() || !newPromptDraft.prompt.trim()) return;
    const steps = [...chain.steps, { ...newPromptDraft, enabled: true }];
    const saved = await persistSteps(surface, steps, `${newPromptDraft.title} created and active.`);
    if (saved) setNewPromptDraft(null);
  }

  function toggleStep(index: number, enabled: boolean) {
    if (!chain || saving || (!enabled && chain.steps[index]?.enabled && activeSteps.length <= 1)) return;
    const steps = chain.steps.map((step, stepIndex) => stepIndex === index ? { ...step, enabled } : step);
    const title = chain.steps[index]?.title ?? 'Prompt';
    void persistSteps(surface, steps, `${title} ${enabled ? 'activated' : 'deactivated'}.`);
  }

  function moveStep(index: number, offset: number) {
    if (!chain || saving) return;
    const target = index + offset;
    if (target < 0 || target >= chain.steps.length) return;
    const steps = [...chain.steps];
    [steps[index], steps[target]] = [steps[target], steps[index]];
    void persistSteps(surface, steps, 'Prompt order updated.');
  }

  function removeStep(index: number) {
    const step = chain?.steps[index];
    if (!chain || saving || chain.steps.length <= 1 || (step?.enabled && activeSteps.length <= 1)) return;
    if (!window.confirm(`As an admin, confirm deleting “${step?.title ?? 'this prompt'}” from the chain. This cannot be undone.`)) return;
    const steps = chain.steps.filter((_, stepIndex) => stepIndex !== index);
    void persistSteps(surface, steps, 'Prompt removed from the chain.');
  }

  return <div className="prompt-studio">
    <div className="prompt-studio-tabs" role="tablist" aria-label="Caption generation surface">
      {surfaces.map((item) => <button
        key={item.id}
        type="button"
        role="tab"
        aria-selected={surface === item.id}
        className={`prompt-studio-tab${surface === item.id ? ' active' : ''}`}
        onClick={() => { setSurface(item.id); setError(''); setNotice(''); }}
      >{item.label}</button>)}
    </div>

    {loading && !chain ? <p className="prompt-studio-message" role="status">Loading prompt chains…</p> : chain ? <>
      {migrationRequired && <p className="prompt-studio-message" role="status">Showing a read-only built-in preview. Apply the prompt-link model migration to load and edit the configured chain.</p>}
      <div className="prompt-chain-heading">
        <div><h2>{surfaces.find((item) => item.id === surface)?.label} chain</h2><p>{surfaces.find((item) => item.id === surface)?.description} Each link uses its assigned model and passes its output to the next link.</p></div>
        <button type="button" className="button button-dark" disabled={!canEdit || loading || chain.steps.length >= 5} onClick={openCreatePrompt}>Create new prompt</button>
      </div>

      <section className="prompt-preview panel" aria-labelledby="prompt-preview-title">
        <div className="prompt-preview-heading">
          <div><h3 id="prompt-preview-title">Currently active prompts</h3><p>These are the enabled prompts used for {surfaces.find((item) => item.id === surface)?.label} caption generation.</p></div>
          <p className="prompt-mode-label">Dry · Wholesome · Absurd — three captions each</p>
        </div>
        <p className="prompt-preview-help">Photo links receive the uploaded image. Text-only links use the previous link’s output. Model and photo settings can only be changed here by an admin.</p>
        {activeSteps.length ? <div className="prompt-live-chain">
          {activeSteps.map((step, index) => {
            const chainIndex = chain.steps.indexOf(step);
            return <Fragment key={step.id || `${surface}-active-${index}`}>
              {index > 0 && <div className="prompt-link-connector" aria-hidden="true"><span>Output flows to next link</span><b>↓</b></div>}
              <article className="prompt-live-link">
                <div className="prompt-live-link-heading">
                  <span className="prompt-step-number">{String(index + 1).padStart(2, '0')}</span>
                  <label className="prompt-live-link-toggle"><input type="checkbox" checked={step.enabled} disabled={!canEdit || saving || activeSteps.length <= 1} aria-label={`Active: ${step.title}`} onChange={(event) => toggleStep(chainIndex, event.target.checked)} /><span>Active</span></label>
                  <div><span className="prompt-live-link-status">Active link</span><h4>{step.title}</h4><p className="prompt-link-model">{catalog.models.find(model => model.id === step.modelId)?.name ?? 'Model not configured'} · {step.includeImage ? 'Photo + text' : 'Text only'}</p></div>
                  <div className="prompt-live-link-actions">
                    <button type="button" className="button button-quiet" disabled={!canEdit || saving} onClick={() => openPromptEditor(chainIndex)}>Edit prompt</button>
                    <button type="button" className="button button-quiet" aria-label={`Move ${step.title} up`} disabled={!canEdit || saving || chainIndex === 0} onClick={() => moveStep(chainIndex, -1)}>↑</button>
                    <button type="button" className="button button-quiet" aria-label={`Move ${step.title} down`} disabled={!canEdit || saving || chainIndex === chain.steps.length - 1} onClick={() => moveStep(chainIndex, 1)}>↓</button>
                    <button type="button" className="button button-danger" aria-label={`Delete ${step.title}`} disabled={!canEdit || saving || chain.steps.length <= 1 || activeSteps.length <= 1} onClick={() => removeStep(chainIndex)}>Delete</button>
                  </div>
                </div>
                <pre>{previewPrompts[index]}</pre>
              </article>
            </Fragment>;
          })}
        </div> : <p className="prompt-preview-help">No model request will be made until at least one link is enabled.</p>}
        {inactiveSteps.length > 0 && <details className="prompt-inactive-links">
          <summary>Inactive prompts ({inactiveSteps.length})</summary>
          <div className="prompt-inactive-list">
            {inactiveSteps.map((step) => {
              const chainIndex = chain.steps.indexOf(step);
              return <div className="prompt-inactive-link" key={step.id || `${surface}-inactive-${chainIndex}`}>
                <span className="prompt-step-number">{String(chainIndex + 1).padStart(2, '0')}</span>
                <label className="prompt-live-link-toggle"><input type="checkbox" checked={false} disabled={!canEdit || saving} aria-label={`Activate: ${step.title}`} onChange={() => toggleStep(chainIndex, true)} /><span>Active</span></label>
                <strong>{step.title}<span className="prompt-link-model">{catalog.models.find(model => model.id === step.modelId)?.name ?? 'Model not configured'} · {step.includeImage ? 'Photo + text' : 'Text only'}</span></strong>
                <div className="prompt-live-link-actions">
                  <button type="button" className="button button-quiet" disabled={!canEdit || saving} onClick={() => openPromptEditor(chainIndex)}>Edit prompt</button>
                  <button type="button" className="button button-quiet" aria-label={`Move ${step.title} up`} disabled={!canEdit || saving || chainIndex === 0} onClick={() => moveStep(chainIndex, -1)}>↑</button>
                  <button type="button" className="button button-quiet" aria-label={`Move ${step.title} down`} disabled={!canEdit || saving || chainIndex === chain.steps.length - 1} onClick={() => moveStep(chainIndex, 1)}>↓</button>
                  <button type="button" className="button button-danger" aria-label={`Delete ${step.title}`} disabled={!canEdit || saving || chain.steps.length <= 1} onClick={() => removeStep(chainIndex)}>Delete</button>
                </div>
              </div>;
            })}
          </div>
        </details>}
      </section>
    </> : !loading ? <p className="prompt-studio-message" role="status">No prompt chain configuration was returned.</p> : null}

    <dialog
      ref={promptDialogRef}
      className="prompt-editor-dialog prompt-link-editor-dialog"
      aria-labelledby="prompt-link-editor-title"
      onCancel={(event) => { event.preventDefault(); closePromptEditor(); }}
    >
      {editingPrompt && <>
        <div className="prompt-editor-heading">
          <div><h2 id="prompt-link-editor-title">Edit prompt link</h2><p>Only this link will be changed. Other links and their order stay the same.</p></div>
          <button type="button" className="button button-quiet prompt-editor-close" aria-label="Close prompt editor" disabled={saving} onClick={closePromptEditor}>×</button>
        </div>
        <label className="prompt-step-field">Link name<input value={editingPrompt.step.title} maxLength={80} disabled={saving} onChange={(event) => updatePromptDraft({ title: event.target.value })} /></label>
        <label className="prompt-step-field">AI model<select value={editingPrompt.step.modelId ?? ''} disabled={saving} onChange={event => updatePromptDraft({ modelId: event.target.value })}><option value="" disabled>Choose a model</option>{catalog.models.map(model => <option key={model.id} value={model.id}>{model.name} · {PROVIDERS[model.provider]}</option>)}</select></label>
        <label className="prompt-photo-toggle"><input type="checkbox" checked={editingPrompt.step.includeImage} disabled={saving} onChange={event => updatePromptDraft({ includeImage: event.target.checked })} /><span>Include uploaded photo</span></label>
        <p className="prompt-step-help">The first active link must use a model that accepts photos. Turn this off for later links that use text-only models.</p>
        <label className="prompt-step-field">Link instructions<textarea value={editingPrompt.step.prompt} maxLength={3000} rows={8} disabled={saving} onChange={(event) => updatePromptDraft({ prompt: event.target.value })} /></label>
        <p className="prompt-step-help">Use <code>{'{{style}}'}</code> to include all three humor styles. This link receives the previous link’s output, if any.</p>
        {error && <p className="form-error prompt-studio-alert" role="alert">{error}</p>}
        <div className="prompt-editor-actions prompt-link-editor-actions">
          <button type="button" className="button button-quiet" disabled={saving} onClick={closePromptEditor}>Cancel</button>
          <button type="button" className="button button-dark" disabled={saving || !editingPrompt.step.title.trim() || !editingPrompt.step.prompt.trim() || !editingPrompt.step.modelId} onClick={() => void savePrompt()}>{saving ? 'Saving…' : 'Save prompt'}</button>
        </div>
      </>}
    </dialog>

    <dialog
      ref={createDialogRef}
      className="prompt-editor-dialog prompt-link-editor-dialog"
      aria-labelledby="create-prompt-title"
      onCancel={(event) => { event.preventDefault(); closeCreatePrompt(); }}
    >
      {newPromptDraft && <>
        <div className="prompt-editor-heading">
          <div><h2 id="create-prompt-title">Create new prompt</h2><p>This will be added as the next link in the active chain.</p></div>
          <button type="button" className="button button-quiet prompt-editor-close" aria-label="Close create prompt dialog" disabled={saving} onClick={closeCreatePrompt}>×</button>
        </div>
        <label className="prompt-step-field">Link name<input value={newPromptDraft.title} maxLength={80} disabled={saving} onChange={(event) => updateNewPromptDraft({ title: event.target.value })} /></label>
        <label className="prompt-step-field">AI model<select value={newPromptDraft.modelId ?? ''} disabled={saving} onChange={event => updateNewPromptDraft({ modelId: event.target.value })}><option value="" disabled>Choose a model</option>{catalog.models.map(model => <option key={model.id} value={model.id}>{model.name} · {PROVIDERS[model.provider]}</option>)}</select></label>
        <label className="prompt-photo-toggle"><input type="checkbox" checked={newPromptDraft.includeImage} disabled={saving} onChange={event => updateNewPromptDraft({ includeImage: event.target.checked })} /><span>Include uploaded photo</span></label>
        <p className="prompt-step-help">Text-only links receive the previous link’s output. Include the photo only when this model accepts image input.</p>
        <label className="prompt-step-field">Link instructions<textarea value={newPromptDraft.prompt} maxLength={3000} rows={8} disabled={saving} onChange={(event) => updateNewPromptDraft({ prompt: event.target.value })} /></label>
        <p className="prompt-step-help">Use <code>{'{{style}}'}</code> to include all three humor styles. This new link will receive the previous link’s output.</p>
        {error && <p className="form-error prompt-studio-alert" role="alert">{error}</p>}
        <div className="prompt-editor-actions prompt-link-editor-actions">
          <button type="button" className="button button-quiet" disabled={saving} onClick={closeCreatePrompt}>Cancel</button>
          <button type="button" className="button button-dark" disabled={saving || !newPromptDraft.title.trim() || !newPromptDraft.prompt.trim() || !newPromptDraft.modelId} onClick={() => void createPrompt()}>{saving ? 'Creating…' : 'Create prompt'}</button>
        </div>
      </>}
    </dialog>

    {error && !editingPrompt && !newPromptDraft && <p className="form-error prompt-studio-alert" role="alert">{error}</p>}
    {notice && <p className="prompt-studio-notice" role="status">{notice}</p>}
  </div>;
}
