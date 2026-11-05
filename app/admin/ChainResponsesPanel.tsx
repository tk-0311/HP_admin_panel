'use client';

import { useEffect, useRef, useState } from 'react';
import type { ChainResponseStep } from '../../lib/chain-responses';
import { failurePhaseLabels } from '../../lib/operations-diagnostics';

type Run = {
  id: string; surface: 'humor_project' | 'admin_panel' | 'prompt_studio'; status: 'completed' | 'failed';
  duration_ms: number; step_count: number; failure_phase: string | null; created_at: string;
};
type RunDetail = Run & { steps: ChainResponseStep[] };
const appLabel = (surface: string) => surface === 'admin_panel' ? 'Admin Panel' : surface === 'prompt_studio' ? 'Prompt Studio' : 'Humor Project';
const timestamp = (value: string) => new Date(value).toLocaleString('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });
const stepLabel = { completed: 'Response received', failed: 'Failed', not_run: 'Not run' };

export default function ChainResponsesPanel() {
  const [surface, setSurface] = useState('all');
  const [status, setStatus] = useState('all');
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [runs, setRuns] = useState<Run[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [selected, setSelected] = useState<RunDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const detailRequest = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    detailRequest.current++;
    setSelectedId(''); setSelected(null); setDetailLoading(false); setDetailError('');
    async function load() {
      setLoading(true); setError(''); setRuns([]);
      try {
        const query = new URLSearchParams({ surface, status, offset: String(offset) });
        const response = await fetch(`/api/prompt-responses?${query}`, { cache: 'no-store', signal: controller.signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Could not load response history.');
        setRuns(result.runs); setTotal(result.total);
      } catch (cause) {
        if (!controller.signal.aborted) { setError(cause instanceof Error ? cause.message : 'Could not load response history.'); setTotal(0); }
      } finally { if (!controller.signal.aborted) setLoading(false); }
    }
    void load();
    return () => { controller.abort(); detailRequest.current++; };
  }, [surface, status, offset, revision]);

  async function openRun(id: string) {
    const request = ++detailRequest.current;
    setSelectedId(id); setSelected(null); setDetailLoading(true); setDetailError('');
    try {
      const response = await fetch(`/api/prompt-responses/${id}`, { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not load these responses.');
      if (request === detailRequest.current) setSelected(result.run);
    } catch (cause) {
      if (request === detailRequest.current) setDetailError(cause instanceof Error ? cause.message : 'Could not load these responses.');
    } finally { if (request === detailRequest.current) setDetailLoading(false); }
  }

  return <div className="chain-responses">
    <div className="chain-response-controls panel">
      <label>Application<select value={surface} onChange={event => { setSurface(event.target.value); setOffset(0); }}><option value="all">All platforms</option><option value="humor_project">Humor Project</option><option value="admin_panel">Admin Panel</option><option value="prompt_studio">Prompt Studio</option></select></label>
      <label>Chain result<select value={status} onChange={event => { setStatus(event.target.value); setOffset(0); }}><option value="all">All runs</option><option value="completed">Completed</option><option value="failed">Failed</option></select></label>
      <button type="button" className="button button-quiet" disabled={loading} onClick={() => setRevision(value => value + 1)}>Refresh history</button>
    </div>
    <p className="chain-response-help">Read the response returned by each enabled link, including intermediate text and final captions. History starts with new generations; earlier responses were not saved.</p>
    <section className="panel table-panel" aria-label="Caption chain runs" aria-busy={loading}>
      {error && <p className="operations-empty" role="alert">{error}</p>}
      <div className="table-scroll"><table><thead><tr><th>GENERATED</th><th>APPLICATION</th><th>RESULT</th><th>LINKS</th><th>DURATION</th><th>RESPONSES</th></tr></thead><tbody>
        {runs.map(run => <tr key={run.id} className={selectedId === run.id ? 'chain-run-selected' : undefined}>
          <td>{timestamp(run.created_at)}</td><td>{appLabel(run.surface)}</td><td><span className={`request-outcome outcome-${run.status === 'completed' ? 'success' : 'failure'}`}>{run.status === 'completed' ? 'Completed' : 'Failed'}</span></td><td>{run.step_count}</td><td>{(run.duration_ms / 1000).toFixed(1)} s</td>
          <td><button type="button" className="text-link" aria-pressed={selectedId === run.id} aria-label={`View responses for ${appLabel(run.surface)} at ${timestamp(run.created_at)}`} onClick={() => void openRun(run.id)}>View responses ↗</button></td>
        </tr>)}
        {!runs.length && <tr><td colSpan={6} className="request-history-empty">{loading ? 'Loading response history…' : error ? 'Response history could not be loaded.' : 'No recorded runs match these filters. Generate captions to record the next chain’s responses.'}</td></tr>}
      </tbody></table></div>
      <div className="request-pagination"><span role="status">{loading ? 'Loading…' : `${total ? offset + 1 : 0}–${Math.min(offset + runs.length, total)} of ${total} runs`}</span><div>
        <button type="button" className="button button-secondary" disabled={loading || offset === 0} onClick={() => setOffset(value => Math.max(0, value - 20))}>Previous</button>
        <button type="button" className="button button-secondary" disabled={loading || offset + runs.length >= total} onClick={() => setOffset(value => value + 20)}>Next</button>
      </div></div>
    </section>
    {detailLoading && <p role="status" className="chain-response-help">Loading link responses…</p>}
    {detailError && <p role="alert" className="form-error">{detailError}</p>}
    {selected && <section aria-labelledby="chain-response-detail-title" className="chain-response-detail">
      <div className="chain-response-detail-heading"><div><span className="eyebrow">{appLabel(selected.surface)} · {timestamp(selected.created_at)}</span><h2 id="chain-response-detail-title">Responses from this run</h2><p>{selected.status === 'completed' ? 'All enabled links completed.' : `Chain stopped: ${failurePhaseLabels[selected.failure_phase || ''] || 'Unexpected failure'}.`} Run {selected.id}</p></div></div>
      {selected.steps.map(step => <details className="panel chain-step-response" key={step.index} open>
        <summary><span><strong>Link {step.index} · {step.title}</strong><small>{step.modelName || 'Unassigned model'} · {step.model || 'Unavailable'} · {step.provider || 'Unknown provider'} · {step.includeImage ? 'Photo + text' : 'Text only'}{step.durationMs === null ? '' : ` · ${(step.durationMs / 1000).toFixed(1)} s`}</small></span><span className={`chain-step-state state-${step.status}`}>{stepLabel[step.status]}</span></summary>
        {step.response !== null ? <pre tabIndex={0} aria-label={`Response from link ${step.index}: ${step.title}`}>{step.response}</pre> : <p className="chain-response-help">{step.status === 'not_run' ? 'This link was not run.' : 'No response text was returned by this link.'}</p>}
      </details>)}
    </section>}
  </div>;
}
