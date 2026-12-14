import type { SupabaseClient } from '@supabase/supabase-js';
import { noteAdminTelemetryError } from './admin-telemetry';
import { HttpError } from './server';
import { assertImageInputUnchanged, ImageSelectionError, resolveImageInput, savedImagePreview } from './saved-images';
import { ProviderError } from './ai-provider';
import { ChainFailure } from './chain-diagnostics';
import { callPromptChain } from './prompt-chain-client';
import { validateAllCaptionOptions } from './caption-choices';
import { readSourceJson } from './source-ingest-server';
import { sourceContext, sourceObject } from './source-items';
import { getCaptionImageDescription, saveCaptionImageDescription } from './caption-image-descriptions';
import { imageFingerprint } from './image-deduplication';
import { ensureImageDescriptionCache } from './image-description-cache-setup';
import { runSourceDraftJob } from './source-draft-worker';
import { sourceDraftCapabilities } from './source-draft-generation';
import { classifySourceDraftCaptions, loadSourceCaptionKeywords, sourceCaptionMetadataContext, sourceCaptionTexts } from './source-caption-metadata';
import { runSourceCaptionChoiceUpgrade } from './source-caption-choices';
import { sourceQueueCapabilities } from './source-queue-capabilities';
import { loadSourceChainDetail } from './source-chain-detail';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers });
export function sourceId(value: unknown): string {
  if (typeof value !== 'string' || !uuid.test(value)) throw new HttpError(400, 'Choose a valid source, image, or chain.');
  return value.toLowerCase();
}
function revision(value: unknown): number {
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 2147483647) throw new HttpError(400, 'Refresh this item before continuing.');
  return value as number;
}
function databaseError(error: { code?: string } | null): never {
  if (['PGRST202','42883','42P01'].includes(error?.code ?? '')) throw new HttpError(503, 'News & Events is not set up yet. Apply migration 20261211160000_source_meme_queue before enabling this page.');
  if (error?.code === '42501') throw new HttpError(403, 'Admin access is required to manage this source draft.');
  if (['40001','55P03'].includes(error?.code ?? '')) throw new HttpError(409, 'This item changed or is already processing. Refresh before trying again.');
  if (error?.code === 'P0002') throw new HttpError(404, 'This source or draft is no longer available.');
  if (error?.code === 'P0001') throw new HttpError(429, 'The daily generation limit has been reached. Try again tomorrow.');
  if (['22023','23514','23505'].includes(error?.code ?? '')) throw new HttpError(409, 'This item is no longer eligible or its options changed. Refresh before trying again.');
  throw new HttpError(502, 'The source queue could not complete this action. Please retry.');
}
async function rpc(client: SupabaseClient, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const { data, error } = await client.rpc(name, args);
  if (error && ['PGRST202', '42883', '42P01'].includes(error.code)
    && (name.includes('source_concept_draft') || name.includes('source_draft_settings'))) {
    throw new HttpError(503, 'Automatic source drafts are not enabled for this Admin panel yet.');
  }
  if (error) databaseError(error); return data;
}
async function conceptCatalog(client: SupabaseClient) {
  const { data, error } = await client.rpc('admin_list_source_concept_chains');
  if (error && ['PGRST202', '42883'].includes(error.code)) return { chains: [], setupRequired: true };
  if (error) throw new HttpError(error.code === '42501' ? 403 : 503, 'Concept prompt chains could not be loaded. Please refresh and try again.');
  if (!data || !Array.isArray(data.chains)) throw new HttpError(502, 'The concept prompt chain catalog returned invalid data.');
  return { chains: data.chains, setupRequired: false };
}
const missingRpc = (error: { code?: string } | null) => !!error && ['PGRST202', '42883'].includes(error.code ?? '');
async function draftPage(client: SupabaseClient, query: ReturnType<typeof sourceMemeQuery>, requireQueueWorkflow = false) {
  const [page, settings] = await Promise.all([
    client.rpc('admin_list_source_concept_drafts', query), client.rpc('admin_get_source_draft_settings'),
  ]);
  if (missingRpc(page.error) || missingRpc(settings.error)) {
    if (requireQueueWorkflow) throw new HttpError(503, 'The updated source queue is temporarily unavailable. Please refresh and retry.');
    return { list: await rpc(client, 'admin_list_source_memes', query), settings: null, setupRequired: true };
  }
  if (page.error) databaseError(page.error);
  if (settings.error) databaseError(settings.error);
  const config = settings.data;
  if (!config || !Number.isInteger(config.revision) || config.revision < 1 || typeof config.auto_enabled !== 'boolean'
    || !['article_chain_id', 'event_chain_id'].every(key => config[key] === null || (typeof config[key] === 'string' && uuid.test(config[key])))) {
    throw new HttpError(502, 'The draft generation settings returned invalid data.');
  }
  return { list: page.data, settings: config, setupRequired: false };
}
type SourcePublication = { draft_id: string; choice_index: number; generation_id: string | null; published_style: string };
async function sourcePublications(client: SupabaseClient, items: any[]) {
  const ids = [...new Set<string>(items.filter(item => item.latest_job?.generation_mode === 'concept').map(item => sourceId(item.latest_job.id)))];
  const { data, error } = await client.rpc('admin_get_source_concept_publications', { p_job_ids: ids });
  if (missingRpc(error)) return { publications: [] as SourcePublication[], setupRequired: true };
  if (error) throw new HttpError(error.code === '42501' ? 403 : 503, 'Published draft choices could not be loaded. Please refresh and try again.');
  if (!data || !Array.isArray(data.publications) || data.publications.length > ids.length * 9) throw new HttpError(502, 'Published draft choices returned invalid data.');
  const seen = new Set<string>();
  for (const entry of data.publications) {
    if (!entry || typeof entry !== 'object' || !ids.includes(entry.draft_id)
      || !Number.isInteger(entry.choice_index) || entry.choice_index < 0 || entry.choice_index > 8
      || !(entry.generation_id === null || (typeof entry.generation_id === 'string' && uuid.test(entry.generation_id)))
      || !['dry', 'wholesome', 'absurd'].includes(entry.published_style) || seen.has(`${entry.draft_id}:${entry.choice_index}`)) {
      throw new HttpError(502, 'Published draft choices returned invalid data.');
    }
    seen.add(`${entry.draft_id}:${entry.choice_index}`);
  }
  return { publications: data.publications as SourcePublication[], setupRequired: false };
}
type SourceCaptionChoiceUpgrade = { draft_id: string; status: null | 'processing' | 'completed' | 'failed';
  attempt_count: number; lease_active: boolean; can_upgrade: boolean };
