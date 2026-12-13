import type { SavedImage } from '../../lib/saved-images';
import type { SourceChain, SourceItem } from './SourceMemePresentation';

export type SourceSuggestion = {
  image: SavedImage; reason: string; caption: string;
};
export type SourceSuggestionsResponse = {
  version: 1; source_revision: number; candidate_count: number; missing_description_count: number;
  partial_catalog: boolean; chain_id: string; chain_revision: number; recommended_image_id: string; suggestions: SourceSuggestion[];
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function defaultSourceConceptChain(chains: SourceChain[], kind: SourceItem['kind'], selectedId?: string): SourceChain | undefined {
  const prefixes = kind === 'event' ? ['event'] : ['news', 'article'];
  return chains.find(chain => chain.id === selectedId)
    ?? chains.find(chain => prefixes.some(prefix => chain.name.trim().toLowerCase().startsWith(prefix)))
    ?? chains[0];
}

export function parseSourceSuggestions(value: unknown, expectedRevision: number, expectedChain: Pick<SourceChain, 'id' | 'revision'>): SourceSuggestionsResponse {
  const data = value as SourceSuggestionsResponse | null;
  const invalid = () => new Error('These suggestions could not be verified. Refresh the source and try again.');
  const fields = ['version', 'source_revision', 'candidate_count', 'missing_description_count', 'partial_catalog', 'chain_id', 'chain_revision', 'recommended_image_id', 'suggestions'];
  if (!data || Object.keys(data).some(field => !fields.includes(field)) || data.version !== 1 || data.source_revision !== expectedRevision
    || typeof data.chain_id !== 'string' || !uuid.test(data.chain_id) || data.chain_id !== expectedChain.id
    || !Number.isSafeInteger(data.chain_revision) || data.chain_revision < 1 || data.chain_revision !== expectedChain.revision
    || typeof data.recommended_image_id !== 'string' || !uuid.test(data.recommended_image_id)
    || !Number.isSafeInteger(data.candidate_count) || data.candidate_count < 1 || data.candidate_count > 100
    || !Number.isSafeInteger(data.missing_description_count) || data.missing_description_count < 0
    || typeof data.partial_catalog !== 'boolean' || !Array.isArray(data.suggestions) || data.suggestions.length < 1
    || data.suggestions.length > Math.min(3, data.candidate_count)) throw invalid();
  const seen = new Set<string>();
  for (const suggestion of data.suggestions) {
    const image = suggestion?.image;
    if (!suggestion || Object.keys(suggestion).some(field => !['image', 'reason', 'caption'].includes(field))
      || !image || typeof image.id !== 'string' || !uuid.test(image.id) || seen.has(image.id.toLowerCase())
      || image.bucket !== 'caption-images' || typeof image.name !== 'string' || !image.name || image.name.length > 2000
      || typeof image.mime !== 'string' || !['image/png', 'image/jpeg', 'image/webp'].includes(image.mime)
      || !Number.isSafeInteger(image.size) || image.size <= 0 || image.size > 3 * 1024 * 1024 || typeof image.owned !== 'boolean'
      || typeof image.updatedAt !== 'string' || !Number.isFinite(Date.parse(image.updatedAt))
      || typeof image.previewUrl !== 'string' || !image.previewUrl.startsWith('/') || image.previewUrl.startsWith('//')
      || typeof suggestion.reason !== 'string' || !suggestion.reason.trim() || Array.from(suggestion.reason.trim()).length > 400
      || typeof suggestion.caption !== 'string' || !suggestion.caption.trim() || Array.from(suggestion.caption.trim()).length > 280) throw invalid();
    let preview: URL;
    try { preview = new URL(image.previewUrl, 'https://admin.invalid'); } catch { throw invalid(); }
    if (preview.origin !== 'https://admin.invalid'
      || ![`/api/saved-images/${image.id}/file`, `/api/images/${image.id}/file`].includes(preview.pathname)) throw invalid();
    seen.add(image.id.toLowerCase());
  }
  if (!seen.has(data.recommended_image_id.toLowerCase())) throw invalid();
  return data;
}

export function SourceSuggestions({ result, selectedId, disabled, onSelect }: {
  result: SourceSuggestionsResponse; selectedId: string; disabled: boolean; onSelect: (image: SavedImage) => void;
}) {
  return <section className="source-suggestions" aria-label="Suggested images and caption ideas">
    <div className="source-suggestions-heading"><h4>Image &amp; caption concepts</h4><p>{result.candidate_count} saved image descriptions considered.</p></div>
    <p className="source-help">These are preview concepts. Choose an image, then use the caption draft chain to create nine new caption options to review.</p>
    {result.partial_catalog && <p className="source-help">Based on the first described images in the library.</p>}
    {result.missing_description_count > 0 && <p className="source-help">{result.missing_description_count} {result.missing_description_count === 1 ? 'image needs a description' : 'images need descriptions'} before they can be suggested. Fill missing descriptions in <a className="text-link" href="/admin/images">Images</a> to include them.</p>}
    {!result.suggestions.length && <p className="source-notice">No image suggestions are available for this source yet.</p>}
    <div className="source-suggestion-list">{result.suggestions.map(suggestion => <article className={`source-suggestion${selectedId === suggestion.image.id ? ' selected' : ''}`} key={suggestion.image.id}>
      <div className="source-suggestion-image"><img src={suggestion.image.previewUrl} alt={`Suggested meme template ${suggestion.image.id}`} loading="lazy" /></div>
      <div className="source-suggestion-content">{suggestion.image.id.toLowerCase() === result.recommended_image_id.toLowerCase() && <span className="source-suggestion-recommended">Recommended</span>}<div className="source-suggestion-identity"><span>Image ID</span><code>{suggestion.image.id}</code></div>
        <p className="source-suggestion-reason">{suggestion.reason}</p>
        <div className="source-suggestion-caption"><span>Caption concept</span><p>{suggestion.caption}</p></div>
        <button type="button" className="button button-quiet" disabled={disabled} aria-pressed={selectedId === suggestion.image.id} onClick={() => onSelect(suggestion.image)}>{selectedId === suggestion.image.id ? 'Selected image' : 'Use this image'}</button>
      </div>
    </article>)}</div>
  </section>;
}
