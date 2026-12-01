'use client';

import { useEffect, useRef, useState } from 'react';
import type { Keyword, KeywordListResult } from '../../lib/keywords';

type Props = {
  generation: { id: string; title: string };
  csrf: string;
  onClose: () => void;
  onSaved: () => void;
};

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, cache: 'no-store' });
  let result: unknown;
  try {
    result = await response.json();
  } catch {
    throw new Error('The keyword service returned an invalid response. Please refresh and try again.');
  }
  if (!response.ok) {
    const message = result && typeof result === 'object' && 'error' in result && typeof result.error === 'string'
      ? result.error
      : 'Could not complete this keyword request.';
    throw new Error(message);
  }
  return result as T;
}

function sameIds(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every(id => right.includes(id));
}

export default function GenerationKeywordsEditor({ generation, csrf, onClose, onSaved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [keywords, setKeywords] = useState<Keyword[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [originalIds, setOriginalIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [tooManySelected, setTooManySelected] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (element && !element.open) {
      element.showModal();
      element.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus();
    }

    const controller = new AbortController();
    void (async () => {
      setLoading(true);
      setError('');
      try {
        const [catalog, assignments] = await Promise.all([
          requestJson<KeywordListResult>('/api/keywords', { signal: controller.signal }),
          requestJson<{ generation_id: string; keyword_ids: string[] }>(`/api/keyword-memes/${generation.id}`, { signal: controller.signal }),
        ]);
        if (!Array.isArray(catalog.keywords) || !Array.isArray(assignments.keyword_ids)
          || assignments.keyword_ids.some(id => typeof id !== 'string')
          || assignments.keyword_ids.length > 4) {
          throw new Error('The keyword service returned invalid assignment details.');
        }
        const catalogIds = new Set(catalog.keywords.map(keyword => keyword.id));
        if (assignments.keyword_ids.some(id => !catalogIds.has(id))) {
          throw new Error('Some assigned keywords are no longer available. Reload the library and try again.');
        }
        setKeywords(catalog.keywords);
        setSelectedIds(assignments.keyword_ids);
        setOriginalIds(assignments.keyword_ids);
      } catch (cause) {
        if (!controller.signal.aborted) setError((cause as Error).message);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();

    return () => {
      controller.abort();
      if (element?.open) element.close();
      if (previous?.isConnected) previous.focus();
    };
  }, [generation.id]);

  function toggle(id: string) {
    setError('');
    setTooManySelected(false);
    if (selectedIds.includes(id)) {
      setSelectedIds(current => current.filter(value => value !== id));
    } else if (selectedIds.length >= 4) {
      setError('Choose up to four relevant keywords.');
      setTooManySelected(true);
    } else {
      setSelectedIds(current => [...current, id]);
    }
  }

  async function save() {
    if (saving || loading || tooManySelected || sameIds(selectedIds, originalIds)) return;
    setSaving(true);
    setError('');
    try {
      await requestJson(`/api/keyword-memes/${generation.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({ keyword_ids: selectedIds, expected_keyword_ids: originalIds }),
      });
      onSaved();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog ref={dialog} className="generation-keyword-dialog" aria-labelledby="generation-keyword-title" onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}>
      <div className="generation-keyword-heading">
        <div><span className="eyebrow">GENERATIONS LIBRARY</span><h2 id="generation-keyword-title">Edit meme keywords</h2></div>
        <button type="button" className="icon-button" aria-label="Close keyword editor" disabled={saving} onClick={onClose}>×</button>
      </div>
      <p className="modal-description">Add or remove labels for this image-and-caption pair. Other captions using the same image are unchanged.</p>
      <p className="generation-keyword-caption">{generation.title}</p>
      <p className="generation-keyword-count">{selectedIds.length} selected · choose up to four</p>
      {loading ? <p role="status">Loading keyword assignments…</p> : (
        <fieldset className="generation-keyword-options" disabled={saving}>
          <legend className="sr-only">Keywords</legend>
          {keywords.map(keyword => {
            const selected = selectedIds.includes(keyword.id);
            return <label className="generation-keyword-option" key={keyword.id}>
              <input
                type="checkbox"
                checked={selected}
                disabled={!keyword.active && !selected}
                onChange={() => toggle(keyword.id)}
              />
              <span>{keyword.name}{!keyword.active && ' · inactive'}</span>
            </label>;
          })}
          {!keywords.length && <p>No keywords are available. Add one from the Keywords page first.</p>}
        </fieldset>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="form-actions">
        <button type="button" className="button button-quiet" disabled={saving} onClick={onClose}>Cancel</button>
        <button type="button" className="button button-dark" disabled={loading || saving || tooManySelected || sameIds(selectedIds, originalIds)} onClick={() => void save()}>{saving ? 'Saving…' : 'Save keywords'}</button>
      </div>
    </dialog>
  );
}
