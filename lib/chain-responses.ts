export type ChainResponseStep = {
  index: number; position: number; title: string;
  model: string | null; modelName: string | null; provider: string | null; includeImage: boolean;
  status: 'not_run' | 'completed' | 'failed'; response: string | null; durationMs: number | null;
};
