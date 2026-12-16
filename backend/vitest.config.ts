import os from 'node:os';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

/** Every key the app can read, blanked so neither .env nor the shell can hand tests a real one. */
const NO_KEYS = Object.fromEntries(
  ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'GEMINI_API_KEY', 'GEMINI_DEFAULT_MODEL', 'XAI_API_KEY', 'BRAVE_SEARCH_API_KEY', 'ELEVENLABS_API_KEY', 'GITHUB_TOKEN'].map((k) => [k, '']),
);

export default defineConfig({
  test: {
    env: {
      LOG_LEVEL: 'silent',
      // Tests never read the real .env: a key added there must not change what they do.
      SKAIWRITER_ENV_FILE: path.join(os.tmpdir(), 'skaiwriter-tests-have-no-env-file'),
      ...NO_KEYS,
    },
  },
});
