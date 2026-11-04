import { CAPTION_STYLE_ORDER } from './caption-choices';

export function draftOptions(value: unknown, style: unknown): { captions: string[]; style: string } {
  if (!Array.isArray(value) || ![3,9].includes(value.length)) throw new Error('Use three or nine saved caption options.');
  const captions = value.map(option => {
    if (typeof option !== 'string' || !option.trim() || Array.from(option.trim()).length > 280) throw new Error('Every draft option must contain 1–280 characters.');
    return option.trim();
  });
  if (new Set(captions.map(option => option.toLowerCase())).size !== captions.length) throw new Error('Draft caption options must be distinct.');
  if (typeof style !== 'string' || (captions.length === 9 ? style !== 'mixed' : !CAPTION_STYLE_ORDER.includes(style as typeof CAPTION_STYLE_ORDER[number]))) throw new Error('Use mixed style for nine options, or a single humor style for three options.');
  return { captions, style };
}