async function sourceCaptionChoiceUpgrades(client: SupabaseClient, items: any[]) {
  const ids = [...new Set<string>(items.filter(item => item.latest_job?.generation_mode === 'concept').map(item => sourceId(item.latest_job.id)))];
  if (!ids.length) return [] as SourceCaptionChoiceUpgrade[];
  const { data, error } = await client.rpc('admin_get_source_caption_choice_upgrades', { p_job_ids: ids });
  if (error) throw new HttpError(error.code === '42501' ? 403 : 503, 'Caption upgrade status could not be loaded. Please refresh and try again.');
  if (!data || !Array.isArray(data.upgrades) || data.upgrades.length !== ids.length) throw new HttpError(502, 'Caption upgrade status returned invalid data.');
  const seen = new Set<string>();
  for (const state of data.upgrades) {
    if (!state || typeof state !== 'object' || !ids.includes(state.draft_id) || seen.has(state.draft_id)
      || ![null, 'processing', 'completed', 'failed'].includes(state.status)
      || !Number.isInteger(state.attempt_count) || state.attempt_count < 0 || state.attempt_count > 3
      || typeof state.lease_active !== 'boolean' || typeof state.can_upgrade !== 'boolean') {
      throw new HttpError(502, 'Caption upgrade status returned invalid data.');
    }
    seen.add(state.draft_id);
  }
  return data.upgrades as SourceCaptionChoiceUpgrade[];
}
export function sourceMemeQuery(params: URLSearchParams) {
  const allowed = ['view','kind','offset','source_id'];
  if ([...params.keys()].some(key => !allowed.includes(key) || params.getAll(key).length !== 1)) throw new HttpError(400, 'Invalid source filters.');
  const view = params.get('view') ?? 'sources', kind = params.get('kind') ?? 'all', offsetText = params.get('offset') ?? '0';
  const offset = Number(offsetText);
  if (!['sources','queue','drafts','history','deleted'].includes(view) || !['all','article','event'].includes(kind) || !/^(0|[1-9][0-9]*)$/.test(offsetText) || !Number.isSafeInteger(offset) || offset > 1000000) throw new HttpError(400, 'Invalid source filters.');
  return { p_view: view, p_kind: kind, p_offset: offset, p_source_id: params.has('source_id') ? sourceId(params.get('source_id')) : null };
}
async function body(request: Request, fields: string[]) {
  try { return sourceObject(await readSourceJson(request, 16384), fields); }
  catch (error) { throw new HttpError(400, (error as Error).message); }
}
function enrich(items: any[]): any[] {
  return items.map(item => ({ ...item, latest_job: item.latest_job ? { ...item.latest_job,
    draft: item.latest_job.draft ? item.latest_job.generation_mode === 'concept'
      ? { ...item.latest_job.draft, options: item.latest_job.draft.options.map((option: any) => ({ ...option,
        image_url: savedImagePreview({ id: sourceId(option.image_id), updatedAt: option.image_updated_at }) })) }
      : { ...item.latest_job.draft, image_url: `/api/saved-images/${sourceId(item.latest_job.image_id)}/file` }
      : null } : null }));
}
export type SourceGenerationDependencies = {
  resolveImage: typeof resolveImageInput; call: typeof callPromptChain;
  getDescription: typeof getCaptionImageDescription; saveDescription: typeof saveCaptionImageDescription;
  assertImageUnchanged: typeof assertImageInputUnchanged;
  ensureCache: typeof ensureImageDescriptionCache;
  runDraftJob?: typeof runSourceDraftJob;
  classifySourceCaptions?: typeof classifySourceDraftCaptions;
  runCaptionChoiceUpgrade?: typeof runSourceCaptionChoiceUpgrade;
};
const defaults: SourceGenerationDependencies = { resolveImage: resolveImageInput, call: callPromptChain,
  getDescription: getCaptionImageDescription, saveDescription: saveCaptionImageDescription, assertImageUnchanged: assertImageInputUnchanged, ensureCache: ensureImageDescriptionCache };

