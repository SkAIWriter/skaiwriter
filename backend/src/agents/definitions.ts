import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { z } from 'zod';
import { AGENT_ROLES, EFFORT_LEVELS, PROVIDER_IDS } from '@skai/shared';
import type { ProjectStore } from '../projects/projectStore';
import { AGENTS_DIR, COACHING_DIR } from '../projects/folders';
import { AGENT_TEMPLATES } from './templates';

/**
 * An agent is a Markdown file in assistant/agents/ (spec §8.3): YAML
 * front matter for its model and parameters, then its prompt. The author
 * can open and edit it in the canvas.
 */
export const AgentConfigSchema = z.object({
  name: z.string(),
  objective: z.string(),
  provider: z.enum(PROVIDER_IDS),
  /** Empty means the provider's default model from config. */
  model: z.string().default(''),
  effort: z.enum(EFFORT_LEVELS).optional(),
  maxTokens: z.number().int().positive(),
  /** Sampling temperature, for providers that accept it (see providers/llm/capabilities.ts). */
  temperature: z.number().min(0).max(2).optional(),
  /**
   * What the agent does in a merge run. Drafters (the Drafter and the Composer) edit
   * prose; candidates write first drafts for the Composer; critics report (spec §8.3);
   * the keeper maintains sauce; simulators run on demand.
   */
  role: z.enum(AGENT_ROLES).default('critic'),
  /** Inactive agents are kept but not called. */
  active: z.boolean().default(true),
  /** What happens to this critic's issues: the Drafter revises, or the author decides (spec §9). */
  onIssue: z.enum(['revise', 'escalate']).default('revise'),
  /** Set on a copy brought in from another project (spec §8.6). */
  importedFrom: z.string().optional(),
});
export type AgentConfig = z.infer<typeof AgentConfigSchema>;

export interface AgentDefinition extends AgentConfig {
  prompt: string;
  path: string;
}

export class AgentDefinitionError extends Error {}

/** A valid agent name: short, lowercase, with hyphens. */
export const AGENT_NAME = /^[a-z][a-z0-9-]{1,39}$/;

export function agentPath(name: string): string {
  return `${AGENTS_DIR}/${name}.md`;
}

export function renderAgentFile(config: AgentConfig, prompt: string): string {
  const front = Object.fromEntries(Object.entries(config).filter(([, v]) => v !== undefined));
  return `---\n${stringifyYaml(front).trimEnd()}\n---\n\n${prompt.trim()}\n`;
}

export function parseAgentFile(path: string, text: string): AgentDefinition {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (!m?.[1]) throw new AgentDefinitionError(`${path} has no front matter`);
  const raw: unknown = parseYaml(m[1]);
  // Files written before roles existed take the role of the standard agent with their name.
  if (typeof raw === 'object' && raw !== null && !('role' in raw) && 'name' in raw) {
    const template = AGENT_TEMPLATES.find((t) => t.config.name === raw.name);
    if (template) Object.assign(raw, { role: template.config.role, onIssue: template.config.onIssue });
  }
  const parsed = AgentConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AgentDefinitionError(`${path}: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
  }
  return { ...parsed.data, prompt: (m[2] ?? '').trim(), path };
}

export function coachingPath(name: string): string {
  return `${COACHING_DIR}/${name}.md`;
}

/**
 * Load an agent. A standard agent missing from an older project is seeded
 * from its template the first time it is needed.
 */
export async function loadAgent(store: ProjectStore, name: string): Promise<AgentDefinition> {
  const path = agentPath(name);
  let text = await store.readOptional(path);
  if (text === null) {
    const template = AGENT_TEMPLATES.find((t) => t.config.name === name);
    if (!template) throw new AgentDefinitionError(`Agent "${name}" is not defined (${path})`);
    text = renderAgentFile(template.config, template.prompt);
    await store.writeAssistant(path, text);
  }
  return parseAgentFile(path, text);
}

/** Every agent in the project, seeding any standard agent an older project lacks. */
export async function listAgents(store: ProjectStore): Promise<AgentDefinition[]> {
  const names = new Set(AGENT_TEMPLATES.map((t) => t.config.name));
  for (const entry of await store.list(AGENTS_DIR)) {
    if (entry.kind === 'file' && entry.name.endsWith('.md')) names.add(entry.name.slice(0, -3));
  }
  const out: AgentDefinition[] = [];
  for (const name of [...names].sort()) out.push(await loadAgent(store, name));
  return out;
}

/** The author's coaching for an agent: broad principles, never worked examples (spec §8.5). */
export async function readCoaching(store: ProjectStore, name: string): Promise<string> {
  return ((await store.readOptional(coachingPath(name))) ?? '').trim();
}
