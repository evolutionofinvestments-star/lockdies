import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { audit, auditFiles, demo, parsePnpmLock, parseYarnLock, renderMd, renderSvg, satisfies } from '../src/lockdies.mjs';

const files = (obj) => new Map(Object.entries(obj));
const pkg = (deps, extra = {}) => JSON.stringify({ name: 'app', version: '1.0.0', dependencies: deps, ...extra });
const npmLock = (rootDeps, pkgs = {}) => JSON.stringify({
  name: 'app', version: '1.0.0', lockfileVersion: 3,
  packages: { '': { name: 'app', version: '1.0.0', dependencies: rootDeps }, ...pkgs },
});

test('semver: caret/tilde/comparators/x-ranges, and honest nulls', () => {
  assert.equal(satisfies('18.3.1', '^18.2.0'), true);
  assert.equal(satisfies('19.0.0', '^18.2.0'), false);
  assert.equal(satisfies('0.2.9', '^0.2.3'), true);
  assert.equal(satisfies('0.3.0', '^0.2.3'), false);
  assert.equal(satisfies('1.2.9', '~1.2.3'), true);
  assert.equal(satisfies('1.3.0', '~1.2.3'), false);
  assert.equal(satisfies('2.5.0', '>=2.0.0 <3.0.0'), true);
  assert.equal(satisfies('3.0.0', '^2.0.0 || ^3.0.0'), true);
  assert.equal(satisfies('1.9.9', '1.x'), true);
  assert.equal(satisfies('1.0.0-beta.1', '^1.0.0'), null); // prerelease: skip, don't guess
  assert.equal(satisfies('1.0.0', 'file:../local'), null);
  assert.equal(satisfies('1.0.0', 'workspace:*'), null);
});

test('npm: clean repo survives', () => {
  const r = auditFiles(files({
    'package.json': pkg({ react: '^18.2.0' }),
    'package-lock.json': npmLock({ react: '^18.2.0' }, { 'node_modules/react': { version: '18.3.1' } }),
  }));
  assert.equal(r.verdict, 'SURVIVES INSTALL');
  assert.equal(r.errors, 0);
});

test('npm: specifier drift + missing dep + out-of-range locked version all die', () => {
  const r = auditFiles(files({
    'package.json': pkg({ react: '^19.0.0', zod: '^3.23.0', ms: '^2.1.3' }),
    'package-lock.json': npmLock({ react: '^18.2.0', ms: '^2.1.3' },
      { 'node_modules/react': { version: '18.3.1' }, 'node_modules/ms': { version: '2.1.2' } }),
  }));
  assert.equal(r.verdict, 'DIES AT INSTALL');
  const codes = r.findings.map((f) => f.code);
  assert.ok(codes.includes('specifier-drift'));
  assert.ok(codes.includes('missing-from-lock'));
  assert.ok(codes.includes('locked-version-out-of-range'));
});

test('npm workspaces: drift in a workspace manifest is caught', () => {
  const r = auditFiles(files({
    'package.json': JSON.stringify({ name: 'root', private: true, workspaces: ['packages/*'] }),
    'packages/api/package.json': JSON.stringify({ name: '@x/api', dependencies: { zod: '^3.23.0' } }),
    'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: {
      '': { name: 'root' },
      'packages/api': { name: '@x/api', dependencies: { zod: '^3.22.0' } },
      'node_modules/zod': { version: '3.22.4' },
    } }),
  }));
  assert.equal(r.verdict, 'DIES AT INSTALL');
  assert.ok(r.findings.some((f) => f.code === 'specifier-drift' && f.file === 'packages/api/package.json'));
});

test('pnpm: importers parsed (v9), drift caught, clean passes', () => {
  const lock = `lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n      react:\n        specifier: ^18.2.0\n        version: 18.3.1\n    devDependencies:\n      vitest:\n        specifier: ^2.0.0\n        version: 2.1.8\n\npackages:\n`;
  const parsed = parsePnpmLock(lock);
  assert.equal(parsed.importers.get('').get('react').spec, '^18.2.0');
  const bad = auditFiles(files({
    'package.json': pkg({ react: '^19.0.0' }, { packageManager: 'pnpm@9.0.0' }),
    'pnpm-lock.yaml': lock,
  }));
  assert.equal(bad.verdict, 'DIES AT INSTALL');
  const good = auditFiles(files({
    'package.json': JSON.stringify({ name: 'app', dependencies: { react: '^18.2.0' }, devDependencies: { vitest: '^2.0.0' }, packageManager: 'pnpm@9.0.0' }),
    'pnpm-lock.yaml': lock,
  }));
  assert.equal(good.verdict, 'SURVIVES INSTALL');
});

