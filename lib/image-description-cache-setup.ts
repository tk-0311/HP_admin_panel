import type { SupabaseClient } from '@supabase/supabase-js';
import { deriveCaptionDescriptionSigningKey } from './image-description-signature';

// First Admin use initializes a purpose-specific key derived from the existing
// shared app secret. The database never receives the model encryption key.
export async function ensureImageDescriptionCache(client: SupabaseClient): Promise<void> {
  const key = deriveCaptionDescriptionSigningKey();
  const { data, error } = await client.rpc('configure_image_description_cache', { p_signing_key: key });
  if (error || data !== true) throw new Error('The image-description cache is not configured. Apply its migration and use the same shared application key in all three apps.');
}
