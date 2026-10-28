export const failurePhaseLabels: Record<string, string> = {
  input_validation: 'Input validation', chain_configuration: 'Chain configuration', credentials: 'API key setup',
  provider_request: 'Provider connection', provider_response: 'Provider rejected request',
  output_validation: 'Output validation', image_upload: 'Save photo', draft_save: 'Save caption options',
};
export type RecordedChainContext = { surface?: string; phase?: string; stepIndex?: number; stepCount?: number; stepTitle?: string; stepDurationMs?: number; provider?: string; includeImage?: boolean };
export function failureLocation(context?: RecordedChainContext | null): string {
  if (!context) return 'Not recorded (historical)';
  if (context.stepIndex) return `Link ${context.stepIndex}${context.stepCount ? ` of ${context.stepCount}` : ''} · ${context.stepTitle || 'Untitled link'}`;
  return ['image_upload', 'draft_save'].includes(context.phase || '') ? 'After prompt chain' : 'Before prompt chain';
}
