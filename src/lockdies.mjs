// lockdies — Green locally. Dies at `npm ci`.
// Audits what a frozen install in CI will actually receive: every
// package.json (root + workspaces) against its lockfile, across
// npm / pnpm / Yarn / Bun, plus the git-index state of both files.
// Zero dependencies, local only, no network. Skip, don't guess:
// anything we cannot parse confidently is reported as skipped, never flagged.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';

export const LOCKFILES = [
  { file: 'package-lock.json', manager: 'npm' },
  { file: 'npm-shrinkwrap.json', manager: 'npm' },
  { file: 'pnpm-lock.yaml', manager: 'pnpm' },
  { file: 'yarn.lock', manager: 'yarn' },
  { file: 'bun.lock', manager: 'bun' },
  { file: 'bun.lockb', manager: 'bun' },
];
const FROZEN = { npm: 'npm ci', pnpm: 'pnpm install --frozen-lockfile', yarn: 'yarn install --immutable', bun: 'bun install --frozen-lockfile' };
const INSTALL = { npm: 'npm install', pnpm: 'pnpm install', yarn: 'yarn install', bun: 'bun install' };
const DEP_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies'];

// ---------- semver (subset, honest about what it cannot judge) ----------
export function parseVersion(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(String(v).trim());
  return m ? { maj: +m[1], min: +m[2], pat: +m[3], pre: m[4] || null } : null;
}
const cmp = (a, b) => a.maj - b.maj || a.min - b.min || a.pat - b.pat;
function satisfiesOne(version, part) {
  part = part.trim();
  if (!part || part === '*' || part.toLowerCase() === 'x' || part === 'latest') return true;
  // non-registry specifiers are not semver ranges: unknown, skip
  if (/^(file:|link:|workspace:|portal:|git\+|https?:|github:|gitlab:|bitbucket:|npm:|catalog:|patch:)/.test(part)) return null;
  const v = parseVersion(version);
  if (!v) return null;
  if (v.pre && !part.includes('-')) return null; // prerelease semantics: skip, don't guess
  const range = /^(\^|~|>=|<=|>|<|=)?\s*v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?$/.exec(part);
  if (!range) return null;
  const [, op = '', a, b, c] = range;
  const wild = (s) => s === undefined || /^[xX*]$/.test(s);
  if (wild(a)) return true;
  const lo = { maj: +a, min: wild(b) ? 0 : +b, pat: wild(c) ? 0 : +c };
  if (op === '^') {
    if (cmp(v, lo) < 0) return false;
    if (lo.maj > 0) return v.maj === lo.maj;
    if (wild(b)) return v.maj === 0;
    if (lo.min > 0) return v.maj === 0 && v.min === lo.min;
    if (wild(c)) return v.maj === 0 && v.min === 0;
    return cmp(v, lo) === 0;
  }
  if (op === '~') {
    if (cmp(v, lo) < 0) return false;
    return wild(b) ? v.maj === lo.maj : v.maj === lo.maj && v.min === lo.min;
  }
  if (op === '' || op === '=') {
    if (wild(b)) return v.maj === lo.maj;
    if (wild(c)) return v.maj === lo.maj && v.min === lo.min;
    return cmp(v, lo) === 0;
  }
  const d = cmp(v, lo);
  return op === '>=' ? d >= 0 : op === '<=' ? d <= 0 : op === '>' ? d > 0 : d < 0;
}
/** true / false / null (cannot judge — caller must skip, not flag) */
export function satisfies(version, spec) {
  if (typeof spec !== 'string') return null;
  const parts = spec.split('||');
  let sawNull = false;
  for (const p of parts) {
    // space-separated comparators are ANDed
    const tokens = p.trim().split(/\s+/).filter(Boolean);
    if (tokens.length > 1 && tokens.every((t) => /^(>=|<=|>|<|=|\^|~)?v?\d/.test(t))) {
      let ok = true;
      for (const t of tokens) { const r = satisfiesOne(version, t); if (r === null) { sawNull = true; ok = null; break; } if (!r) { ok = false; break; } }
      if (ok === true) return true;
      continue;
    }
    const r = satisfiesOne(version, p);
    if (r === true) return true;
    if (r === null) sawNull = true;
  }
  return sawNull ? null : false;
}

