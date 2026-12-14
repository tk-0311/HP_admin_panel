'use client';

import { useState } from 'react';
import SourceChainViewer from './SourceChainViewer';
import type { SourceChain, SourceDraftSettings as Settings } from './SourceMemePresentation';

export type SourceDraftSettingsInput = {
  expected_revision: number; article_chain_id: string | null; event_chain_id: string | null; auto_enabled: boolean;
};

export function initialSourceDraftChoices(chains: SourceChain[], settings: Settings | null) {
  const preferred = (kind: 'article' | 'event') => chains.find(chain => (kind === 'event' ? /^events?\b/i : /^(news|articles?)\b/i).test(chain.name.trim()))?.id ?? '';
  const configured = !!settings?.article_chain_id || !!settings?.event_chain_id;
  return { article_chain_id: settings?.article_chain_id ?? preferred('article'), event_chain_id: settings?.event_chain_id ?? preferred('event'), auto_enabled: configured ? settings!.auto_enabled : true };
}

export function sourceDraftSettingsPayload(choices: { article_chain_id: string; event_chain_id: string; auto_enabled: boolean }, chains: SourceChain[], revision: number): SourceDraftSettingsInput {
  const article = chains.some(chain => chain.id === choices.article_chain_id) ? choices.article_chain_id : null;
  const event = chains.some(chain => chain.id === choices.event_chain_id) ? choices.event_chain_id : null;
  if (choices.auto_enabled && (!article || !event)) throw new Error('Choose an Events prompt chain and an Articles prompt chain before enabling automatic drafts.');
  return { expected_revision: revision, article_chain_id: article, event_chain_id: event, auto_enabled: choices.auto_enabled };
}

export default function SourceDraftSettings({ settings, chains, setupRequired, disabled, onSave }: {
  settings: Settings | null; chains: SourceChain[]; setupRequired: boolean; disabled: boolean;
  onSave: (input: SourceDraftSettingsInput) => Promise<void>;
}) {
  const [choices, setChoices] = useState(() => initialSourceDraftChoices(chains, settings));
  const [saving, setSaving] = useState(false), [error, setError] = useState('');
  const validArticle = chains.some(chain => chain.id === choices.article_chain_id), validEvent = chains.some(chain => chain.id === choices.event_chain_id);
  const complete = validArticle && validEvent;
  const dirty = !settings || choices.article_chain_id !== settings.article_chain_id || choices.event_chain_id !== settings.event_chain_id || choices.auto_enabled !== settings.auto_enabled;
  const blocked = disabled || saving || setupRequired || !settings;
  const configured = !!settings?.article_chain_id && !!settings.event_chain_id;
  let status = '';
  if (dirty) status = 'Save your prompt choices to use these settings.';
  else if (!configured) status = 'Choose both prompt chains to prepare drafts.';
  else if (!settings?.auto_enabled) status = 'Automatic drafts are paused. You can still generate a draft now.';
  async function save() {
    if (blocked || (choices.auto_enabled && !complete) || !dirty || !settings) return;
    setSaving(true); setError('');
    try { await onSave(sourceDraftSettingsPayload(choices, chains, settings.revision)); }
    catch (cause) { setError((cause as Error).message); }
    finally { setSaving(false); }
  }
  function select(sourceType: 'Events' | 'Articles', field: 'event_chain_id' | 'article_chain_id') {
    const selected = choices[field];
    const chain = chains.find(entry => entry.id === selected);
    const controlId = `source-${field}`, identityId = `${controlId}-identity`;
    return <div className="source-chain-field">
      <label htmlFor={controlId}>{sourceType} prompt chain</label>
      <div className="source-chain-controls">
        <select id={controlId} aria-describedby={selected ? identityId : undefined} value={selected} disabled={blocked || !chains.length} onChange={event => { setChoices(current => ({ ...current, [field]: event.target.value })); setError(''); }}>
          <option value="">Choose a prompt chain</option>
          {selected && !chain && <option value={selected} disabled>Saved chain is unavailable</option>}
          {chains.map(entry => <option key={entry.id} value={entry.id}>{entry.name} · {entry.id} · revision {entry.revision}</option>)}
        </select>
        {chain && <SourceChainViewer key={chain.id} chain={chain} sourceType={sourceType} />}
      </div>
      {selected && <p className="source-chain-id" id={identityId}><span>Chain ID</span><code>{selected}</code></p>}
    </div>;
  }
  return <section className="panel source-draft-settings" aria-labelledby="source-draft-settings-heading" aria-busy={saving}>
    <div className="source-settings-heading"><div><span className="eyebrow">PROMPTS FOR YOUR SOURCES</span><h2 id="source-draft-settings-heading">Choose prompt chains</h2></div></div>
    <div className="source-settings-fields">{select('Events', 'event_chain_id')}{select('Articles', 'article_chain_id')}</div>
    <label className="source-settings-toggle"><input type="checkbox" checked={choices.auto_enabled} disabled={blocked} onChange={event => { setChoices(current => ({ ...current, auto_enabled: event.target.checked })); setError(''); }} /><span>Automatically prepare drafts for all eligible sources</span></label>
    {setupRequired || !settings ? <p className="source-notice">Automatic draft generation still needs to be enabled for this Admin panel. Existing drafts remain available for review.</p>
      : !chains.length ? <p className="source-notice">No compatible prompt chains are available. Save a text-only chain in Prompt Studio, then refresh.</p>
      : status && <p className="source-settings-status" role="status">{status}</p>}
    <button type="button" className="button button-dark" disabled={blocked || (choices.auto_enabled && !complete) || !dirty} onClick={() => void save()}>{saving ? 'Saving prompt choices…' : 'Save prompt choices'}</button>
    {error && <p className="source-action-error" role="alert">{error}</p>}
  </section>;
}
