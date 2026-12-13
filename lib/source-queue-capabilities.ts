import type { SupabaseClient } from '@supabase/supabase-js';
import { HttpError } from './server';

export type SourceQueueCapabilities = {
  version: 2; event_window_days: 14; article_expiry_days: null;
  manual_future_events: true; source_deletion: true;
};

export async function sourceQueueCapabilities(client: SupabaseClient): Promise<SourceQueueCapabilities | null> {
  const { data, error } = await client.rpc('admin_get_source_queue_capabilities');
  if (error && ['PGRST202', '42883'].includes(error.code)) return null;
  if (error) throw new HttpError(error.code === '42501' ? 403 : 503, 'Source queue settings could not be loaded. Please retry.');
  if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length !== 5 || data.version !== 2
    || data.event_window_days !== 14 || data.article_expiry_days !== null
    || data.manual_future_events !== true || data.source_deletion !== true) {
    throw new HttpError(502, 'The source queue settings returned invalid data.');
  }
  return data as SourceQueueCapabilities;
}