// ---------- manifest helpers ----------
export function manifestDeps(pkg) {
  const out = new Map(); // name -> {spec, field}
  for (const field of DEP_FIELDS) {
    for (const [name, spec] of Object.entries(pkg?.[field] || {})) {
      if (!out.has(name)) out.set(name, { spec: String(spec), field });
    }
  }
  return out;
}
const isWorkspaceSpec = (spec) => /^(workspace:|file:|link:|portal:)/.test(spec);

// ---------- lockfile parsers: each returns {importers: Map<path, Map<name,{spec,version}>>, notes[]} ----------
// path '' is the root importer; workspace paths are repo-relative dirs.
export function parseNpmLock(text) {
  const lock = JSON.parse(text);
  const importers = new Map();
  const notes = [];
  if (lock.lockfileVersion === 1) notes.push({ code: 'ancient-lockfile', message: 'lockfileVersion 1 (npm <=6): modern npm ci rewrites peer resolution; regenerate with current npm' });
  const packages = lock.packages || {};
  for (const [path, entry] of Object.entries(packages)) {
    if (path.includes('node_modules')) continue;
    const deps = new Map();
    for (const field of DEP_FIELDS) {
      for (const [name, spec] of Object.entries(entry?.[field] || {})) {
        const locked = packages[path ? `${path}/node_modules/${name}` : `node_modules/${name}`]
          || packages[`node_modules/${name}`];
        deps.set(name, { spec: String(spec), version: locked?.version || null });
      }
    }
    importers.set(path, deps);
  }
  if (!importers.has('') && lock.dependencies) { // v1 fallback: names + versions only
    const deps = new Map();
    for (const [name, e] of Object.entries(lock.dependencies)) deps.set(name, { spec: null, version: e?.version || null });
    importers.set('', deps);
  }
  return { importers, notes, lockfileVersion: lock.lockfileVersion ?? null };
}

export function parsePnpmLock(text) {
  // Indentation parser for the `importers:` block (lockfileVersion 6 and 9).
  // We only need, per importer, name -> specifier. Anything unexpected is skipped.
  const importers = new Map();
  const lines = text.split(/\r?\n/);
  let inImporters = false, importer = null, section = null, depName = null;
  const unquote = (s) => s.trim().replace(/^['"]|['"]$/g, '');
  for (const line of lines) {
    if (/^importers:\s*$/.test(line)) { inImporters = true; continue; }
    if (inImporters && /^\S/.test(line)) break; // next top-level key
    if (!inImporters) continue;
    let m;
    if ((m = /^  ('[^']+'|"[^"]+"|\S[^:]*):\s*$/.exec(line))) {
      importer = unquote(m[1]) === '.' ? '' : unquote(m[1]);
      if (!importers.has(importer)) importers.set(importer, new Map());
      section = null; depName = null; continue;
    }
    if (importer === null) continue;
    if ((m = /^    (dependencies|devDependencies|optionalDependencies):\s*$/.exec(line))) { section = m[1]; depName = null; continue; }
    if (/^    \S/.test(line)) { section = null; depName = null; continue; }
    if (!section) continue;
    if ((m = /^      ('[^']+'|"[^"]+"|[^:\s][^:]*):\s*$/.exec(line))) { depName = unquote(m[1]); continue; }
    if ((m = /^      ('[^']+'|"[^"]+"|[^:\s][^:]*):\s+(\S.*)$/.exec(line))) {
      // lockfileVersion 6 shorthand: name: version (specifier not recorded)
      importers.get(importer).set(unquote(m[1]), { spec: null, version: unquote(m[2]) });
      depName = null; continue;
    }
    if (depName && (m = /^        specifier:\s+(\S.*)$/.exec(line))) {
      const cur = importers.get(importer).get(depName) || { spec: null, version: null };
      cur.spec = unquote(m[1]); importers.get(importer).set(depName, cur); continue;
    }
    if (depName && (m = /^        version:\s+(\S.*)$/.exec(line))) {
      const cur = importers.get(importer).get(depName) || { spec: null, version: null };
      cur.version = unquote(m[1]).replace(/\(.*\)$/, ''); importers.get(importer).set(depName, cur); continue;
    }
  }
  return { importers, notes: [] };
}

export function parseYarnLock(text) {
  // Descriptor set: every "name@spec" a frozen install can resolve.
  // v1:  "react@^18.2.0":   berry: "react@npm:^18.2.0":
  const descriptors = new Set();
  const versions = new Map();
  let current = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line) && line.trimEnd().endsWith(':')) {
      current = line.trimEnd().slice(0, -1).split(/,\s*/).map((s) => s.trim().replace(/^"|"$/g, ''));
      for (const d of current) descriptors.add(d);
      continue;
    }
    const m = /^\s+version:?\s+"?([^"\s]+)"?\s*$/.exec(line);
    if (m) for (const d of current) versions.set(d, m[1]);
  }
  return { descriptors, versions, notes: [] };
}

export function parseBunLock(text) {
  // bun.lock is JSONC. Strip comments + trailing commas, then read workspaces.
  const stripped = text
    .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str) => str || '')
    .replace(/,(\s*[}\]])/g, '$1');
  const lock = JSON.parse(stripped);
  const importers = new Map();
  for (const [path, ws] of Object.entries(lock.workspaces || {})) {
    const deps = new Map();
    for (const field of DEP_FIELDS) {
      for (const [name, spec] of Object.entries(ws?.[field] || {})) {
        const locked = lock.packages?.[name];
        const version = Array.isArray(locked) ? String(locked[0]).split('@').pop() : null;
        deps.set(name, { spec: String(spec), version });
      }
    }
    importers.set(path, deps);
  }
  return { importers, notes: [] };
}

