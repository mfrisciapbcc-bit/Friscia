/**
 * The AI models the assistant can run on. An admin picks one on the Team page.
 * Prices are US dollars per million tokens and are only used to show a rough
 * cost estimate; the real bill is on the Anthropic console.
 *
 * KEEP IN STEP with ALLOWED_MODELS in supabase/functions/assistant/index.ts:
 * the relay only passes on requests for the ids listed here
 * (tests/relay/relay-test.mjs fails if the two lists differ).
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
  /** Saving part of a conversation to the cache is billed a little above the input rate (1.25 times, for the five-minute cache). */
  cacheWritePerM: number;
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
    cacheWritePerM: 5,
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
    cacheWritePerM: 2.5,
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
    cacheWritePerM: 0.125,
    supportsFallback: false,
    effort: 'medium',
  },
];

export const DEFAULT_AI_MODEL = 'claude-opus-5-5';

export function aiModel(id: string | undefined): AiModel {
  return AI_MODELS.find((m) => m.id === id) ?? AI_MODELS[0];
}

/* ---------- rough costs, for the Team page ---------- */

/** Token counts as the database records them (see ai_usage in supabase/schema.sql). */
export interface AiTokens {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/**
 * What one ordinary question adds up to. The assistant usually goes back and
 * forth with the AI about four times per question (it looks things up before
 * it answers), and most of what it re-sends each time is read from the cache
 * at the cheaper rate. These are round working numbers, not a measurement.
 */
export const TYPICAL_QUESTION: AiTokens & { requests: number } = {
  requests: 4,
  inputTokens: 3_000,
  cacheWriteTokens: 5_000,
  cacheReadTokens: 24_000,
  outputTokens: 1_200,
};

/** Estimated cost in US dollars at list prices. An unknown model is priced as the dearest one, so the estimate errs high. */
export function estimateCost(modelId: string | undefined, t: AiTokens): number {
  const m = aiModel(modelId);
  return (t.inputTokens * m.inputPerM + t.outputTokens * m.outputPerM + t.cacheReadTokens * m.cacheReadPerM + t.cacheWriteTokens * m.cacheWritePerM) / 1_000_000;
}

/** "About 7¢ a question", in words an owner can weigh up. */
export function costPerQuestion(modelId: string): string {
  const cents = estimateCost(modelId, TYPICAL_QUESTION) * 100;
  if (cents < 1) return 'Less than 1¢ a question';
  return `About ${Math.round(cents)}¢ a question`;
}

/** A dollar amount for the usage table: "$0.00", "under $0.01", "$4.20", "$1,240". */
export function formatCost(dollars: number): string {
  if (!(dollars > 0)) return '$0.00';
  if (dollars < 0.01) return 'under $0.01';
  if (dollars >= 1000) return `$${Math.round(dollars).toLocaleString('en-US')}`;
  return `$${dollars.toFixed(2)}`;
}