// Parent route verifies Admin identity and CSRF for every mutation.
export async function sourceMemesResponse(request: Request, client: SupabaseClient, dependencies: Partial<SourceGenerationDependencies> = defaults, userId?: string): Promise<Response> {
  const deps = { ...defaults, ...dependencies };
  try {
    const url = new URL(request.url), path = url.pathname, method = request.method;
    const chain = path.match(/^\/api\/source-memes\/chains\/([^/]+)$/);
    if (chain && method === 'GET') return json(await loadSourceChainDetail(client, sourceId(chain[1])));
    if (path === '/api/source-memes' && method === 'GET') {
      const query = sourceMemeQuery(url.searchParams);
      const queueCapabilities = await sourceQueueCapabilities(client);
      if (query.p_view === 'deleted' && !queueCapabilities) throw new HttpError(503, 'Source deletion and restoration are not enabled yet.');
      const supportedQuery = query.p_view === 'queue' && !queueCapabilities ? { ...query, p_view: 'sources' } : query;
      const [drafts, catalog, concepts] = await Promise.all([draftPage(client, supportedQuery, queueCapabilities !== null), rpc(client, 'admin_list_source_chains'), conceptCatalog(client)]);
      const { list } = drafts;
      if (!list || !Array.isArray(list.items) || !Number.isInteger(list.total) || !Array.isArray(catalog?.chains)) throw new HttpError(502, 'The source queue returned invalid data.');
      const [published, capabilities] = drafts.setupRequired
        ? [{ publications: [] as SourcePublication[], setupRequired: true }, { captionOptionsPerImage: 1, captionMetadata: false, captionChoiceUpgrades: false }] as const
        : await Promise.all([sourcePublications(client, list.items), sourceDraftCapabilities(client)]);
      const hasKeywords = list.items.some((item: any) => item.latest_job?.generation_mode === 'concept'
        && item.latest_job.draft?.options?.some((option: any) => Array.isArray(option.keyword_ids) && option.keyword_ids.length));
      const keywords = hasKeywords ? await loadSourceCaptionKeywords(client) : [];
      const upgrades = capabilities.captionChoiceUpgrades ? await sourceCaptionChoiceUpgrades(client, list.items) : [];
      const items = enrich(list.items).map(item => ({ ...item, latest_job: item.latest_job?.generation_mode === 'concept'
        ? { ...item.latest_job, ...(capabilities.captionChoiceUpgrades ? { caption_choice_upgrade: upgrades.find(state => state.draft_id === item.latest_job.id) } : {}),
          draft: item.latest_job.draft ? { ...item.latest_job.draft,
          options: item.latest_job.draft.options.map((option: any) => ({ ...option,
            keywords: keywords.filter(keyword => option.keyword_ids?.includes(keyword.id)).map(({ id, name }) => ({ id, name })) })) } : null,
          publications: published.publications.filter(entry => entry.draft_id === item.latest_job.id).sort((a, b) => a.choice_index - b.choice_index) }
        : item.latest_job }));
      return json({ ...list, items, chains: catalog.chains,
        concept_chains: concepts.chains, concept_setup_required: concepts.setupRequired,
        settings: drafts.settings, automation_setup_required: drafts.setupRequired || concepts.setupRequired,
        multi_publish_setup_required: published.setupRequired, caption_options_per_image: capabilities.captionOptionsPerImage,
        caption_metadata: capabilities.captionMetadata, caption_choice_upgrades: capabilities.captionChoiceUpgrades === true,
        queue_capabilities: queueCapabilities, queue_setup_required: queueCapabilities === null });
    }
    if (path === '/api/source-memes/settings' && method === 'PUT') {
      const input = await body(request, ['expected_revision', 'article_chain_id', 'event_chain_id', 'auto_enabled']);
      if (typeof input.auto_enabled !== 'boolean') throw new HttpError(400, 'Choose whether automatic drafts are enabled.');
      const articleChain = input.article_chain_id === null ? null : sourceId(input.article_chain_id);
      const eventChain = input.event_chain_id === null ? null : sourceId(input.event_chain_id);
      if (input.auto_enabled && (!articleChain || !eventChain)) throw new HttpError(400, 'Choose an Articles chain and an Events chain before enabling automatic drafts.');
      const settings = await rpc(client, 'admin_save_source_draft_settings', {
        p_expected_revision: revision(input.expected_revision), p_article_chain_id: articleChain,
        p_event_chain_id: eventChain, p_auto_enabled: input.auto_enabled,
      });
      return json(settings);
    }
    const lifecycle = path.match(/^\/api\/source-memes\/([a-f0-9-]{36})(\/restore)?$/i);
    if (lifecycle && ((!lifecycle[2] && method === 'DELETE') || (lifecycle[2] && method === 'POST'))) {
      const sourceIdValue = sourceId(lifecycle[1]);
      const input = await body(request, ['expected_revision']);
      const expectedRevision = revision(input.expected_revision);
      if (!await sourceQueueCapabilities(client)) throw new HttpError(503, 'Source deletion and restoration are not enabled yet.');
      const name = lifecycle[2] ? 'admin_restore_source_item' : 'admin_delete_source_item';
      const result = await client.rpc(name, { p_source_id: sourceIdValue, p_expected_revision: expectedRevision });
      if (missingRpc(result.error)) throw new HttpError(503, 'Source deletion and restoration are not enabled yet.');
      if (result.error) databaseError(result.error);
      if (typeof result.data !== 'string' || result.data !== sourceIdValue) throw new HttpError(502, 'The source change could not be verified. Refresh before retrying.');
      return json({ source_id: result.data });
    }
    const source = path.match(/^\/api\/source-memes\/([a-f0-9-]{36})\/(generate|skip)$/i);
    if (source && method === 'POST') {
      const sourceIdValue = sourceId(source[1]);
      if (source[2] === 'skip') {
        const input = await body(request, ['expected_revision']);
        const result = await client.rpc('admin_skip_source_concept_draft', { p_source_id: sourceIdValue, p_expected_revision: revision(input.expected_revision) });
        if (missingRpc(result.error)) throw new HttpError(503, 'Automatic source drafts are not enabled for this Admin panel yet.');
        if (result.error) databaseError(result.error);
        return json({ ok: true });
      }
      const input = await body(request, ['chain_id','image_id','expected_revision','regenerate']);
      if (input.chain_id === undefined && input.image_id === undefined) {
        if (!userId) throw new HttpError(401, 'Sign in again before generating a draft.');
        if (input.regenerate !== undefined && typeof input.regenerate !== 'boolean') throw new HttpError(400, 'Invalid generation action.');
        const result = await (deps.runDraftJob ?? runSourceDraftJob)(client, userId, {
          p_source_id: sourceIdValue, p_expected_revision: revision(input.expected_revision), p_regenerate: input.regenerate === true,
        });
        if (result.status === 'idle') throw new HttpError(409, 'This source is already drafted or is not ready. Refresh the list.');
        return json(result);
      }
      const chainId = sourceId(input.chain_id), imageId = sourceId(input.image_id), expectedRevision = revision(input.expected_revision);
      if (input.regenerate !== undefined && typeof input.regenerate !== 'boolean') throw new HttpError(400, 'Invalid generation action.');
      const form = new FormData(); form.set('savedImageId', imageId);
      const photo = await deps.resolveImage(client, form);
      await deps.ensureCache(client);
      const job = await rpc(client, 'admin_claim_source_meme', { p_source_id: sourceIdValue, p_chain_id: chainId, p_image_id: imageId, p_expected_revision: expectedRevision, p_regenerate: input.regenerate === true });
      if (!job || !uuid.test(job.id) || !uuid.test(job.token)) throw new HttpError(502, 'The generation job could not be claimed.');
      try {
        if (photo.path !== job.image_path || !photo.updatedAt || photo.updatedAt !== job.image_updated_at) throw new HttpError(409, 'The saved template changed. Refresh and generate a new version.');
        const imageHash = await imageFingerprint(photo.bytes);
        const cachedDescription = await deps.getDescription(client, imageHash);
        const result = await deps.call(client, '/api/v1/source-captions', { chain_id: job.chain_id, revision: job.chain_revision, style: 'all',
          source_context: sourceContext(job.source_snapshot), image_hash: imageHash,
          ...(cachedDescription ? { cached_image_description: cachedDescription } : { image: { mime_type: photo.mime, base64: Buffer.from(photo.bytes).toString('base64') } }) });
        if (result.chain_id !== job.chain_id || result.chain_revision !== job.chain_revision || typeof result.model !== 'string' || !result.model || result.model.length > 100) throw new HttpError(502, 'Prompt Studio returned an invalid chain result.');
        if (typeof result.image_description !== 'string' || !result.image_description.trim() || result.image_description.length > 10000) throw new HttpError(502, 'Prompt Studio returned an invalid image description.');
        let captions; try { captions = validateAllCaptionOptions(result.captions); } catch { throw new HttpError(502, 'Prompt Studio returned invalid caption options.'); }
        await deps.assertImageUnchanged(client, photo);
        let warning = '';
        try {
          if (!await deps.saveDescription(client, imageHash, job.image_path, result.image_description, photo.updatedAt)) warning = 'The photo description could not be saved for reuse.';
        } catch { warning = 'The photo description could not be saved for reuse.'; }
        const draftId = await rpc(client, 'admin_finish_source_meme', { p_job_id: job.id, p_token: job.token, p_captions: captions, p_model: result.model });
        return json({ draft_id: draftId, ...(warning ? { warning } : {}) });
      } catch (error) {
        // A lease token prevents a late failure from overwriting a newer retry or a completed draft.
        try { await client.rpc('admin_fail_source_meme', { p_job_id: job.id, p_token: job.token, p_error: error instanceof Error ? error.message.slice(0, 500) : 'Generation failed.' }); } catch { /* preserve original failure */ }
        throw error;
      }
    }
    const job = path.match(/^\/api\/source-memes\/jobs\/([a-f0-9-]{36})\/(draft|publish|metadata|choices)$/i);
    if (job && ((job[2] === 'draft' && method === 'PUT') || (['publish', 'metadata', 'choices'].includes(job[2]) && method === 'POST'))) {
      const jobId = sourceId(job[1]);
      const input = await body(request, ['metadata', 'choices'].includes(job[2]) ? ['expected_revision'] : job[2] === 'draft' ? ['captions','expected_revision','generation_mode'] : ['choice_index','choice_indices','expected_revision','generation_mode','style']);
      const expectedRevision = revision(input.expected_revision);
      if (job[2] === 'choices') {
        const capabilities = await sourceDraftCapabilities(client);
        if (!capabilities.captionMetadata || !capabilities.captionChoiceUpgrades) throw new HttpError(503, 'Adding caption choices to existing drafts is not enabled yet.');
        return json(await (deps.runCaptionChoiceUpgrade ?? runSourceCaptionChoiceUpgrade)(client, jobId, expectedRevision));
      }
      if (job[2] === 'metadata') {
        const capabilities = await sourceDraftCapabilities(client);
        if (!capabilities.captionMetadata) throw new HttpError(503, 'Automatic caption styles and keywords are not enabled yet.');
        const context = sourceCaptionMetadataContext(await rpc(client, 'admin_get_source_caption_metadata_context', { p_job_id: jobId }), jobId, expectedRevision);
        const captions = sourceCaptionTexts(context.options.map(option => option.caption));
        const metadata = await (deps.classifySourceCaptions ?? classifySourceDraftCaptions)(client, context, captions);
        const draftId = await rpc(client, 'admin_update_source_concept_draft_metadata', {
          p_job_id: jobId, p_expected_revision: expectedRevision, p_captions: captions, p_metadata: metadata,
        });
        return json({ draft_id: draftId });
      }
      if (input.generation_mode !== undefined && !['concept', 'caption'].includes(String(input.generation_mode))) throw new HttpError(400, 'Choose a valid draft.');
      if (input.generation_mode === 'concept') {
        if (job[2] === 'draft') {
          const captions = sourceCaptionTexts(input.captions);
          const capabilities = await sourceDraftCapabilities(client);
          if (capabilities.captionMetadata) {
            const context = sourceCaptionMetadataContext(await rpc(client, 'admin_get_source_caption_metadata_context', { p_job_id: jobId }), jobId, expectedRevision);
            sourceCaptionTexts(captions, context.options.length);
            const metadata = await (deps.classifySourceCaptions ?? classifySourceDraftCaptions)(client, context, captions);
            const draftId = await rpc(client, 'admin_update_source_concept_draft_metadata', {
              p_job_id: jobId, p_expected_revision: expectedRevision, p_captions: captions, p_metadata: metadata,
            });
            return json({ draft_id: draftId });
          }
          const draftId = await rpc(client, 'admin_update_source_concept_draft', { p_job_id: jobId, p_expected_revision: expectedRevision, p_captions: captions });
          return json({ draft_id: draftId });
        }
        if (input.style !== undefined) throw new HttpError(400, 'Caption styles are assigned by the selected prompt chain.');
        const requested = input.choice_indices === undefined ? [input.choice_index] : input.choice_indices;
        if (input.choice_indices !== undefined && input.choice_index !== undefined || !Array.isArray(requested) || requested.length < 1 || requested.length > 9
          || requested.some(value => !Number.isInteger(value) || value < 0 || value > 8)
          || new Set(requested).size !== requested.length) throw new HttpError(400, 'Choose one or more distinct saved meme options.');
        const choices = [...requested].sort((a, b) => a - b);
        const result = await client.rpc('admin_publish_source_concept_choices_auto', { p_job_id: jobId, p_expected_revision: expectedRevision,
          p_choice_indices: choices });
        const generationIds = result.data;
        if (missingRpc(result.error)) throw new HttpError(503, 'Automatic caption styles and keywords are not enabled for publishing yet.');
        if (result.error) databaseError(result.error);
        if (!Array.isArray(generationIds) || generationIds.length !== choices.length
          || generationIds.some(value => typeof value !== 'string' || !uuid.test(value)) || new Set(generationIds).size !== generationIds.length) {
          throw new HttpError(502, 'The selected meme publications could not be verified. Refresh before retrying.');
        }
        return json(input.choice_indices === undefined ? { generation_id: generationIds[0] } : { generation_ids: generationIds });
      }
      if (input.choice_indices !== undefined) throw new HttpError(400, 'This older caption draft accepts one choice.');
      if (job[2] === 'draft') {
        let captions; try { captions = validateAllCaptionOptions(input.captions); } catch { throw new HttpError(400, 'Keep nine distinct captions, with three options per style and at most 280 characters each.'); }
        const draftId = await rpc(client, 'admin_update_source_meme_draft', { p_job_id: jobId, p_expected_revision: expectedRevision, p_captions: captions });
        return json({ draft_id: draftId });
      }
      if (!Number.isInteger(input.choice_index) || (input.choice_index as number) < 0 || (input.choice_index as number) > 8) throw new HttpError(400, 'Choose one of the nine captions.');
      const generationId = await rpc(client, 'admin_publish_source_meme', { p_job_id: jobId, p_expected_revision: expectedRevision, p_choice_index: input.choice_index });
      return json({ generation_id: generationId });
    }
    throw new HttpError(405, 'This source action is not supported.');
  } catch (error) {
    noteAdminTelemetryError(error);
    const status = error instanceof ChainFailure ? error.httpStatus : error instanceof HttpError || error instanceof ImageSelectionError || error instanceof ProviderError ? error.status ?? 502 : 500;
    return json({ error: status === 500 ? 'Could not complete the source action.' : (error as Error).message,
      ...(status === 503 && (error as Error).message.includes('20261211160000_source_meme_queue') ? { setup_required: true } : {}) }, status);
  }
}
