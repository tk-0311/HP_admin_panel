import type { SupabaseClient } from '@supabase/supabase-js';
import { noteAdminTelemetryError } from './admin-telemetry';
import { HttpError } from './server';
import { ProviderError } from './ai-provider';
import { ChainFailure } from './chain-diagnostics';
import { callPromptChain } from './prompt-chain-client';
import { readSourceJson } from './source-ingest-server';
import { sourceContext, sourceObject } from './source-items';
import { loadSourceSuggestionCatalog, revalidateSourceSuggestionImages } from './source-suggestion-catalog';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' } });
type Suggestion = { image_id: string; reason: string; caption: string };
export type SourceSuggestionDependencies = {
  call: typeof callPromptChain;
  loadCatalog: typeof loadSourceSuggestionCatalog;
  revalidateImages: typeof revalidateSourceSuggestionImages;
};
const defaults: SourceSuggestionDependencies = { call: callPromptChain, loadCatalog: loadSourceSuggestionCatalog, revalidateImages: revalidateSourceSuggestionImages };

async function currentSource(client: SupabaseClient, id: string, revision: number): Promise<Record<string, any>> {
  const { data, error } = await client.rpc('admin_list_source_memes', { p_view: 'sources', p_kind: 'all', p_offset: 0, p_source_id: id });
  if (error) throw new HttpError(error.code === '42501' ? 403 : 503, 'This source could not be loaded. Refresh News & Events and try again.');
  if (!data || !Array.isArray(data.items) || data.items.length > 1) throw new HttpError(502, 'The source returned invalid data.');
  const source = data.items[0];
  if (!source || source.id !== id) throw new HttpError(404, 'This source is no longer available.');
  if (source.revision !== revision) throw new HttpError(409, 'This source changed. Refresh before requesting suggestions.');
  if (source.eligible !== true) throw new HttpError(409, 'This source is outside the current generation window or unavailable.');
  const job = source.latest_job;
  if (job?.can_manage === false) throw new HttpError(403, 'Only the generating admin can request new ideas for this source.');
  if (job && ['processing', 'queued', 'generating'].includes(job.status) && job.lease_active !== false) {
    throw new HttpError(409, 'A draft is already being generated for this source. Refresh when it finishes.');
  }
  return source;
}

export function parseSourceConceptOptions(value: unknown, allowed: Set<string>): Suggestion[] {
  if (!Array.isArray(value) || !value.length || value.length > Math.min(3, allowed.size)) throw new HttpError(502, 'The AI returned invalid image suggestions. Please try again.');
  const ids = new Set<string>();
  const seen = new Set<string>();
  return value.flatMap(item => {
    const variants = item && typeof item === 'object' && Object.hasOwn(item, 'caption_options');
    const fields = variants ? ['template_id', 'reasoning', 'caption_options'] : ['template_id', 'reasoning', 'lines'];
    const captions = variants ? item.caption_options : item?.lines;
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).some(key => !fields.includes(key))
      || typeof item.template_id !== 'string' || !allowed.has(item.template_id) || ids.has(item.template_id)
      || typeof item.reasoning !== 'string' || !item.reasoning.trim() || Array.from(item.reasoning.trim()).length > 400
      || !Array.isArray(captions) || captions.length < 1 || captions.length > (variants ? 3 : 1)) throw new HttpError(502, 'The AI returned invalid image suggestions. Please try again.');
    ids.add(item.template_id);
    return captions.map((caption: unknown) => {
      if (typeof caption !== 'string' || !caption.trim() || !caption.isWellFormed() || /[\r\n\u2028\u2029\u0000]/.test(caption) || Array.from(caption.trim()).length > 280
        || caption.trim().split(/\s+/u).length > 7 || seen.has(caption.trim().normalize('NFKC').toLowerCase().replace(/\s+/gu, ' '))) {
        throw new HttpError(502, 'The AI returned invalid caption ideas. Please try again.');
      }
      seen.add(caption.trim().normalize('NFKC').toLowerCase().replace(/\s+/gu, ' '));
      return { image_id: item.template_id, reason: item.reasoning.trim(), caption: caption.trim() };
    });
  });
}

