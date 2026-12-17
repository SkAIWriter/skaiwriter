import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROVIDER_IDS } from '@skai/shared';
import { DEFAULT_MODELS, resolveModel } from '../providers/llm/registry';
import { NoModelKeyError } from '../providers/llm/types';
import { requireModelKey } from '../agents/modelKey';

describe('default models', () => {
  it('names a priced model for every provider, so one key of any kind runs the app', () => {
    const prices = JSON.parse(readFileSync(path.resolve(__dirname, '../../../config/prices.json'), 'utf8')) as Record<string, unknown>;
    for (const id of PROVIDER_IDS) {
      expect(DEFAULT_MODELS[id], id).toBeTruthy();
      expect(prices[`${id}/${DEFAULT_MODELS[id]}`], `${id}/${DEFAULT_MODELS[id]} in config/prices.json`).toBeTruthy();
    }
  });

  it('with no key at all, says so with the error the page answers with a key dialog', () => {
    // The test environment blanks every key (vitest.config.ts).
    expect(() => resolveModel('openai', '')).toThrow(NoModelKeyError);
    expect(() => requireModelKey()).toThrow(/any one model provider/);
  });
});
