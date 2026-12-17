/**
 * `npm start`: everything a new user needs after cloning. Installs the packages when they are
 * missing or out of date, starts the app, waits until it answers, and then prints the one
 * address, and opens it in the browser. If the app is already running, it only says so.
 */
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';

const ADDRESS = 'http://127.0.0.1:5190';
const READY_WITHIN_MS = 3 * 60_000;

const say = (text) => process.stdout.write(`${text}\n`);

function banner(lines) {
  const width = Math.max(...lines.map((l) => l.length)) + 4;
  say('');
  say(`  ${'━'.repeat(width)}`);
  for (const line of lines) say(`    ${line}`);
  say(`  ${'━'.repeat(width)}`);
  say('');
}

async function answers() {
  try {
    const res = await fetch(`${ADDRESS}/api/config`);
    return res.ok;
  } catch {
    return false;
  }
}

function run(command, args) {
  return new Promise((resolve) => {
    spawn(command, args, { stdio: 'inherit' }).on('exit', (code) => resolve(code ?? 1));
  });
}

/** Packages are missing, or package-lock.json changed since they were installed (a `git pull`). */
function needsInstall() {
  const installed = 'node_modules/.package-lock.json';
  if (!existsSync(installed)) return true;
  return statSync('package-lock.json').mtimeMs > statSync(installed).mtimeMs;
}

if (await answers()) {
  banner(['SkAIWriter is already running at ' + ADDRESS]);
  if (process.platform === 'darwin' && !process.env.SKAIWRITER_NO_BROWSER) spawn('open', [ADDRESS], { stdio: 'ignore' });
  process.exit(0);
}

if (needsInstall()) {
  say('Installing what SkAIWriter needs. The first time takes a few minutes…');
  const code = await run('npm', ['install', '--no-audit', '--no-fund']);
  if (code !== 0) {
    say('\nThe install failed; the messages above say why.');
    process.exit(code);
  }
}

const app = spawn('npm', ['run', 'dev'], { stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => app.kill(signal));
app.on('exit', (code) => process.exit(code ?? 0));

const start = Date.now();
while (Date.now() - start < READY_WITHIN_MS) {
  await new Promise((r) => setTimeout(r, 1000));
  if (await answers()) {
    banner(['SkAIWriter is running at ' + ADDRESS, 'Keep this window open while you use it; closing it stops SkAIWriter.']);
    if (process.platform === 'darwin' && !process.env.SKAIWRITER_NO_BROWSER) spawn('open', [ADDRESS], { stdio: 'ignore' });
    break;
  }
}
if (Date.now() - start >= READY_WITHIN_MS) say(`\nSkAIWriter has not answered at ${ADDRESS} yet; the messages above may say why.`);
