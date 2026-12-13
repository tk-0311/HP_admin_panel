export const failurePhaseLabels: Record<string, string> = {
  input_validation: 'Input validation', chain_configuration: 'Chain configuration', credentials: 'API key setup',
  provider_request: 'Provider connection', provider_response: 'Provider rejected request',
  output_validation: 'Output validation', image_upload: 'Save photo', draft_save: 'Save caption options',
  source_context: 'Load source context', image_catalog: 'Load image catalog', source_revision: 'Verify source revision',
  caption_metadata: 'Classify caption style and keywords', keyword_classification: 'Assign keywords',
  image_description: 'Describe image', publication: 'Publish meme',
};
export type RecordedChainContext = { surface?: string; phase?: string; stepIndex?: number; stepCount?: number; stepTitle?: string; stepDurationMs?: number; provider?: string; includeImage?: boolean };
export function failureLocation(context?: RecordedChainContext | null): string {
  if (!context) return 'Not recorded (historical)';
  if (context.stepIndex) return `Link ${context.stepIndex}${context.stepCount ? ` of ${context.stepCount}` : ''} · ${context.stepTitle || 'Untitled link'}`;
  if (['image_upload', 'draft_save', 'publication'].includes(context.phase || '')) return 'After prompt chain';
  return context.phase ? failurePhaseLabels[context.phase] || context.phase.replaceAll('_', ' ') : 'Location not recorded';
}

export function operationSurfaceLabel(surface?: string): string {
  if (surface === 'admin_panel') return 'Admin Panel';
  if (surface === 'humor_project') return 'Humor Project';
  if (surface === 'prompt_studio' || surface === 'prompt_chain') return 'Prompt Studio';
  return surface ? surface.replaceAll('_', ' ') : 'App not recorded';
}

export function operationActivityLabel(activity?: string): string {
  if (activity === 'request') return 'Request';
  if (activity === 'job') return 'Background job';
  if (activity === 'ai') return 'AI operation';
  return activity ? activity.replaceAll('_', ' ') : 'Activity not recorded';
}

function recordedNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const number = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(number) && number >= 0 ? number : null;
}

export function operationCount(value: unknown): string {
  const number = recordedNumber(value);
  return number !== null && Number.isSafeInteger(number) ? number.toLocaleString('en-US') : '—';
}

export function operationLatency(value: unknown, sampleCount?: unknown): string {
  const number = recordedNumber(value);
  if (number === null || (sampleCount !== undefined && !(Number(sampleCount) > 0))) return '—';
  return `${Math.round(number).toLocaleString('en-US')} ms`;
}

export function operationPercent(value: unknown, sampleCount?: unknown): string {
  const number = recordedNumber(value);
  return number === null || number > 100 || (sampleCount !== undefined && !(Number(sampleCount) > 0)) ? '—' : `${number}%`;
}

export function recordedOperationNames(routes: unknown, requests: unknown, current = 'all'): string[] {
  const names = new Set<string>();
  for (const rows of [routes, requests]) if (Array.isArray(rows)) {
    for (const row of rows) if (typeof row?.route === 'string' && row.route.length > 0 && row.route.length <= 100) names.add(row.route);
  }
  if (current !== 'all' && current.length > 0 && current.length <= 100) names.add(current);
  return [...names].sort((left, right) => left.localeCompare(right));
}
