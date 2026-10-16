export function mediaPayload(body: Record<string, unknown>, create: boolean) {
  const payload: Record<string, unknown> = {};
  for (const [input, output, max] of [['title','caption',280],['prompt','situation',500],['creatorId','user_id',36]] as const) {
    if (create || body[input] !== undefined) {
      const value = typeof body[input] === 'string' ? body[input].trim().slice(0,max) : '';
      if (!value) throw new Error(`${input} is required.`);
      if (input === 'creatorId' && !/^[a-f0-9-]{36}$/i.test(value)) throw new Error('Invalid creator ID.');
      if (create && input === 'prompt' && value.length < 10) throw new Error('prompt must be at least 10 characters.');
      payload[output] = value;
    }
  }
  if (create || body.type !== undefined) {
    const style = body.type ?? 'dry';
    if (!['dry','absurd','wholesome'].includes(String(style))) throw new Error('Invalid humor style.');
    payload.style = style;
  }
  if (create || body.model !== undefined) {
    const model = typeof body.model === 'string' ? body.model.trim().slice(0,100) : '';
    if (!model) throw new Error('model is required.');
    payload.model = model;
  }
  if (!Object.keys(payload).length) throw new Error('No editable fields were provided.');
  return payload;
}
export function isAdmin(profile: {role?: unknown} | null | undefined) { return profile?.role === 'admin'; }
