import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { releaseProblems, REPOSITORY_URL } from '../../scripts/check-release.mjs';

interface PackageJson {
  name: string;
  version: string;
  private?: boolean;
  publishConfig?: { access?: string };
  repository?: { type: string; url: string };
  files: string[];
  bin: Record<string, string>;
}

const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as PackageJson;
const changelog = readFileSync('CHANGELOG.md', 'utf8');
const workflow = readFileSync('.github/workflows/release.yml', 'utf8');
const tag = `v${pkg.version}`;

function runCheck(arg: string) {
  return spawnSync(process.execPath, ['scripts/check-release.mjs', arg], { encoding: 'utf8' });
}

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.wasm',
  '.zip',
  '.gz',
]);

function trackedTextFiles(): string[] {
  return execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean)
    .filter((file) => !BINARY_EXTENSIONS.has(file.slice(file.lastIndexOf('.')).toLowerCase()));
}

describe('release', () => {
  it('is ready to publish version 0.2.1', () => {
    expect(pkg.version).toBe('0.2.1');
    expect(pkg.private).toBeUndefined();
    expect(pkg.publishConfig).toEqual({ access: 'public' });
    expect(pkg.repository).toEqual({ type: 'git', url: REPOSITORY_URL });
    expect(pkg.files).toContain('CHANGELOG.md');
    expect(pkg.bin).toEqual({ 'playwright-migrate': 'dist/cli.js' });
    expect(releaseProblems({ tag, pkg, changelog })).toEqual([]);
  });

  it('reports each problem that stops a release', () => {
    const broken = { ...pkg, private: true, publishConfig: {}, repository: undefined };
    const problems = releaseProblems({ tag: 'v9.9.9', pkg: broken, changelog: '# Changelog\n' });
    expect(problems).toHaveLength(5);
    expect(problems[0]).toContain('Expected v0.2.1');
    expect(problems.join('\n')).toMatch(/private.*\n.*access.*\n.*repository.*\n.*## 0\.2\.1/);
  });

  it('rejects a version that is not plain x.y.z', () => {
    const problems = releaseProblems({
      tag: 'v0.1.0-beta.1',
      pkg: { ...pkg, version: '0.1.0-beta.1' },
      changelog,
    });
    expect(problems.some((p) => p.includes('not a plain x.y.z version'))).toBe(true);
  });

  it('exits 0 for the matching tag and 1 for any other tag', () => {
    const ok = runCheck(tag);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain(`Release check passed for @sprintsynergy/playwright-migrate@0.2.1`);
    const bad = runCheck('v0.1.1');
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('does not match the package.json version');
  });

  it('publishes only from a v tag, with provenance and the release check first', () => {
    expect(workflow).toMatch(/^on:\n {2}push:\n {4}tags: \['v\*'\]\n/m);
    expect(workflow).not.toMatch(/pull_request|workflow_dispatch|workflow_call/);
    expect(workflow).toContain('id-token: write');
    expect(workflow).toContain('node-version: 24');
    expect(workflow).toContain('npm publish --provenance --access public');
    expect(workflow).toContain('npm view "$spec" version');
    expect(workflow).toContain("require('./package.json').version");
    expect(workflow).toContain('NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}');
    expect(workflow).toContain('grep -q E404');
    expect(workflow).toContain('Skipping publish.');
    expect(workflow.indexOf('npm view')).toBeLessThan(workflow.indexOf('npm publish'));
    expect(workflow).toContain("if: github.repository == 'sprintsynergyio/playwright-migrate'");
    expect(workflow).toContain('persist-credentials: false');
    const uses = workflow.match(/uses: \S+/g) ?? [];
    expect(uses.length).toBe(2);
    for (const ref of uses) expect(ref).toMatch(/@[0-9a-f]{40}$/);
    const order = [
      'npm run release:check',
      'npm run check',
      'npm run test:pack',
      'npm run e2e:expected:5x',
      'npm run demo:verify',
      'npm publish',
    ].map((step) => workflow.indexOf(step));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('has a dated CHANGELOG entry for this version and links it from the README', () => {
    expect(changelog).toMatch(/^## 0\.2\.1 - 2026-12-09$/m);
    expect(releaseProblems({ tag, pkg, changelog })).toEqual([]);
    const placeholder = `# Changelog\n\n## ${pkg.version} - YYYY-MM-DD\n`;
    expect(
      releaseProblems({ tag, pkg, changelog: placeholder }).some((p) => p.includes('heading')),
    ).toBe(true);
    const readme = readFileSync('README.md', 'utf8');
    expect(readme).toContain(`Version ${pkg.version}.`);
    expect(readme).toContain('[CHANGELOG.md](CHANGELOG.md)');
    expect(readme).toContain('npm install -D @sprintsynergy/playwright-migrate');
    expect(readme).not.toContain('not published yet');
  });

  it('pins CI actions to commit SHAs and typechecks web-tree-sitter', () => {
    const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
    const uses = ci.match(/uses: \S+/g) ?? [];
    expect(uses).toEqual([
      'uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262',
      'uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020',
      'uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262',
      'uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020',
      'uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02',
    ]);
    for (const ref of uses) expect(ref).toMatch(/@[0-9a-f]{40}$/);
    const tsconfig = JSON.parse(readFileSync('tsconfig.json', 'utf8')) as {
      compilerOptions: { skipLibCheck: boolean; types: string[] };
    };
    expect(tsconfig.compilerOptions.skipLibCheck).toBe(false);
    expect(tsconfig.compilerOptions.types).toEqual(['node', 'emscripten']);
    expect(readFileSync('package.json', 'utf8')).toContain('"@types/emscripten": "^1.41.6"');
  });

  it('ships no links to the old GitHub org or the old LinkedIn profile', () => {
    const banned = [
      `github.com/${'sprintsynergyhq'}`,
      `github.com/${'sardar-usman'}`,
      `github.com/${'sprint-synergy'}`,
      `${'sdet'}-muhammadusman`,
    ];
    for (const file of trackedTextFiles()) {
      const text = readFileSync(file, 'utf8');
      for (const word of banned) {
        expect(text, `${file} contains ${word}`).not.toContain(word);
      }
    }
    expect(pkg.repository?.url).toBe(REPOSITORY_URL);
    expect(readFileSync('package.json', 'utf8')).toContain(
      'https://github.com/sprintsynergyio/playwright-migrate',
    );
    expect(readFileSync('README.md', 'utf8')).toContain('https://linkedin.com/in/sardar-usman');
    expect(readFileSync('README.md', 'utf8')).toContain('https://x.com/sprintsynergyhq');
  });
});