// ---------- core audit over an in-memory file set ----------
// files: Map<repoRelativePath, text|null>  (null = exists, binary/unread)
// opts: {git: {staged:Set, unstaged:Set, untracked:Set, tracked:Set, ignored:Set} | null, label}
export function auditFiles(files, opts = {}) {
  const findings = [];
  const add = (severity, code, file, message, fix) => findings.push({ severity, code, file, message, fix });
  const rootPkgText = files.get('package.json');
  if (rootPkgText == null) {
    return { tool: 'lockdies', version: '0.1.0', verdict: 'NO MANIFEST', manager: null, checked: 0, errors: 1, warnings: 0, label: opts.label || null, findings: [{ severity: 'error', code: 'no-manifest', file: 'package.json', message: 'no package.json at repo root — nothing to audit', fix: 'run lockdies from the package root' }] };
  }
  let rootPkg;
  try { rootPkg = JSON.parse(rootPkgText); } catch (e) {
    return { tool: 'lockdies', version: '0.1.0', verdict: 'DIES AT INSTALL', manager: null, checked: 0, errors: 1, warnings: 0, label: opts.label || null, findings: [{ severity: 'error', code: 'bad-manifest', file: 'package.json', message: `package.json is not valid JSON (${e.message}) — every install dies parsing it`, fix: 'fix the JSON syntax' }] };
  }

  // workspace manifests
  const manifests = new Map([['', rootPkg]]);
  const wsGlobs = Array.isArray(rootPkg.workspaces) ? rootPkg.workspaces : (rootPkg.workspaces?.packages || []);
  const pnpmWs = files.get('pnpm-workspace.yaml');
  if (pnpmWs) {
    for (const m of pnpmWs.matchAll(/^\s*-\s*['"]?([^'"\n]+)['"]?\s*$/gm)) wsGlobs.push(m[1].trim());
  }
  for (const glob of wsGlobs) {
    if (glob.startsWith('!')) continue;
    const prefix = glob.replace(/\/?\*.*$/, '');
    for (const path of files.keys()) {
      if (!path.endsWith('/package.json')) continue;
      const dir = path.slice(0, -'/package.json'.length);
      const matches = glob.includes('*')
        ? dir.startsWith(prefix ? prefix + '/' : '') && !dir.slice(prefix ? prefix.length + 1 : 0).includes('/')
        : dir === glob.replace(/\/$/, '');
      if (matches && files.get(path)) {
        try { manifests.set(dir, JSON.parse(files.get(path))); } catch { /* unparsable workspace manifest: skip, don't guess */ }
      }
    }
  }
  const workspaceNames = new Set([...manifests.values()].map((p) => p.name).filter(Boolean));

  // which lockfiles / manager
  const present = LOCKFILES.filter((l) => files.has(l.file));
  const managersPresent = [...new Set(present.map((l) => l.manager))];
  const declaredManager = typeof rootPkg.packageManager === 'string' ? rootPkg.packageManager.split('@')[0] : null;
  const totalDeps = [...manifests.values()].reduce((n, p) => n + manifestDeps(p).size, 0);

  if (present.some((l) => l.file === 'npm-shrinkwrap.json') && present.some((l) => l.file === 'package-lock.json')) {
    add('warning', 'shrinkwrap-shadows', 'npm-shrinkwrap.json',
      'npm-shrinkwrap.json shadows package-lock.json — npm reads the shrinkwrap, so the lockfile you keep updating is not the one CI installs from',
      'delete the stale shrinkwrap (or the package-lock) so only one npm lock exists');
  }
  if (managersPresent.length > 1) {
    add('error', 'multiple-lockfiles', present.map((l) => l.file).join(', '),
      `${present.map((l) => l.file).join(' + ')} in one repo — someone ran the wrong package manager; the stray lockfile is stale and whichever CI picks, the other tree is unreviewed`,
      `keep only the ${declaredManager || managersPresent[0]} lockfile, delete the rest, reinstall`);
  }
  const manager = declaredManager || (managersPresent.length === 1 ? managersPresent[0] : managersPresent[0] || null);
  if (declaredManager && managersPresent.length && !managersPresent.includes(declaredManager)) {
    add('error', 'manager-mismatch', 'package.json',
      `packageManager says ${declaredManager} but the only lockfile is ${present.map((l) => l.file).join(', ')} — corepack/CI will run ${declaredManager} against a foreign lockfile`,
      `run ${INSTALL[declaredManager] || declaredManager + ' install'} and commit its lockfile, or fix packageManager`);
  }
  if (!present.length) {
    if (totalDeps > 0) {
      add('error', 'missing-lockfile', 'package.json',
        `${totalDeps} declared dependencies and no lockfile — a frozen install (${declaredManager ? FROZEN[declaredManager] : 'npm ci'}) dies immediately, and an unfrozen one resolves a fresh, unreviewed tree every run`,
        `run ${INSTALL[declaredManager] || 'npm install'} and commit the lockfile it writes`);
    }
    return finish(findings, manager, totalDeps, opts);
  }

  const lockEntry = present.find((l) => l.manager === manager) || present[0];
  const lockText = files.get(lockEntry.file);
  let checked = 0;

  const compareImporters = (importers) => {
    for (const [dir, pkg] of manifests) {
      const locked = importers.get(dir);
      const manifestPath = dir ? `${dir}/package.json` : 'package.json';
      for (const [name, { spec, field }] of manifestDeps(pkg)) {
        checked++;
        if (workspaceNames.has(name) && isWorkspaceSpec(spec)) continue;
        const entry = locked?.get(name);
        if (!entry) {
          add('error', 'missing-from-lock', manifestPath,
            `${name}@${spec} (${field}) is declared but absent from ${lockEntry.file} — ${FROZEN[manager]} dies: "Missing: ${name}@${spec} from lock file"`,
            `run ${INSTALL[manager]} and commit ${lockEntry.file} with package.json`);
          continue;
        }
        if (entry.spec != null && entry.spec !== spec && !isWorkspaceSpec(spec)) {
          add('error', 'specifier-drift', manifestPath,
            `${name}: package.json asks ${spec}, ${lockEntry.file} recorded ${entry.spec} — manifest was edited (by hand, a bot, or an agent) without reinstalling; ${FROZEN[manager]} refuses`,
            `run ${INSTALL[manager]} and commit ${lockEntry.file} with package.json`);
          continue;
        }
        if (entry.version && !isWorkspaceSpec(spec)) {
          const ok = satisfies(entry.version, spec);
          if (ok === false) {
            add('error', 'locked-version-out-of-range', lockEntry.file,
              `${name}: locked ${entry.version} does not satisfy ${spec} — bad merge or hand-edited lockfile; ${FROZEN[manager]} dies with "lock file's ${name}@${entry.version} does not satisfy ${name}@${spec}"`,
              `run ${INSTALL[manager]} to regenerate ${lockEntry.file}`);
          }
        }
      }
      // extraneous root entries: npm ci tolerates these, so warning only
      if (locked) {
        const declared = manifestDeps(pkg);
        for (const name of locked.keys()) {
          if (!declared.has(name)) {
            add('warning', 'extraneous-in-lock', lockEntry.file,
              `${name} is recorded in ${lockEntry.file} for ${dir || 'root'} but no longer declared — frozen installs tolerate it, but the tree you review is not the tree you declared`,
              `run ${INSTALL[manager]} to prune ${lockEntry.file}`);
          }
        }
      }
    }
  };

  try {
    if (lockEntry.file === 'bun.lockb') {
      add('warning', 'binary-lockfile', 'bun.lockb',
        'bun.lockb is binary — lockdies cannot verify it offline; migrate to the text bun.lock so drift is reviewable in PRs',
        'run `bun install --save-text-lockfile` (Bun >= 1.2) and commit bun.lock');
    } else if (manager === 'yarn') {
      const { descriptors, versions } = parseYarnLock(lockText);
      for (const [dir, pkg] of manifests) {
        const manifestPath = dir ? `${dir}/package.json` : 'package.json';
        for (const [name, { spec, field }] of manifestDeps(pkg)) {
          checked++;
          if (workspaceNames.has(name) && isWorkspaceSpec(spec)) continue;
          const candidates = [`${name}@${spec}`, `${name}@npm:${spec}`];
          const hit = candidates.find((c) => descriptors.has(c));
          if (!hit) {
            add('error', 'missing-from-lock', manifestPath,
              `${name}@${spec} (${field}) has no descriptor in yarn.lock — yarn install --immutable dies: "lockfile would have been modified"`,
              'run yarn install and commit yarn.lock with package.json');
          } else if (versions.get(hit) && satisfies(versions.get(hit), spec) === false) {
            add('error', 'locked-version-out-of-range', 'yarn.lock',
              `${name}: locked ${versions.get(hit)} does not satisfy ${spec}`,
              'run yarn install to regenerate yarn.lock');
          }
        }
      }
    } else {
      const parsed = manager === 'pnpm' ? parsePnpmLock(lockText)
        : manager === 'bun' ? parseBunLock(lockText)
        : parseNpmLock(lockText);
      for (const n of parsed.notes || []) add('warning', n.code, lockEntry.file, n.message, `run ${INSTALL[manager]} with a current ${manager}`);
      if (parsed.importers.size === 0) {
        add('warning', 'unparsable-lock', lockEntry.file,
          `could not read any importers from ${lockEntry.file} — skipped rather than guessed; verify with ${FROZEN[manager]} locally`,
          `run ${FROZEN[manager]} to check`);
      } else compareImporters(parsed.importers);
    }
  } catch (e) {
    add('error', 'unparsable-lock', lockEntry.file,
      `${lockEntry.file} does not parse (${e.message}) — merge-conflict markers in a lockfile kill every install`,
      `run ${INSTALL[manager]} to regenerate it, never hand-resolve lockfile conflicts`);
  }

  // ---------- git-index truth: what the commit will contain ----------
  const git = opts.git;
  if (git) {
    const manifestPaths = [...manifests.keys()].map((d) => (d ? `${d}/package.json` : 'package.json'));
    const stagedManifests = manifestPaths.filter((p) => git.staged.has(p));
    const lockStaged = git.staged.has(lockEntry.file);
    const lockDirty = git.unstaged.has(lockEntry.file) || git.untracked.has(lockEntry.file);
    if (stagedManifests.length && lockDirty && !lockStaged) {
      add('error', 'lock-fix-not-staged', lockEntry.file,
        `${stagedManifests.join(', ')} is staged but the updated ${lockEntry.file} is ${git.untracked.has(lockEntry.file) ? 'untracked' : 'modified and unstaged'} — locally green, but the commit ships the old lockfile and CI dies at ${FROZEN[manager]}`,
        `git add ${lockEntry.file}`);
    }
    if (!git.tracked.has(lockEntry.file) && git.tracked.has('package.json')) {
      add('error', 'lock-not-tracked', lockEntry.file,
        `${lockEntry.file} exists on disk but is not tracked${git.ignored?.has(lockEntry.file) ? ' (it is gitignored)' : ''} — a fresh CI clone has no lockfile at all`,
        `git add -f ${lockEntry.file} and remove it from .gitignore`);
    }
    if (opts.stagedFiles && stagedManifests.length) {
      const staged = auditFiles(opts.stagedFiles, {});
      for (const f of staged.findings.filter((x) => x.severity === 'error')) {
        if (!findings.some((x) => x.code === f.code && x.message === f.message)) {
          add('error', 'staged-snapshot-drift', f.file,
            `in the staged snapshot (what you are about to commit): ${f.message}`,
            f.fix);
        }
      }
    }
  }
  return finish(findings, manager, checked, opts);
}

