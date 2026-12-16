import type { AgentRole, NewCandidate } from '@skai/shared';
import type { ProjectStore } from '../projects/projectStore';
import { AGENT_NAME, AgentDefinitionError, agentPath, listAgents, loadAgent, renderAgentFile } from './definitions';
import { AGENT_TEMPLATES, candidate } from './templates';

/**
 * Which agents the author can add, switch off and remove (spec §8.3). Draft candidates are
 * open-ended: any number, each on any provider and model; every active one with a key writes
 * a draft of each new chapter (changesets/ensemble.ts). The agents a merge cannot run without
 * stay on.
 */

/** Roles that can be switched off: the merge runs without them. */
export const OPTIONAL_ROLES: readonly AgentRole[] = ['candidate', 'critic', 'simulator', 'partner'];

/** Add a draft candidate, written from the standard candidate template with the author's stance. */
export async function createCandidate(store: ProjectStore, c: NewCandidate): Promise<string> {
  const name = c.name.trim().toLowerCase();
  if (!AGENT_NAME.test(name)) throw new AgentDefinitionError('A name is 2 to 40 lowercase letters, digits or hyphens, starting with a letter, e.g. drafter-noir');
  if ((await listAgents(store)).some((a) => a.name === name)) throw new AgentDefinitionError(`There is already an agent called ${name}`);
  if (!c.stance.trim()) throw new AgentDefinitionError('Say how this candidate writes: what it reaches for that the others do not');
  const t = candidate(name, c.provider, c.stance.trim(), c.model.trim() ? { model: c.model.trim() } : {});
  await store.writeAssistant(agentPath(name), renderAgentFile(t.config, t.prompt));
  return name;
}

/** Switch an agent on or off. Agents every merge needs stay on. */
export async function setAgentActive(store: ProjectStore, name: string, active: boolean): Promise<void> {
  const def = await loadAgent(store, name);
  if (!active && !OPTIONAL_ROLES.includes(def.role)) throw new AgentDefinitionError(`${name} is needed by every merge, so it can't be switched off. You can change its model instead.`);
  const { prompt, path: _path, ...config } = def;
  await store.writeAssistant(agentPath(name), renderAgentFile({ ...config, active }, prompt));
}

/**
 * Remove an agent the author added. A standard agent comes back from its template whenever it
 * is needed, so those are switched off instead. Its coaching and regression cases stay.
 */
export async function removeAgent(store: ProjectStore, name: string): Promise<void> {
  const def = await loadAgent(store, name);
  if (AGENT_TEMPLATES.some((t) => t.config.name === name)) throw new AgentDefinitionError(`${name} is one of SkAIWriter's standard agents; switch it off instead.`);
  if (!OPTIONAL_ROLES.includes(def.role)) throw new AgentDefinitionError(`${name} is needed by every merge.`);
  await store.removeAssistant(agentPath(name));
}
