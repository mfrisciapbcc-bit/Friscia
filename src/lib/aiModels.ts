/**
 * The AI models the assistant can run on. An admin picks one on the Team page.
 * Prices are US dollars per million tokens and are only used to show a rough
 * cost estimate; the real bill is on the Anthropic console.
 */
export interface AiModel {
  id: string;
  label: string;
  /** One plain sentence for the person choosing. */
  blurb: string;
  inputPerM: number;
  outputPerM: number;
  /** Re-reading the cached part of a conversation is billed at this lower rate. */
  cacheReadPerM: number;
  /** Whether a declined request can be re-run automatically on another model by the API. */
  supportsFallback: boolean;
  effort: 'low' | 'medium' | 'high';
}

export const AI_MODELS: AiModel[] = [
  {
    id: 'claude-opus-5-5',
    label: 'Claude Opus 5.5',
    blurb: 'Most capable. Best for questions that span a whole project and for making changes.',
    inputPerM: 4,
    outputPerM: 20,
    cacheReadPerM: 0.2,
    supportsFallback: true,
    effort: 'medium',
  },
  {
    id: 'claude-sonnet-5-5',
    label: 'Claude Sonnet 5.5',
    blurb: 'Fast and capable, at about half the cost.',
    inputPerM: 2,
    outputPerM: 10,
    cacheReadPerM: 0.1,
    supportsFallback: true,
    effort: 'medium',
  },
  {
    id: 'claude-haiku-5-5',
    label: 'Claude Haiku 5.5',
    blurb: 'Quickest and by far the cheapest. Fine for simple look-ups.',
    inputPerM: 0.1,
    outputPerM: 0.5,
    cacheReadPerM: 0.01,
    supportsFallback: false,
    effort: 'medium',
  },
];

export const DEFAULT_AI_MODEL = 'claude-opus-5-5';

export function aiModel(id: string | undefined): AiModel {
  return AI_MODELS.find((m) => m.id === id) ?? AI_MODELS[0];
}
