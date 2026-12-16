import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Markdown from 'react-markdown';
import { ChevronDown, ChevronRight, Download, FlaskConical, Plus } from 'lucide-react';
import type { WorkspaceNode } from '@skai/shared';
import { AGENT_SETTING_KEYS, encodeProjectId, PROVIDER_IDS, type AgentModelSettings, type AgentSettingKey, type AgentSummary } from '@skai/shared';
import { api } from '../api/client';
import { Badge, Button, CapWarning, ConfirmDialog, Dialog, ErrorNote, usd } from './ui';

const ROLE_TEXT: Record<AgentSummary['role'], string> = {
  producer: 'talks with you and supervises',
  drafter: 'writes and revises the draft',
  candidate: 'writes a candidate draft of new chapters for the Composer',
  keeper: 'keeps sauce and checks against it',
  critic: 'reports; never edits',
  simulator: 'runs on demand',
  designer: 'lays out PDF builds and checks the pages',
  partner: "the Producer's creative partner: the Producer may ask it for ideas when your direction leaves a choice open, and decides for itself",
};

/** Agents grouped by the part they play in a merge, in the order the author meets them. */
const GROUPS: { title: string; roles: AgentSummary['role'][] }[] = [
  { title: 'Talks with you', roles: ['producer', 'partner'] },
  { title: 'Writes', roles: ['drafter', 'candidate'] },
  { title: 'Checks', roles: ['keeper', 'critic'] },
  { title: 'On demand', roles: ['simulator'] },
];

export function AgentsPanel({ pid, onOpenFile }: { pid: string; onOpenFile: (path: string) => void }) {
  const agents = useQuery({ queryKey: ['agents', pid], queryFn: () => api.agents(pid) });
  const [running, setRunning] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const candidates = agents.data?.filter((a) => a.role === 'candidate' && a.active) ?? [];

  return (
    <div className="mx-auto max-w-3xl space-y-5 p-6">
      <div>
        <div className="flex items-center">
          <h2 className="text-lg font-semibold">Agents</h2>
          <Button size="sm" className="ml-auto" onClick={() => setImporting(true)}>
            <Download size={13} /> Import from another project
          </Button>
        </div>
        <p className="mt-1 text-sm text-muted">
          To change an agent, tell the Producer in the chat: coach it on what it missed, change its model or effort, or ask for a
          new agent. Changes apply to this project only.
        </p>
      </div>
      <ErrorNote error={agents.error} />
      {GROUPS.map((g) => {
        const list = agents.data?.filter((a) => g.roles.includes(a.role)) ?? [];
        if (!list.length) return null;
        return (
          <section key={g.title}>
            <div className="mb-1.5 flex items-center gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">{g.title}</h3>
              {g.roles.includes('candidate') && (
                <>
                  <span className="text-xs text-muted">
                    · {candidates.length} candidate{candidates.length === 1 ? '' : 's'} on: each writes its own draft of every new chapter for the Composer
                  </span>
                  <Button size="sm" className="ml-auto" onClick={() => setAdding(true)}>
                    <Plus size={13} /> Add a draft candidate
                  </Button>
                </>
              )}
            </div>
            <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
              {list.map((a) => (
                <AgentRow
                  key={a.name}
                  pid={pid}
                  agent={a}
                  open={open === a.name}
                  onToggle={() => setOpen(open === a.name ? null : a.name)}
                  onOpenFile={onOpenFile}
                  onRegression={() => setRunning(a.name)}
                />
              ))}
            </ul>
          </section>
        );
      })}
      {running && <RegressionDialog pid={pid} agent={running} onClose={() => setRunning(null)} />}
      {importing && <ImportDialog pid={pid} onClose={() => setImporting(false)} />}
      {adding && <AddCandidateDialog pid={pid} onClose={() => setAdding(false)} />}
    </div>
  );
}