function finish(findings, manager, checked, opts) {
  const errors = findings.filter((f) => f.severity === 'error').length;
  const warnings = findings.filter((f) => f.severity === 'warning').length;
  return {
    tool: 'lockdies', version: '0.1.0',
    verdict: errors ? 'DIES AT INSTALL' : 'SURVIVES INSTALL',
    manager, checked, errors, warnings, findings,
    label: opts.label || null,
  };
}

// ---------- filesystem + git collection ----------
function git(root, args) {
  try { return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { return null; }
}
export function collect(root) {
  const files = new Map();
  const skip = new Set(['node_modules', '.git', 'dist', '.next', 'coverage']);
  const walk = (dir, depth) => {
    if (depth > 4) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (skip.has(e.name)) continue;
      const full = join(dir, e.name);
      const rel = relative(root, full).split(sep).join('/');
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.name === 'package.json' || e.name === 'pnpm-workspace.yaml' || LOCKFILES.some((l) => l.file === e.name)) {
        if (rel.includes('/') && !rel.endsWith('/package.json')) continue; // lockfiles only count at root
        files.set(rel, e.name === 'bun.lockb' ? null : readFileSync(full, 'utf8'));
      }
    }
  };
  walk(root, 0);

  let gitState = null, stagedFiles = null;
  if (git(root, ['rev-parse', '--is-inside-work-tree'])?.trim() === 'true') {
    const lines = (s) => new Set((s || '').split('\n').map((x) => x.trim()).filter(Boolean));
    const staged = lines(git(root, ['diff', '--cached', '--name-only']));
    const unstaged = lines(git(root, ['diff', '--name-only']));
    const untracked = lines(git(root, ['ls-files', '--others', '--exclude-standard']));
    const tracked = lines(git(root, ['ls-files']));
    const ignored = new Set();
    for (const l of LOCKFILES) {
      if (files.has(l.file) && !tracked.has(l.file) && git(root, ['check-ignore', '-v', l.file])) ignored.add(l.file);
    }
    gitState = { staged, unstaged, untracked, tracked, ignored };
    if (staged.size) {
      stagedFiles = new Map();
      for (const path of tracked) {
        if (path === 'package.json' || path.endsWith('/package.json') || path === 'pnpm-workspace.yaml' || LOCKFILES.some((l) => l.file === path)) {
          const content = path === 'bun.lockb' ? null : git(root, ['show', `:${path}`]);
          if (content !== null || path === 'bun.lockb') stagedFiles.set(path, content);
        }
      }
      // staged-but-new files are in the index but not HEAD; ls-files covers them. Untracked lock fix is absent: correct.
      if (!stagedFiles.has('package.json')) stagedFiles = null;
    }
  }
  return { files, git: gitState, stagedFiles };
}

