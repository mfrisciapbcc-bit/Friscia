import { DEFAULT_AI_SETTINGS, assistantEndpoint, getAiSettings, type AiSettings } from '../lib/backend';

/**
 * Which model the team's admin picked, read fresh at the start of every run so a change on the
 * Team page takes effect on the next question.
 *
 * The automated tests need to exercise every model and a server that really streams. Those two
 * switches exist only in the test build: `import.meta.env.MODE` is a build-time constant, so the
 * branches below are removed from the app people use.
 */
export async function loadAiSettings(): Promise<AiSettings> {
  if (import.meta.env.MODE === 'teamtest') {
    try {
      const raw = localStorage.getItem('groundwork:test:ai-settings');
      if (raw) return { ...DEFAULT_AI_SETTINGS, ...(JSON.parse(raw) as Partial<AiSettings>) };
    } catch {
      /* fall through to the real setting */
    }
  }
  try {
    return await getAiSettings();
  } catch {
    return DEFAULT_AI_SETTINGS;
  }
}

/** Where assistant requests go: always the team's relay. */
export function relayUrl(): string {
  if (import.meta.env.MODE === 'teamtest') {
    try {
      const override = localStorage.getItem('groundwork:test:assistant-endpoint');
      if (override) return override;
    } catch {
      /* fall through to the relay */
    }
  }
  return assistantEndpoint();
}
