# lockdies — launch plan (do not post until Sai approves each text)

## Positioning
- Headline: **Green locally. Dies at `npm ci`.**
- Wedge vs neighbours (checked 23 Dec 2026): lockdrift is npm-only + MCP; reporefit's
  dependency check is one module of a broad scanner and name-only for npm; native frozen
  installs read the working tree of one manager. lockdies = all four managers +
  workspaces + **git-index truth** (staged manifest / unstaged lock), one offline command,
  binary verdict, agent skill.
- Honest bill: direct deps only, no transitive/peer simulation, binary bun.lockb unverifiable.
  Say it in the README (done) and in every launch post. The honesty is the credibility.

## Before any post (checklist)
- [ ] Sai creates empty public repo `lockdies`, grants the GitHub App access, push, CI green
- [ ] Verify npm name `lockdies` is free at publish time (web search 23 Dec 2026 found no
      npm/GitHub project of that name; that is NOT a registry guarantee — check
      `npm view lockdies` immediately before publishing; fallback: publish scoped and
      keep the repo name)
- [ ] Publish to npm so `npx lockdies --demo` works with zero install (the whole funnel)
- [ ] Social preview image: `assets/demo.svg` rendered to PNG 1280x640, verdict visible
- [ ] Topics: lockfile, npm-ci, pnpm, yarn, bun, ci, frozen-lockfile, monorepo, git, devtools
- [ ] README first screen shows real demo output (done — re-run and re-paste if code changes)
- [ ] Pin a "show me your verdict card" issue; reply to every comment in the first 48h

## Concentration: one 24–48h window, not a drip
Stars come from a concentrated burst hitting the same audience repeatedly in two days.
Pick a Tue–Thu. Sequence: Show HN morning IST-friendly US overlap → X thread 2h later →
r/javascript + r/node same evening → dev.to/Hashnode write-up next morning linking back.
No fake engagement, no star swaps, no sockpuppets, no posting in communities Sai
doesn't participate in without reading their self-promo rules first.

## Show HN draft
Title: `Show HN: lockdies – Green locally, dies at npm ci (audits your git index, not your disk)`

Body: My coding agent kept staging package.json and forgetting the lockfile. Locally
green — the fix was on disk — then CI died at npm ci ten minutes later. Frozen installs
can't catch it locally because they read the working tree, not the commit. So lockdies
audits the manifest+lockfile pair inside git's index, across npm/pnpm/Yarn/Bun and
workspaces, offline, zero dependencies, binary verdict: SURVIVES INSTALL or DIES AT
INSTALL, with the fix per finding. `npx lockdies --demo` builds a real repo in the
failure state and catches it. Limits, honestly: direct deps only, no transitive/peer
simulation, prerelease ranges skipped rather than guessed. Feedback wanted especially
from pnpm/Yarn monorepo users — fixtures welcome.

## X thread draft
1. Green locally. Dies at npm ci. 🧵 (attach verdict card PNG)
2. The agent staged package.json, forgot the lockfile. Your disk has the fix, your
   commit doesn't. npm ci locally can't see it — it reads the working tree.
3. lockdies reads git's index: the exact manifest+lock pair CI receives. npm, pnpm,
   Yarn, Bun, workspaces. One command, offline, zero deps.
4. `npx lockdies --demo` — real demo output screenshot. Verdict is binary, every
   finding ships its fix.
5. Honest limits: direct deps only, binary bun.lockb unverifiable, prereleases skipped.
   Repo + agent skill link. Show me your verdict card 👇

## Reddit draft (r/javascript, check self-promo rules first)
Title: `I built lockdies: catches the staged package.json / unstaged lockfile trap before CI dies at npm ci`
Body: same story as HN, shorter; lead with the demo output; ask which manager/monorepo
setup breaks it; no star-begging.

## Success bar / kill criteria
- 48h: if Show HN + X produce <20 stars and zero "it caught X in my repo" replies,
  the wedge is weaker than judged — fix distribution (agent-skill directories, awesome
  lists PRs) once, then park it and move to the next daily project. Do not drip-post.
- Any false-positive report is P0: reproduce, add fixture, ship fix same day, thank reporter publicly.
