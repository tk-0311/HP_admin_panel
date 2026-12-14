'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { PROMPT_STUDIO_URL } from '../../lib/admin-navigation';
import type { SourceChainDetail } from '../../lib/source-chain-detail';
import type { SourceChain } from './SourceMemePresentation';

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; chain: SourceChainDetail };

function studioChainUrl(chainId: string) {
  const url = new URL(PROMPT_STUDIO_URL);
  url.searchParams.set('chain', chainId);
  return url.href;
}

export default function SourceChainViewer({ chain, sourceType }: {
  chain: SourceChain;
  sourceType: 'Events' | 'Articles';
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<LoadState>({ status: 'loading' });

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/source-memes/chains/${encodeURIComponent(chain.id)}`, {
          cache: 'no-store', signal: controller.signal,
        });
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) {
          setResult({ status: 'error', message: typeof data?.error === 'string' ? data.error : 'The prompt chain could not be loaded.' });
        } else if (data?.id === chain.id && Array.isArray(data.steps) && data.steps.length > 0) {
          setResult({ status: 'ready', chain: data });
        } else {
          setResult({ status: 'error', message: 'The prompt chain returned incomplete details.' });
        }
      } catch {
        if (!controller.signal.aborted) setResult({ status: 'error', message: 'The prompt chain could not be loaded.' });
      }
    }
    void load();
    return () => controller.abort();
  }, [open, chain.id, attempt]);

  function view() {
    setResult({ status: 'loading' });
    dialog.current?.showModal();
    setOpen(true);
  }

  function retry() {
    setResult({ status: 'loading' });
    setAttempt(value => value + 1);
  }

  const detail = result.status === 'ready' ? result.chain : null;
  return (
    <>
      <button type="button" className="button button-quiet source-view-chain" aria-label={`View chain for ${sourceType}`} aria-haspopup="dialog" onClick={view}>
        View chain
      </button>
      <dialog ref={dialog} className="source-chain-dialog" aria-labelledby={titleId} onClose={() => setOpen(false)}>
        <header className="source-chain-dialog-header">
          <h2 id={titleId}>{detail?.name ?? chain.name}</h2>
          <button type="button" className="button button-quiet" onClick={() => dialog.current?.close()}>Close</button>
        </header>
        <div className="source-chain-dialog-body">
          {result.status === 'loading' && <p className="source-help" role="status">Loading prompt chain…</p>}
          {result.status === 'error' && <>
            <p className="source-action-error" role="alert">{result.message}</p>
            <button type="button" className="button button-quiet" onClick={retry}>Try again</button>
          </>}
          {detail && <>
            <p className="source-chain-id"><span>Chain ID</span><code>{detail.id}</code><span>Revision {detail.revision}</span></p>
            {detail.description && <p className="source-chain-description">{detail.description}</p>}
            <section className="source-chain-inputs">
              <h3>Inputs from News &amp; Events</h3>
              <p>Each step receives the source details, saved image descriptions, and caption settings. When caption metadata is enabled, the input includes the available keywords. After the first step, it also includes the previous step’s output.</p>
            </section>
            <ol className="source-chain-steps" aria-label="Active chain steps">
              {detail.steps.map(step => <li key={step.id}>
                <h3>{step.title}</h3>
                <p className="source-chain-step-meta">Model <code>{step.model}</code></p>
                {step.variables.length > 0 && <p className="source-chain-step-meta">Prompt variables {step.variables.map(variable => <code key={variable}>{variable}</code>)}</p>}
                <pre>{step.prompt}</pre>
              </li>)}
            </ol>
            {detail.canEditInStudio && <a className="button button-dark" href={studioChainUrl(detail.id)} target="_blank" rel="noopener noreferrer">Edit in Prompt Studio ↗</a>}
          </>}
        </div>
      </dialog>
    </>
  );
}
