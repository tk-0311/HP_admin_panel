'use client';
import { useEffect, useRef, useState } from 'react';
import { buildCaptionStagePrompt } from '../../lib/prompt-chain';
import { parseCaptionPromptChain, type CaptionPromptChain, type PromptStep } from '../../lib/chain-contract';
import { PROVIDERS, type AiModel } from '../../lib/ai-models';

type Surface = 'humor_project' | 'admin_panel';
type Model = AiModel & { configured: boolean; configuration_error?: string; capabilities: { image_input: boolean | null; image_output: boolean | null; source: string | null } };
const surfaces = [{ id: 'humor_project' as const, label: 'Humor Project' }, { id: 'admin_panel' as const, label: 'Admin Panel' }];
const inputLabel = (model?: Model) => model?.capabilities.image_input === true ? 'Image + text input' : model?.capabilities.image_input === false ? 'Text input only' : 'Image support unverified';
export default function PromptsPanel({ csrf }: { csrf: string }) {
  const [chains, setChains] = useState<CaptionPromptChain[]>([]);
  const [surface, setSurface] = useState<Surface>('humor_project');
  const [models, setModels] = useState<Model[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const drag = useRef<number | null>(null);
  const chain = chains.find(item => item.surface === surface);
  const active = chain?.steps.filter(step => step.enabled !== false) ?? [];
  async function request(path: string, init: RequestInit = {}) {
    const response = await fetch(path, { ...init, cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, ...init.headers } });
    const data = await response.json(); if (!response.ok) throw new Error(data.error || 'The request failed.'); return data;
  }
  async function load() {
    setLoading(true); setError('');
    try { const data = await request('/api/prompt-chains'); setChains(data.chains); setModels(data.models); setDirty(false); }
    catch (error) { setError(error instanceof Error ? error.message : 'Could not load chains.'); }
    finally { setLoading(false); }
  }
  useEffect(() => { if (csrf) void load(); }, [csrf]);
  useEffect(() => { const handler = (event: BeforeUnloadEvent) => { if (dirty) event.preventDefault(); }; window.addEventListener('beforeunload', handler); return () => window.removeEventListener('beforeunload', handler); }, [dirty]);
  function update(values: Partial<CaptionPromptChain>) { setChains(items => items.map(item => item.surface === surface ? { ...item, ...values } : item)); setDirty(true); setNotice(''); }
  function updateStep(index: number, values: Partial<PromptStep>) { if (chain) update({ steps: chain.steps.map((step, i) => i === index ? { ...step, ...values } : step) }); }
  function move(from: number, to: number) { if (!chain || to < 0 || to >= chain.steps.length) return; const steps = [...chain.steps]; const [step] = steps.splice(from, 1); steps.splice(to, 0, step); update({ steps: steps.map((step, position) => ({ ...step, position })) }); }
  function add() { if (!chain || chain.steps.length >= 20) return; const model = models.find(item => item.id === chain.steps.at(-1)?.model_id) ?? models[0]; update({ steps: [...chain.steps, { id: crypto.randomUUID(), position: chain.steps.length, title: '', prompt: '', model_id: model?.id ?? '', model: model?.model_id ?? '', include_image: false, output_type: 'text', enabled: true }] }); }
  async function save() {
    if (!chain) return;
    const normalized = { ...chain, steps: chain.steps.map((step, position) => ({ ...step, position })) };
    if (!parseCaptionPromptChain(normalized)) { setError('Use 1–20 steps with names, prompts and models. Enable at least one step, include the photo on the first active step, and reference only earlier active steps.'); return; }
    for (const step of active) { const model = models.find(item => item.id === step.model_id); if (!model || (step.include_image && model.capabilities.image_input !== true)) { setError(`${step.title}: choose a verified image-capable model or turn off the source image.`); return; } }
    setSaving(true); setError('');
    try { await request('/api/prompt-chains', { method: 'PUT', body: JSON.stringify(normalized) }); await load(); setNotice('Chain saved. Prompt Studio and the application use this same revision.'); }
    catch (error) { setError(error instanceof Error ? error.message : 'Could not save.'); }
    finally { setSaving(false); }
  }
  return <div className="prompt-studio">
    <div className="prompt-studio-tabs" role="tablist" aria-label="Caption application">{surfaces.map(item => <button type="button" key={item.id} role="tab" aria-selected={surface === item.id} className={`prompt-studio-tab${surface === item.id ? ' active' : ''}`} disabled={saving} onClick={() => { if (dirty) { if (!window.confirm('Discard unsaved chain changes?')) return; void load(); } setSurface(item.id); setError(''); setNotice(''); }}>{item.label}</button>)}</div>
    <div className="prompt-chain-heading"><div><h2>{chain?.name ?? 'Shared prompt chains'}</h2><p>These are the same chains, steps and model assignments used by Prompt Studio. All generation runs through the prompt_chain application.</p></div><div className="prompt-step-actions"><a className="button button-quiet" href="https://prompt-chain-chi.vercel.app/" target="_blank" rel="noreferrer">Open Prompt Studio ↗</a><button className="button button-quiet" disabled={loading || saving} onClick={() => { if (!dirty || window.confirm('Discard unsaved chain changes?')) void load(); }}>Refresh</button><button className="button button-dark" disabled={!dirty || saving || loading} onClick={() => void save()}>{saving ? 'Saving…' : 'Save chain'}</button></div></div>
    {error && <p className="form-error" role="alert">{error}</p>}{notice && <p className="prompt-studio-notice" role="status">{notice}</p>}
    {loading ? <p role="status">Loading chains and model capabilities…</p> : chain && <>
      <div className="prompt-chain-details"><label className="prompt-step-field">Chain name<input value={chain.name} maxLength={100} disabled={saving} onChange={event => update({ name: event.target.value })}/></label><label className="prompt-step-field">Description<textarea value={chain.description} rows={2} maxLength={1000} disabled={saving} onChange={event => update({ description: event.target.value })}/></label><p className="prompt-step-help">{dirty ? 'Unsaved changes' : `Revision ${chain.revision}`} · {active.length} active steps · Drag steps or use the arrows to reorder.</p></div>
      <div className="prompt-preview-chain">{chain.steps.map((step, index) => {
        const model = models.find(item => item.id === step.model_id); const activeIndex = active.findIndex(item => item.id === step.id);
        return <article key={step.id} className="prompt-step-preview" onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); if (drag.current !== null) move(drag.current, index); drag.current = null; }}>
          <div className="prompt-step-preview-heading"><h3>Step {index + 1} · {step.title || 'Untitled step'}</h3><div className="prompt-step-actions"><button type="button" className="button button-quiet" draggable disabled={saving} onDragStart={() => { drag.current = index; }} onDragEnd={() => { drag.current = null; }} aria-label={`Drag step ${index + 1}`}>⠿</button><button className="button button-quiet" aria-label={`Move step ${index + 1} up`} disabled={saving || index === 0} onClick={() => move(index, index - 1)}>↑</button><button className="button button-quiet" aria-label={`Move step ${index + 1} down`} disabled={saving || index === chain.steps.length - 1} onClick={() => move(index, index + 1)}>↓</button><button className="button button-danger" disabled={saving || chain.steps.length === 1} onClick={() => update({ steps: chain.steps.filter(item => item.id !== step.id) })}>Delete</button></div></div>
          <label className="prompt-photo-toggle"><input type="checkbox" checked={step.enabled !== false} disabled={saving} onChange={event => updateStep(index, { enabled: event.target.checked })}/>Enable this step</label>
          <label className="prompt-step-field">Step name<input value={step.title} maxLength={100} disabled={saving} onChange={event => updateStep(index, { title: event.target.value })}/></label>
          <label className="prompt-step-field">Prompt<textarea value={step.prompt} maxLength={12000} rows={5} disabled={saving} onChange={event => updateStep(index, { prompt: event.target.value })}/></label>
          <div className="prompt-model-row"><label className="prompt-step-field">Model<select value={step.model_id} disabled={saving} onChange={event => { const chosen = models.find(item => item.id === event.target.value); if (chosen) updateStep(index, { model_id: chosen.id, model: chosen.model_id }); }}><option value="" disabled>Choose a model</option>{models.map(item => <option key={item.id} value={item.id}>{item.name} · {inputLabel(item)}</option>)}</select></label><label className="prompt-step-field">Output<select value={step.output_type} disabled><option value="text">Text</option></select></label></div>
          <p className="prompt-step-help">{model && PROVIDERS[model.provider]} · {inputLabel(model)}{model?.capabilities.source && <> · <a href={model.capabilities.source} target="_blank" rel="noreferrer">Provider specifications ↗</a></>}</p>
          {model?.configuration_error && <p className="form-error">{model.configuration_error}</p>}
          <label className="prompt-photo-toggle"><input type="checkbox" checked={step.include_image} disabled={saving || (!step.include_image && model?.capabilities.image_input !== true)} onChange={event => updateStep(index, { include_image: event.target.checked })}/>Include the original source image</label>
          <p className="prompt-step-help">Use <code>{'{{previous}}'}</code>, <code>{'{{step:1}}'}</code> or <code>{'{{style}}'}</code>. The previous step’s text flows forward automatically.</p>
          {activeIndex >= 0 && <details><summary>Preview generated prompt</summary><pre>{buildCaptionStagePrompt({ ...chain, steps: active }, 'all', activeIndex, activeIndex ? `[Output from step ${activeIndex}]` : '', active.slice(0, activeIndex).map((_, i) => `[Output from step ${i + 1}]`))}</pre></details>}
        </article>;
      })}</div><button type="button" className="button button-quiet" disabled={saving || chain.steps.length >= 20} onClick={add}>＋ Add step · {chain.steps.length}/20</button>
    </>}
  </div>;
}