// The parent route verifies Admin identity and CSRF. Suggestions only read
// source/catalog data; Studio owns paid execution and its attempt allowance.
export async function sourceSuggestionsResponse(request: Request, client: SupabaseClient, userId: string, dependencies: Partial<SourceSuggestionDependencies> = {}): Promise<Response> {
  const deps = { ...defaults, ...dependencies };
  try {
    const match = new URL(request.url).pathname.match(/^\/api\/source-memes\/([0-9a-f-]{36})\/suggestions$/i);
    if (request.method !== 'POST' || !match) throw new HttpError(405, 'This suggestion action is not supported.');
    if (!uuid.test(match[1])) throw new HttpError(400, 'Choose a valid source.');
    const id = match[1].toLowerCase();
    let input;
    try { input = sourceObject(await readSourceJson(request, 1024), ['expected_revision', 'chain_id', 'chain_revision']); }
    catch { throw new HttpError(400, 'Send the current source and selected concept chain revisions.'); }
    const revision = input.expected_revision;
    if (!Number.isInteger(revision) || (revision as number) < 1 || (revision as number) > 2147483647) throw new HttpError(400, 'Refresh this source before requesting suggestions.');
    if (typeof input.chain_id !== 'string' || !uuid.test(input.chain_id) || !Number.isInteger(input.chain_revision)
      || (input.chain_revision as number) < 1 || (input.chain_revision as number) > 2147483647) throw new HttpError(400, 'Choose a current concept prompt chain before requesting suggestions.');
    const chainId = input.chain_id.toLowerCase(), chainRevision = input.chain_revision;
    const source = await currentSource(client, id, revision as number);
    const catalog = await deps.loadCatalog(client, userId);
    if (!catalog.candidates.length) throw new HttpError(409, 'No described meme images are available. Add images and fill their descriptions in the Images library first.');
    const context = sourceContext(source);
    const templates = catalog.candidates.map(candidate => ({ id: candidate.image.id, name: `Meme image ${candidate.image.id}`,
      description: candidate.description.slice(0, 800).replace(/[\uD800-\uDBFF]$/, ''), required_lines: 1 }));
    // Bound the escaped request too, so heavily quoted descriptions remain safe
    // even when the library is much larger than the current set of templates.
    while (JSON.stringify({ source_context: context, templates }).length > 30000 && templates.length > 1) templates.pop();
    const candidates = new Map(catalog.candidates.filter(candidate => templates.some(template => template.id === candidate.image.id)).map(candidate => [candidate.image.id, candidate]));
    const result = await deps.call(client, '/api/v1/source-concepts', { chain_id: chainId, revision: chainRevision, source_context: context, templates });
    if (result.version !== 1 || result.chain_id !== chainId || result.chain_revision !== chainRevision
      || typeof result.model !== 'string' || !result.model.trim() || result.model.length > 100) throw new HttpError(502, 'Prompt Studio returned an invalid concept chain result.');
    const imageIds = new Set<string>();
    const suggestions = parseSourceConceptOptions(result.options, new Set(candidates.keys())).filter(suggestion => {
      if (imageIds.has(suggestion.image_id)) return false;
      imageIds.add(suggestion.image_id); return true;
    });
    if (result.recommended_template_id !== suggestions[0].image_id) throw new HttpError(502, 'Prompt Studio returned an invalid recommended image.');
    // Do not return recommendations based on a superseded story or a replaced
    // template after a slow model call. This check performs no generation.
    await currentSource(client, id, revision as number);
    await deps.revalidateImages(client, suggestions.map(suggestion => candidates.get(suggestion.image_id)!));
    return json({ version: 1, source_revision: revision, candidate_count: templates.length,
      missing_description_count: catalog.missingDescriptionCount,
      partial_catalog: catalog.partialCatalog || templates.length < catalog.candidates.length,
      chain_id: chainId, chain_revision: chainRevision, recommended_image_id: result.recommended_template_id,
      suggestions: suggestions.map(suggestion => ({ image: candidates.get(suggestion.image_id)!.image, reason: suggestion.reason, caption: suggestion.caption })) });
  } catch (error) {
    noteAdminTelemetryError(error);
    const status = error instanceof ChainFailure ? error.httpStatus : error instanceof HttpError ? error.status : error instanceof ProviderError ? error.status ?? 503 : 500;
    return json({ error: status === 500 ? 'Could not suggest images and captions. Please try again.' : (error as Error).message }, status);
  }
}
