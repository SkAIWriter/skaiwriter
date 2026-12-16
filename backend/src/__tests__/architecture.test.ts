/**
 * The codebase's structural rules, checked on every test run (see "Engineering policy"
 * in CLAUDE.md). When a review finds a new kind of mistake, add a check here so it
 * cannot come back.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../../..');
const BACKEND = path.join(ROOT, 'backend/src');
const FRONTEND = path.join(ROOT, 'frontend/src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === '__tests__' ? [] : sourceFiles(full);
    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

const rel = (f: string) => path.relative(ROOT, f);
const read = (f: string) => readFileSync(f, 'utf8');

/** Relative imports of a file, resolved to paths under backend/src. */
function imports(file: string): string[] {
  return [...read(file).matchAll(/from '(\.[^']+)'/g)].map((m) => path.relative(BACKEND, path.resolve(path.dirname(file), m[1] ?? '')));
}

/** Platform: generic services that know nothing about writing projects. */
const PLATFORM = ['storage', 'providers', 'trace', 'env', 'logger', 'concurrency'];
/** App: SkAIWriter's domain logic. */
const APP = ['projects', 'changesets', 'agents', 'sauce', 'producer', 'build'];
/** HTTP: thin adapters from requests to app calls. */
const HTTP = ['routes', 'server', 'main'];

const layerOf = (p: string) => p.split('/')[0]?.replace(/\.ts$/, '') ?? '';
const backendFiles = sourceFiles(BACKEND);
const frontendFiles = sourceFiles(FRONTEND);

function violations(from: string[], forbidden: string[]): string[] {
  return backendFiles
    .filter((f) => from.includes(layerOf(path.relative(BACKEND, f))))
    .flatMap((f) => imports(f).filter((i) => forbidden.includes(layerOf(i))).map((i) => `${rel(f)} imports ${i}`));
}

describe('layering', () => {
  it('puts every backend file in a layer', () => {
    const known = new Set([...PLATFORM, ...APP, ...HTTP]);
    expect(backendFiles.map((f) => path.relative(BACKEND, f)).filter((p) => !known.has(layerOf(p)))).toEqual([]);
  });

  it('keeps the platform free of app and HTTP code', () => {
    expect(violations(PLATFORM, [...APP, ...HTTP])).toEqual([]);
  });

  it('keeps app logic free of HTTP code', () => {
    expect(violations(APP, HTTP)).toEqual([]);
    const fastify = backendFiles.filter((f) => !HTTP.includes(layerOf(path.relative(BACKEND, f))) && /from 'fastify'/.test(read(f)));
    expect(fastify.map(rel)).toEqual([]);
  });

  it('keeps the UI talking to the backend only through api/client.ts and @skai/shared', () => {
    const offenders = frontendFiles.filter((f) => {
      const src = read(f);
      const callsFetch = /(^|[^.\w])fetch\(/m.test(src) && !f.endsWith(path.join('api', 'client.ts'));
      return callsFetch || /from '(\.\.\/)+(\.\.\/)?backend/.test(src);
    });
    expect(offenders.map(rel)).toEqual([]);
  });
});

/** Runtime (non-type) imports of a file, resolved to files under backend/src. */
function runtimeImports(file: string): string[] {
  return [...read(file).matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+'(\.[^']+)'/gm)].flatMap((m) => {
    const target = path.resolve(path.dirname(file), m[1] ?? '');
    return [`${target}.ts`, path.join(target, 'index.ts')].filter((c) => backendFiles.includes(c));
  });
}

describe('module graph', () => {
  // A cycle can leave a constant undefined at load time, depending on which module the
  // entry point reaches first. Tests load modules in another order, so only this check catches it.
  it('has no runtime import cycles in the backend', () => {
    const graph = new Map(backendFiles.map((f) => [f, runtimeImports(f)]));
    const cycles: string[] = [];
    const done = new Set<string>();
    const visit = (f: string, stack: string[]) => {
      if (stack.includes(f)) {
        cycles.push([...stack.slice(stack.indexOf(f)), f].map(rel).join(' -> '));
        return;
      }
      if (done.has(f)) return;
      for (const next of graph.get(f) ?? []) visit(next, [...stack, f]);
      done.add(f);
    };
    for (const f of backendFiles) visit(f, []);
    expect(cycles).toEqual([]);
  });
});