export function audit(root) {
  const { files, git: gitState, stagedFiles } = collect(root);
  return auditFiles(files, { git: gitState, stagedFiles, label: root });
}

// ---------- demo: a real temp git repo in the exact failure state ----------
export function demo() {
  const dir = mkdtempSync(join(tmpdir(), 'lockdies-demo-'));
  try {
    const run = (args) => execFileSync('git', ['-C', dir, '-c', 'user.email=demo@lockdies', '-c', 'user.name=lockdies demo', ...args], { stdio: 'ignore' });
    const pkg = (deps) => JSON.stringify({ name: 'demo-app', version: '1.0.0', dependencies: deps }, null, 2) + '\n';
    const lock = (rootDeps, pkgs) => JSON.stringify({
      name: 'demo-app', version: '1.0.0', lockfileVersion: 3, requires: true,
      packages: { '': { name: 'demo-app', version: '1.0.0', dependencies: rootDeps }, ...pkgs },
    }, null, 2) + '\n';
    writeFileSync(join(dir, 'package.json'), pkg({ react: '^18.2.0' }));
    writeFileSync(join(dir, 'package-lock.json'), lock({ react: '^18.2.0' }, { 'node_modules/react': { version: '18.3.1' } }));
    run(['init', '-q']); run(['add', '-A']); run(['commit', '-qm', 'init']);
    // An agent adds zod + bumps react, runs install (lock updated on disk),
    // stages only package.json. Locally green. CI gets the old lock.
    writeFileSync(join(dir, 'package.json'), pkg({ react: '^19.0.0', zod: '^3.23.0' }));
    writeFileSync(join(dir, 'package-lock.json'), lock(
      { react: '^19.0.0', zod: '^3.23.0' },
      { 'node_modules/react': { version: '19.0.0' }, 'node_modules/zod': { version: '3.23.8' } }));
    run(['add', 'package.json']);
    // A stray yarn.lock from someone running the wrong manager once.
    writeFileSync(join(dir, 'yarn.lock'), '# yarn lockfile v1\n\nreact@^18.2.0:\n  version "18.3.1"\n');
    run(['add', 'yarn.lock']);
    const result = audit(dir);
    result.label = 'demo repo (agent staged package.json, forgot the lock)';
    return result;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------- rendering ----------
export function renderText(r) {
  const lines = [];
  lines.push(`lockdies — ${r.label || 'repo'}${r.manager ? ` · ${r.manager}` : ''} · ${r.checked} declared deps checked`);
  for (const f of r.findings) {
    lines.push(`${f.severity === 'error' ? '✗' : '⚠'} [${f.code}] ${f.file}`);
    lines.push(`    ${f.message}`);
    lines.push(`    fix: ${f.fix}`);
  }
  if (!r.findings.length) lines.push('✓ manifest and lockfile agree; the commit contains both');
  lines.push('');
  lines.push(`VERDICT  ${r.verdict}  ·  ${r.errors} error(s), ${r.warnings} warning(s)`);
  return lines.join('\n');
}
export function renderMd(r) {
  const icon = r.verdict === 'DIES AT INSTALL' ? '🔴' : '🟢';
  const lines = [`## ${icon} lockdies: ${r.verdict}`, '',
    `${r.checked} declared dependencies checked${r.manager ? ` (${r.manager})` : ''} · ${r.errors} error(s), ${r.warnings} warning(s)`, ''];
  if (r.findings.length) {
    lines.push('| | Finding | File | Fix |', '|---|---|---|---|');
    for (const f of r.findings) {
      lines.push(`| ${f.severity === 'error' ? '✗' : '⚠'} | **${f.code}** — ${f.message.replaceAll('|', '\\|')} | \`${f.file}\` | ${f.fix.replaceAll('|', '\\|')} |`);
    }
  } else lines.push('Manifest and lockfile agree; the commit contains both.');
  return lines.join('\n');
}
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export function renderSvg(r) {
  const dead = r.verdict === 'DIES AT INSTALL';
  const accent = dead ? '#f85149' : '#3fb950';
  const rows = r.findings.slice(0, 5).map((f, i) =>
    `<text x="48" y="${196 + i * 34}" font-family="ui-monospace,Menlo,monospace" font-size="19" fill="#e6edf3">${f.severity === 'error' ? '✗' : '⚠'} [${esc(f.code)}] ${esc(f.file)}</text>`).join('\n');
  const more = r.findings.length > 5 ? `<text x="48" y="${196 + 5 * 34}" font-family="ui-monospace,Menlo,monospace" font-size="19" fill="#8b949e">…and ${r.findings.length - 5} more</text>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="440" viewBox="0 0 1200 440">
<rect width="1200" height="440" fill="#0d1117"/>
<rect width="1200" height="8" fill="${accent}"/>
<text x="48" y="84" font-family="-apple-system,Segoe UI,Helvetica,Arial,sans-serif" font-size="54" font-weight="700" fill="#e6edf3">lockdies</text>
<text x="48" y="128" font-family="-apple-system,Segoe UI,Helvetica,Arial,sans-serif" font-size="28" fill="#8b949e">Green locally. Dies at npm ci.</text>
<text x="1152" y="84" text-anchor="end" font-family="-apple-system,Segoe UI,Helvetica,Arial,sans-serif" font-size="40" font-weight="700" fill="${accent}">${esc(r.verdict)}</text>
<text x="1152" y="128" text-anchor="end" font-family="ui-monospace,Menlo,monospace" font-size="22" fill="#8b949e">${r.errors} errors · ${r.warnings} warnings · ${r.checked} deps</text>
${rows}
${more}
<text x="48" y="404" font-family="ui-monospace,Menlo,monospace" font-size="20" fill="#8b949e">npx lockdies --demo</text>
</svg>
`;
}