/** One line per agent: what it does and the model it runs on; the details open on click. */
function AgentRow({
  pid,
  agent: a,
  open,
  onToggle,
  onOpenFile,
  onRegression,
}: {
  pid: string;
  agent: AgentSummary;
  open: boolean;
  onToggle: () => void;
  onOpenFile: (path: string) => void;
  onRegression: () => void;
}) {
  const model = a.resolved ? `${a.resolved.model}${a.settings.effort ? ` · ${a.settings.effort}` : ''}` : 'no provider';
  return (
    <li className={a.active ? '' : 'opacity-60'}>
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-start gap-2 px-4 py-2.5 text-left hover:bg-sunken/60">
        {open ? <ChevronDown size={14} className="mt-1 shrink-0 text-muted" /> : <ChevronRight size={14} className="mt-1 shrink-0 text-muted" />}
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium">{a.name}</span>
            {!a.active && <Badge>inactive</Badge>}
            {a.onIssue === 'escalate' && <Badge tone="warn">issues go to you</Badge>}
            {a.overridden.length > 0 && <Badge tone="accent">changed here</Badge>}
            {a.coaching && <Badge tone="ok">coached</Badge>}
            {a.regression.lastRun?.failed ? <Badge tone="danger">regression failing</Badge> : null}
            {a.importedFrom && <Badge>from {a.importedFrom}</Badge>}
          </span>
          <span className="block truncate text-sm text-muted">{a.objective}</span>
        </span>
        <span className={`shrink-0 pt-0.5 text-xs ${a.resolved?.substitutedFrom ? 'text-warn' : 'text-muted'}`} title={a.resolved ? `${a.resolved.provider}/${a.resolved.model}` : undefined}>
          {model}
        </span>
      </button>
      {a.canSwitchOff && <OnOff pid={pid} agent={a} />}
      {open && (
        <div className="space-y-3 px-4 pb-4 pl-10">
          <p className="text-xs text-muted">
            {ROLE_TEXT[a.role]}.{' '}
            <button type="button" className="text-accent hover:underline" onClick={() => onOpenFile(a.path)}>
              Open its prompt
            </button>
          </p>
          <AgentSettings pid={pid} agent={a} />
          {a.canRemove && <RemoveAgent pid={pid} name={a.name} />}
          {a.coaching && (
            <div className="prose-chat rounded-md bg-sunken px-3 py-2 text-sm">
              <Markdown>{a.coaching.replace(/^# .*\n/, '')}</Markdown>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted">
              {a.regression.cases} regression case{a.regression.cases === 1 ? '' : 's'}
              {a.regression.cases === 0 && ': added when you coach it'}
            </span>
            {a.regression.lastRun && (
              <Badge tone={a.regression.lastRun.failed ? 'danger' : 'ok'}>
                last run: {a.regression.lastRun.passed} passed, {a.regression.lastRun.failed} failed
              </Badge>
            )}
            {a.regression.stale && <Badge tone="warn">changed since last run</Badge>}
            {a.regression.cases > 0 && (
              <Button size="sm" className="ml-auto" onClick={onRegression}>
                <FlaskConical size={13} /> Run regression
              </Button>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

const SETTING_LABELS: Record<AgentSettingKey, string> = {
  provider: 'Provider',
  model: 'Model',
  effort: 'Reasoning effort',
  maxTokens: 'Max output tokens',
  temperature: 'Temperature',
};

/** One setting as the author reads it; null and empty mean "the provider decides". */
function showSetting(a: AgentSummary, key: AgentSettingKey, s: AgentModelSettings): string {
  if (key === 'model') return s.model || (a.resolved && a.resolved.provider === s.provider ? `${a.resolved.model} (default)` : 'provider default');
  if (key === 'maxTokens') return s.maxTokens.toLocaleString();
  if (key === 'temperature' && !a.capabilities.temperature) return 'not supported';
  const v = s[key];
  return v === null ? 'provider default' : String(v);
}

function AgentSettings({ pid, agent: a }: { pid: string; agent: AgentSummary }) {
  const qc = useQueryClient();
  const reset = useMutation({
    mutationFn: () => api.resetAgentSettings(pid, a.name),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['agents', pid] }),
  });
  const substituted = a.resolved?.substitutedFrom;
  return (
    <div className="rounded-md border border-line px-3 py-2">
      <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
        {AGENT_SETTING_KEYS.map((key) => {
          const changed = a.overridden.includes(key);
          return (
            <div key={key} className="flex items-baseline gap-2">
              <dt className="w-36 shrink-0 text-xs text-muted">{SETTING_LABELS[key]}</dt>
              <dd className="min-w-0">
                <span className={changed ? 'font-medium text-accent' : ''}>{showSetting(a, key, a.settings)}</span>
                {changed && a.defaults && <span className="ml-1.5 text-xs text-muted">default: {showSetting(a, key, a.defaults)}</span>}
              </dd>
            </div>
          );
        })}
      </dl>
      {substituted && (
        <p className="mt-2 text-xs text-warn">
          {substituted} has no key, so this agent runs on {a.resolved?.provider}/{a.resolved?.model} for now.
        </p>
      )}
      {!a.resolved && <p className="mt-2 text-xs text-warn">No model provider is configured.</p>}
      <p className="mt-2 text-xs text-muted">
        {a.capabilities.effort ? `Effort sets ${a.capabilities.effort}.` : 'Effort is not used by this provider.'} {a.capabilities.note}
      </p>
      {a.overridden.length > 0 && (
        <div className="mt-2 flex items-center gap-2 text-xs">
          <span className="text-muted">Highlighted settings were changed for this project.</span>
          <Button size="sm" className="ml-auto" disabled={reset.isPending} onClick={() => reset.mutate()}>
            Reset to defaults
          </Button>
        </div>
      )}
      <ErrorNote error={reset.error} />
    </div>
  );
}

function RegressionDialog({ pid, agent, onClose }: { pid: string; agent: string; onClose: () => void }) {
  const qc = useQueryClient();
  const estimate = useQuery({ queryKey: ['regression-estimate', pid, agent], queryFn: () => api.estimateRegression(pid, agent), gcTime: 0 });
  const run = useMutation({
    mutationFn: () => api.runRegression(pid, agent),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['agents', pid] });
      await qc.invalidateQueries({ queryKey: ['project', pid] });
    },
  });
  const e = estimate.data;
  return (
    <Dialog
      title={`Regression: ${agent}`}
      onClose={onClose}
      footer={
        run.data ? (
          <Button onClick={onClose}>Close</Button>
        ) : (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={!e || e.exceedsCap || run.isPending} onClick={() => run.mutate()}>
              {run.isPending ? 'Running…' : e ? `Run (about ${usd(e.usd)})` : 'Estimating…'}
            </Button>
          </>
        )
      }
    >
      <ErrorNote error={estimate.error ?? run.error} />
      {!run.data && e && (
        <p className="text-sm text-muted">
          Runs each held-out case through {agent} as it is now, then the Producer judges whether the lesson held. {e.calls} model
          calls.
        </p>
      )}
      {!run.data && <CapWarning show={e?.exceedsCap} />}
      {run.data && (
        <ul className="space-y-2 text-sm">
          {run.data.results.map((r) => (
            <li key={r.caseId} className="flex gap-2">
              <Badge tone={r.pass ? 'ok' : 'danger'}>{r.pass ? 'pass' : 'fail'}</Badge>
              <span>{r.reason}</span>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

function projectsIn(nodes: WorkspaceNode[]): WorkspaceNode[] {
  return nodes.flatMap((n) => (n.kind === 'project' ? [n] : projectsIn(n.children)));
}

function ImportDialog({ pid, onClose }: { pid: string; onClose: () => void }) {
  const qc = useQueryClient();
  const workspace = useQuery({ queryKey: ['workspace'], queryFn: api.workspace });
  const [source, setSource] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const sourceAgents = useQuery({
    queryKey: ['agents-brief', source],
    queryFn: () => api.agentsBrief(source),
    enabled: Boolean(source),
  });
  const run = useMutation({
    mutationFn: () => api.importAgents(pid, source, picked),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['agents', pid] });
      await qc.invalidateQueries({ queryKey: ['tree', pid] });
      onClose();
    },
  });
  const projects = projectsIn(workspace.data ?? []).filter((p) => encodeProjectId(p.path) !== pid);
  return (
    <Dialog
      title="Import agents"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!picked.length || run.isPending} onClick={() => run.mutate()}>
            Import {picked.length || ''}
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-muted">
        Each agent comes in as a copy with its coaching and regression cases. Coaching it here does not change the original.
      </p>
      <select
        value={source}
        onChange={(e) => {
          setSource(e.target.value);
          setPicked([]);
        }}
        className="h-9 w-full rounded-md border border-line bg-bg px-2 text-sm"
      >
        <option value="">Choose a project…</option>
        {projects.map((p) => (
          <option key={p.path} value={encodeProjectId(p.path)}>
            {p.path}
          </option>
        ))}
      </select>
      <ul className="mt-3 space-y-1">
        {sourceAgents.data?.map((a) => (
          <li key={a.name}>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={picked.includes(a.name)}
                onChange={(e) => setPicked(e.target.checked ? [...picked, a.name] : picked.filter((n) => n !== a.name))}
              />
              <span>
                <span className="font-medium">{a.name}</span> <span className="text-muted">— {a.objective}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <ErrorNote error={workspace.error ?? sourceAgents.error ?? run.error} />
    </Dialog>
  );
}

/** Switch an agent the merge can do without on or off. */
function OnOff({ pid, agent: a }: { pid: string; agent: AgentSummary }) {
  const qc = useQueryClient();
  const toggle = useMutation({
    mutationFn: () => api.setAgentActive(pid, a.name, !a.active),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['agents', pid] }),
  });
  return (
    <div className="flex items-center gap-2 px-4 pb-2 pl-10 text-xs text-muted">
      <label className="inline-flex cursor-pointer items-center gap-1.5">
        <input type="checkbox" checked={a.active} disabled={toggle.isPending} onChange={() => toggle.mutate()} />
        {a.active ? 'Switched on' : 'Switched off'}
      </label>
      <span>(when off, {a.role === 'partner' ? 'the Producer decides on its own' : a.role === 'candidate' ? 'new chapters are drafted without it' : 'merges run without it'})</span>
      <ErrorNote error={toggle.error} />
    </div>
  );
}

/** Remove an agent the author added; asks first. */
function RemoveAgent({ pid, name }: { pid: string; name: string }) {
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const remove = useMutation({
    mutationFn: () => api.removeAgent(pid, name),
    onSuccess: async () => {
      setConfirming(false);
      await qc.invalidateQueries({ queryKey: ['agents', pid] });
    },
  });
  return (
    <>
      <Button size="sm" variant="danger" onClick={() => setConfirming(true)}>
        Remove {name}
      </Button>
      {confirming && (
        <ConfirmDialog title={`Remove ${name}?`} confirmLabel="Remove it" busy={remove.isPending} onClose={() => setConfirming(false)} onConfirm={() => remove.mutate()}>
          <p>Its file in assistant/agents is deleted, so it stops taking part. Its coaching and regression cases stay, and earlier versions keep the record of what it wrote.</p>
          <p className="text-muted">To bring it back you would add it again. To pause it instead, switch it off.</p>
          <ErrorNote error={remove.error} />
        </ConfirmDialog>
      )}
    </>
  );
}

/** A new draft candidate: a name, how it writes, and the model it runs on. */
function AddCandidateDialog({ pid, onClose }: { pid: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('drafter-');
  const [stance, setStance] = useState('');
  const [provider, setProvider] = useState<(typeof PROVIDER_IDS)[number]>('anthropic');
  const [model, setModel] = useState('');
  const add = useMutation({
    mutationFn: () => api.addCandidate(pid, { name, stance, provider, model }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['agents', pid] });
      onClose();
    },
  });
  const field = 'w-full rounded-md border border-line bg-bg px-2 py-1.5 text-sm outline-none focus:border-accent';
  return (
    <Dialog
      title="Add a draft candidate"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!stance.trim() || add.isPending} onClick={() => add.mutate()}>
            Add it
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <p className="text-muted">It writes its own draft of every new or rewritten chapter, beside the others, and the Composer takes what is best from each. Each extra candidate adds a draft to every such chapter, and its cost.</p>
        <label className="block">
          <span className="mb-1 block font-medium">Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} className={field} />
        </label>
        <label className="block">
          <span className="mb-1 block font-medium">How it writes</span>
          <textarea value={stance} onChange={(e) => setStance(e.target.value)} rows={3} placeholder="What it reaches for that the others don't, e.g. noir: short sentences, moral grey, every scene ends on a turn." className={field} />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="mb-1 block font-medium">Provider</span>
            <select value={provider} onChange={(e) => setProvider(e.target.value as (typeof PROVIDER_IDS)[number])} className={field}>
              {PROVIDER_IDS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block font-medium">Model (optional)</span>
            <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="the provider's default" className={field} />
          </label>
        </div>
        <ErrorNote error={add.error} />
      </div>
    </Dialog>
  );
}