describe('one definition of each thing', () => {
  it('defines HTTP response shapes once, in @skai/shared, not in the API client', () => {
    expect(read(path.join(FRONTEND, 'api/client.ts'))).not.toMatch(/^export (interface|type) /m);
  });

  it('reads config only through env.ts', () => {
    const offenders = backendFiles.filter((f) => !/\/(env|logger)\.ts$/.test(f) && /process\.env/.test(read(f)));
    expect(offenders.map(rel)).toEqual([]);
  });

  it('logs through createLogger, never console', () => {
    expect(backendFiles.filter((f) => /console\.(log|warn|error|info)\(/.test(read(f))).map(rel)).toEqual([]);
  });

  it('counts and compares words with the shared segmenter, never by splitting on spaces', () => {
    const files = [...backendFiles, ...frontendFiles, ...sourceFiles(path.join(ROOT, 'shared/src'))];
    expect(files.filter((f) => /\.split\(\/\\s\+\/\)/.test(read(f))).map(rel)).toEqual([]);
  });

  it('uses semantic color tokens in the UI, never raw palette classes', () => {
    const palette = /\b(bg|text|border|ring|from|to)-(red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone)-\d{2,3}\b/;
    expect(frontendFiles.filter((f) => palette.test(read(f))).map(rel)).toEqual([]);
  });
});

describe('the merge page (spec §10.4)', () => {
  const MERGE_PAGE = path.join(FRONTEND, 'components/merge');
  const page = frontendFiles.filter((f) => f.startsWith(`${MERGE_PAGE}${path.sep}`));

  it('renders the merge record only: it never works out the state, decides what is allowed, or branches on a stage', () => {
    const rules: [RegExp, string][] = [
      [/\bchangeSet\b|\bproposal\b/, 'reads the change-set or proposal instead of the record'],
      [/\buseJobs\b|\bapi\.jobs\b|\bJobDetails\b/, 'reads the jobs instead of the record'],
      [/\bMERGE_MOVES\b|\bactionsIn\b|\bmergeMoves\b/, 'works out what is allowed'],
      [/progress\??\.(label|stage)\s*[!=]==/, 'branches on a stage'],
    ];
    expect(page.length).toBeGreaterThan(2);
    const offenders = page.flatMap((f) => rules.filter(([re]) => re.test(read(f))).map(([, why]) => `${rel(f)} ${why}`));
    expect(offenders).toEqual([]);
  });

  it('talks to the backend through its client only, so tests can drive it with sample records', () => {
    expect(page.filter((f) => !f.endsWith('mergeClient.ts') && /api\/client'/.test(read(f))).map(rel)).toEqual([]);
  });

  it('replaced the old change-set page instead of keeping it alongside ("burn the ships")', () => {
    const gone = ['frontend/src/components/ChangeSetPanel.tsx', 'frontend/src/components/ReviewCommands.tsx', 'frontend/src/components/ProgressStrip.tsx', 'backend/src/changesets/pageState.ts', 'backend/src/changesets/auto.ts'];
    expect(gone.filter((f) => existsSync(path.join(ROOT, f)))).toEqual([]);
    expect(read(path.join(ROOT, 'shared/src/api.ts'))).not.toMatch(/PAGE_STATES|PAGE_CHOICES/);
  });
});

describe('test isolation', () => {
  it('gives tests no real keys, whatever is in .env or the shell', async () => {
    const { env, ENV_PATH } = await import('../env');
    expect(ENV_PATH).not.toBe(path.join(ROOT, '.env'));
    const keys = Object.entries(env()).filter(([k, v]) => /_KEY$|_TOKEN$/.test(k) && v);
    expect(keys.map(([k]) => k)).toEqual([]);
  });
});

describe('the fake model server', () => {
  it('has a canned reply for every fixed agent purpose, so `npm run dev:fake` never hits a missing reply', () => {
    const fake = read(path.join(ROOT, 'scripts/fake-openai.mjs'));
    const appFiles = backendFiles.filter((f) => APP.includes(layerOf(path.relative(BACKEND, f))));
    const purposes = new Set(appFiles.flatMap((f) => [...read(f).matchAll(/purpose: '([\w-]+)'/g)].map((m) => m[1] ?? '')));
    const missing = [...purposes].filter((p) => !new RegExp(`_${p}'?\\s*:`).test(fake));
    expect(missing).toEqual([]);
  });
});