test('yarn: v1 and berry descriptors both resolve; missing descriptor dies', () => {
  const v1 = 'react@^18.2.0:\n  version "18.3.1"\n';
  const berry = '"react@npm:^18.2.0":\n  version: 18.3.1\n  resolution: "react@npm:18.3.1"\n';
  assert.ok(parseYarnLock(v1).descriptors.has('react@^18.2.0'));
  assert.ok(parseYarnLock(berry).descriptors.has('react@npm:^18.2.0'));
  for (const lock of [v1, berry]) {
    const r = auditFiles(files({ 'package.json': pkg({ react: '^18.2.0' }), 'yarn.lock': lock }));
    assert.equal(r.verdict, 'SURVIVES INSTALL');
  }
  const r = auditFiles(files({ 'package.json': pkg({ react: '^19.0.0' }), 'yarn.lock': v1 }));
  assert.equal(r.verdict, 'DIES AT INSTALL');
});

test('bun: JSONC bun.lock parsed with comments and trailing commas', () => {
  const lock = `{\n  // bun lockfile\n  "lockfileVersion": 0,\n  "workspaces": { "": { "name": "app", "packages": [], "dependencies": { "react": "^18.2.0", }, }, },\n  "packages": { "react": ["react@18.3.1", "", {}, "sha512-x"], },\n}`;
  const r = auditFiles(files({ 'package.json': pkg({ react: '^18.2.0' }, { packageManager: 'bun@1.2.0' }), 'bun.lock': lock }));
  assert.equal(r.verdict, 'SURVIVES INSTALL');
});

test('multiple lockfiles + manager mismatch + missing lockfile', () => {
  const multi = auditFiles(files({
    'package.json': pkg({ react: '^18.2.0' }),
    'package-lock.json': npmLock({ react: '^18.2.0' }, { 'node_modules/react': { version: '18.3.1' } }),
    'yarn.lock': 'react@^18.2.0:\n  version "18.3.1"\n',
  }));
  assert.ok(multi.findings.some((f) => f.code === 'multiple-lockfiles' && f.severity === 'error'));
  const mismatch = auditFiles(files({
    'package.json': pkg({ react: '^18.2.0' }, { packageManager: 'pnpm@9.0.0' }),
    'package-lock.json': npmLock({ react: '^18.2.0' }, { 'node_modules/react': { version: '18.3.1' } }),
  }));
  assert.ok(mismatch.findings.some((f) => f.code === 'manager-mismatch'));
  const missing = auditFiles(files({ 'package.json': pkg({ react: '^18.2.0' }) }));
  assert.equal(missing.verdict, 'DIES AT INSTALL');
  const noDeps = auditFiles(files({ 'package.json': pkg({}) }));
  assert.equal(noDeps.verdict, 'SURVIVES INSTALL'); // zero-dep tool needs no lock
});

test('git truth: staged manifest + unstaged lock fix dies (real repo)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lockdies-test-'));
  try {
    const run = (a) => execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { stdio: 'ignore' });
    writeFileSync(join(dir, 'package.json'), pkg({ react: '^18.2.0' }));
    writeFileSync(join(dir, 'package-lock.json'), npmLock({ react: '^18.2.0' }, { 'node_modules/react': { version: '18.3.1' } }));
    run(['init', '-q']); run(['add', '-A']); run(['commit', '-qm', 'init']);
    writeFileSync(join(dir, 'package.json'), pkg({ react: '^19.0.0' }));
    writeFileSync(join(dir, 'package-lock.json'), npmLock({ react: '^19.0.0' }, { 'node_modules/react': { version: '19.0.0' } }));
    run(['add', 'package.json']); // the agent forgets the lock
    const r = audit(dir);
    assert.equal(r.verdict, 'DIES AT INSTALL');
    assert.ok(r.findings.some((f) => f.code === 'lock-fix-not-staged'));
    assert.ok(r.findings.some((f) => f.code === 'staged-snapshot-drift'));
    run(['add', 'package-lock.json']); // staging the fix clears it
    const fixed = audit(dir);
    assert.equal(fixed.verdict, 'SURVIVES INSTALL');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('demo dies with the staged-lock trap; md/svg/json render', () => {
  const r = demo();
  assert.equal(r.verdict, 'DIES AT INSTALL');
  assert.ok(r.findings.some((f) => f.code === 'lock-fix-not-staged'));
  assert.ok(r.findings.some((f) => f.code === 'multiple-lockfiles'));
  assert.match(renderMd(r), /DIES AT INSTALL/);
  assert.match(renderSvg(r), /<svg/);
  assert.equal(JSON.parse(JSON.stringify(r)).verdict, 'DIES AT INSTALL');
});

test('self-audit: lockdies own repo (zero deps) survives', () => {
  const r = audit(new URL('..', import.meta.url).pathname);
  assert.equal(r.verdict, 'SURVIVES INSTALL', JSON.stringify(r.findings));
});
