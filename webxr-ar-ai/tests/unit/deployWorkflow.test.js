/**
 * deploy.yml, the fallback deploy from GitHub, deploys only when asked: its `deploy`
 * input is off by default, and a deploy runs from main only. Which steps a run would
 * start is worked out from their `if:` lines, and the two steps that only decide and
 * report are run with bash, as the runner runs them. No YAML parser is installed: the
 * workflow has one job, its steps at six spaces and a step's keys at eight.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workflow = readFileSync(new URL('../../../.github/workflows/deploy.yml', import.meta.url), 'utf8');

const steps = workflow
  .split(/^ {6}- /m)
  .slice(1)
  .map((text) => ({
    name: text.match(/^(?:name|uses): (.+)$/m)[1],
    condition: text.match(/^ {8}if: (.+)$/m)?.[1],
    run:
      text.match(/^ {8}run: \|\n((?: {10}.*\n|\n)+)/m)?.[1].replace(/^ {10}/gm, '') ??
      text.match(/^ {8}run: (?!\|)(.+)$/m)?.[1],
    text,
  }));

const step = (name) => {
  const found = steps.find((candidate) => candidate.name === name);
  expect(found, `a step named "${name}"`).toBeDefined();
  return found;
};

const GUARD = 'Deploys run from main only';
const SECRETS = 'Check Cloudflare secrets';
const DEPLOY = 'Deploy to Cloudflare Workers';
const LIVE = 'Check the live site';
const SAY = 'Say whether this run deployed';
const MAIN = 'refs/heads/main';
const BRANCH = 'refs/heads/some-branch';

/** The steps a run would start, in order. The guard fails by design, and nothing runs after it. */
function started({ deploy, ref }) {
  const names = [];
  for (const { name, condition } of steps) {
    if (condition !== undefined) {
      // These conditions use only inputs.deploy and github.ref, which read the same in JavaScript.
      expect(condition.replace(/inputs\.deploy|github\.ref|'[\w/]*'|&&|[!=]=|[! ]/g, '')).toBe('');
      if (!Function('inputs', 'github', `return Boolean(${condition})`)({ deploy }, { ref })) continue;
    }
    names.push(name);
    if (name === GUARD) break;
  }
  return names;
}

/**
 * Runs a step's script with `bash -e`, with only PATH, the run's summary file and `env`. It reads no start-up file of
 * this machine's: bash takes the socket Node gives a child as stdin for a remote shell's, and reads ~/.bashrc.
 */
function bash(script, env) {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-step-'));
  try {
    const summary = join(dir, 'summary');
    writeFileSync(summary, '');
    const result = spawnSync('bash', ['--noprofile', '--norc', '-e', '-c', script], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH, GITHUB_STEP_SUMMARY: summary, ...env },
    });
    return { status: result.status, log: `${result.stdout}${result.stderr}`, summary: readFileSync(summary, 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('deploy.yml', () => {
  it('is started by hand only, with deploy off unless asked', () => {
    const triggers = workflow.match(/^on:\n((?: .*\n)+)/m)[1];
    expect(triggers.match(/^ {2}\S.*$/gm)).toEqual(['  workflow_dispatch:']);
    expect(triggers).toMatch(/^ {6}deploy:\n(?: {8}.*\n)*? {8}default: false\n {8}type: boolean$/m);
  });

  it('builds, and neither reads a Cloudflare secret nor deploys, with deploy off', () => {
    for (const ref of [MAIN, BRANCH]) {
      const names = started({ deploy: false, ref });
      expect(names).toContain('Build');
      expect(names.at(-1)).toBe(SAY);
      for (const name of [GUARD, SECRETS, DEPLOY, LIVE]) expect(names).not.toContain(name);
    }
  });

  it('stops at its first step when asked to deploy anything but main', () => {
    expect(started({ deploy: true, ref: BRANCH })).toEqual([GUARD]);
    const run = bash(step(GUARD).run, { GITHUB_REF_NAME: 'some-branch' });
    expect(run.status).toBe(1);
    expect(run.log).toContain('::error::deploy works only from main, not some-branch.');
  });

  it('checks the secrets first, deploys and checks the live site, with deploy on from main', () => {
    const names = started({ deploy: true, ref: MAIN });
    expect(names[0]).toBe(SECRETS);
    expect(names.slice(-4)).toEqual(['Build', DEPLOY, LIVE, SAY]);
  });

  it('gives the Cloudflare secrets to the check and the deploy alone, and runs wrangler once', () => {
    expect(steps.filter((s) => s.text.includes('secrets.CLOUDFLARE_')).map((s) => s.name)).toEqual([SECRETS, DEPLOY]);
    expect(steps.filter((s) => s.run?.includes('wrangler deploy')).map((s) => s.name)).toEqual([DEPLOY]);
  });

  it('passes the input to its scripts through env', () => {
    for (const { name, run } of steps) expect(run ?? '', name).not.toContain('${{');
  });

  it('says in the run summary whether it deployed', () => {
    const dry = bash(step(SAY).run, { DEPLOY: 'false', GITHUB_REF_NAME: 'some-branch' });
    expect(dry.status).toBe(0);
    expect(dry.summary).toContain('Nothing was deployed: deploy is off. The site was built from some-branch;');
    const deployed = bash(step(SAY).run, { DEPLOY: 'true', GITHUB_REF_NAME: 'main' });
    expect(deployed.status).toBe(0);
    expect(deployed.summary).toBe('Deployed to https://meta.ci.computer.\n');
  });
});
