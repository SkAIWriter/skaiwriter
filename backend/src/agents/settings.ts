import {
  AGENT_SETTING_KEYS,
  EFFORT_LEVELS,
  PROVIDER_IDS,
  type AgentModelSettings,
  type AgentSettingChange,
  type AgentSettingKey,
  type AgentSettingsResult,
  type AgentSummary,
  type Effort,
  type ProviderId,
} from '@skai/shared';
import type { ProjectStore } from '../projects/projectStore';
import { PROVIDER_CAPABILITIES } from '../providers/llm/capabilities';
import { resolveModel } from '../providers/llm/registry';
import { agentPath, loadAgent, readCoaching, renderAgentFile, type AgentConfig, type AgentDefinition } from './definitions';
import { regressionStatus } from './regression';
import { AGENT_TEMPLATES } from './templates';
import { OPTIONAL_ROLES } from './manage';

/** The most output any current provider allows in one call. */
const MAX_TOKENS_CEILING = 128_000;
const MIN_TOKENS = 1000;

export function settingsOf(config: AgentConfig): AgentModelSettings {
  return {
    provider: config.provider,
    model: config.model,
    effort: config.effort ?? null,
    maxTokens: config.maxTokens,
    temperature: config.temperature ?? null,
  };
}

/** SkAIWriter's defaults for a standard agent, from its template. Project files never change them. */
export function defaultSettings(name: string): AgentModelSettings | null {
  const template = AGENT_TEMPLATES.find((t) => t.config.name === name);
  return template ? settingsOf(template.config) : null;
}

function overriddenKeys(settings: AgentModelSettings, defaults: AgentModelSettings | null): AgentSettingKey[] {
  if (!defaults) return [];
  return AGENT_SETTING_KEYS.filter((k) => settings[k] !== defaults[k]);
}

function resolvedFor(def: AgentDefinition): AgentSummary['resolved'] {
  try {
    const r = resolveModel(def.provider, def.model);
    return { provider: r.provider.id, model: r.model, ...(r.substitutedFrom ? { substitutedFrom: r.substitutedFrom } : {}) };
  } catch {
    return null;
  }
}

export async function summarizeAgent(store: ProjectStore, def: AgentDefinition): Promise<AgentSummary> {
  const settings = settingsOf(def);
  const defaults = defaultSettings(def.name);
  const resolved = resolvedFor(def);
  return {
    name: def.name,
    objective: def.objective,
    role: def.role,
    active: def.active,
    onIssue: def.onIssue,
    settings,
    defaults,
    overridden: overriddenKeys(settings, defaults),
    resolved,
    // What the provider actually called does with the settings, after any fallback.
    capabilities: PROVIDER_CAPABILITIES[resolved?.provider ?? def.provider],
    path: def.path,
    importedFrom: def.importedFrom,
    coaching: await readCoaching(store, def.name),
    regression: await regressionStatus(store, def.name),
    canSwitchOff: OPTIONAL_ROLES.includes(def.role),
    canRemove: OPTIONAL_ROLES.includes(def.role) && !AGENT_TEMPLATES.some((t) => t.config.name === def.name),
  };
}

/** One line for briefs and replies, e.g. "audience: gemini/gemini-4-hydrogen, effort medium, 8000 max tokens". */
export function describeSettings(s: AgentModelSettings, resolved: AgentSummary['resolved']): string {
  const model = resolved ? `${resolved.provider}/${resolved.model}` : `${s.provider}/${s.model || 'default model'}`;
  return [model, `effort ${s.effort ?? 'provider default'}`, `${s.maxTokens} max tokens`, `temperature ${s.temperature ?? 'provider default'}`].join(', ');
}

/**
 * Change an agent's model parameters in this project only. The project's agent file is
 * rewritten; the prompt, role and SkAIWriter's defaults are untouched. An empty value
 * resets a setting to the default. Changes apply in order, so a provider change comes
 * before the effort or temperature checked against it.
 */
export async function changeAgentSettings(store: ProjectStore, name: string, changes: AgentSettingChange[]): Promise<AgentSettingsResult> {
  const def = await loadAgent(store, name);
  const defaults = defaultSettings(name);
  const config: AgentConfig = { ...def };
  const applied: string[] = [];
  const rejected: string[] = [];

  for (const { setting, value } of changes) {
    const v = value.trim();
    const error = applyOne(config, setting, v, defaults);
    if (error) rejected.push(`${name} ${setting}: ${error}`);
    else applied.push(`${name} ${setting} → ${v === '' ? `default (${show(config, setting)})` : show(config, setting)}`);
  }

  if (applied.length) {
    const { prompt: _prompt, path: _path, ...rest } = { ...def, ...config };
    await store.writeAssistant(agentPath(name), renderAgentFile(rest, def.prompt));
  }
  return { applied, rejected };
}

/** Every model setting back to SkAIWriter's defaults, in this project. */
export async function resetAgentSettings(store: ProjectStore, name: string): Promise<AgentSettingsResult> {
  return changeAgentSettings(store, name, AGENT_SETTING_KEYS.map((setting) => ({ setting, value: '' })));
}

function show(config: AgentConfig, key: AgentSettingKey): string {
  const v = settingsOf(config)[key];
  if (key === 'model' && v === '') return 'provider default model';
  return v === null ? 'provider default' : String(v);
}

/** Apply one change to the working config, or say why it cannot be made. */
function applyOne(config: AgentConfig, key: AgentSettingKey, v: string, defaults: AgentModelSettings | null): string | null {
  const reset = v === '';
  if (reset && !defaults && (key === 'provider' || key === 'maxTokens')) return 'this agent was made in this project and has no default to return to';
  switch (key) {
    case 'provider': {
      const p = reset ? defaults?.provider : v.toLowerCase();
      if (!PROVIDER_IDS.includes(p as ProviderId)) return `unknown provider "${v}"; use one of ${PROVIDER_IDS.join(', ')}`;
      config.provider = p as ProviderId;
      if (!PROVIDER_CAPABILITIES[config.provider].temperature) config.temperature = undefined;
      return null;
    }
    case 'model':
      config.model = reset ? (defaults?.model ?? '') : v;
      return null;
    case 'effort': {
      if (reset) {
        config.effort = defaults?.effort ?? undefined;
        return null;
      }
      if (!EFFORT_LEVELS.includes(v.toLowerCase() as Effort)) return `unknown effort "${v}"; use one of ${EFFORT_LEVELS.join(', ')}`;
      config.effort = v.toLowerCase() as Effort;
      return null;
    }
    case 'maxTokens': {
      if (reset) {
        config.maxTokens = defaults?.maxTokens ?? config.maxTokens;
        return null;
      }
      const n = Number(v.replace(/[,_\s]/g, ''));
      if (!Number.isInteger(n) || n < MIN_TOKENS || n > MAX_TOKENS_CEILING) return `max tokens must be a whole number from ${MIN_TOKENS} to ${MAX_TOKENS_CEILING}`;
      config.maxTokens = n;
      return null;
    }
    case 'temperature': {
      if (reset) {
        config.temperature = defaults?.temperature ?? undefined;
        return null;
      }
      if (!PROVIDER_CAPABILITIES[config.provider].temperature) return `${config.provider} does not accept temperature. ${PROVIDER_CAPABILITIES[config.provider].note}`;
      const t = Number(v);
      if (!Number.isFinite(t) || t < 0 || t > 2) return 'temperature must be a number from 0 to 2';
      config.temperature = t;
      return null;
    }
  }
}
