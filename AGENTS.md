# AGENTS.md

Instructions for any AI coding agent working in this repo (Claude Code, Codex, or another).
`README.md` explains what the app is and how it works. Read it before changing anything.
This file covers how to work here.

## Models and effort

Use the model that fits the task, whatever agent or vendor it comes from. Brand loyalty
isn't a reason to pick one.

- **Small, well-defined work** (searching the code, renaming, copy edits, one-line fixes,
  summarizing a log): a fast, cheap model.
- **Ordinary feature work and bug fixes**: a mid-tier or frontier model.
- **Hard problems** (Durable Object concurrency, the protobuf reader, map geometry and label
  placement, anything touching production behavior or security): the strongest model available.

Set the reasoning effort to match the job: low for mechanical work, higher as the problem gets
harder or a mistake gets costlier.

### Subagents

The main session plans, decides and checks the work, so it should run on a strong model.
Subagents do bounded pieces of the work and can usually run on something cheaper.

- You may start subagents without being asked when a piece of work is self-contained: a broad
  search of the code, a review of a finished diff, a change with a clear spec, research on the web.
- Don't split work that needs shared context, such as one change that spans the Worker, the
  app and the README. Do it in the main session.
- When you start a subagent, set its model and effort explicitly instead of inheriting yours.
  Pick them for that piece of work using the tiers above. This file gives you permission to
  choose a stronger or a weaker model than your own.
- Give each subagent a clear brief: the goal, what to return, where to look, and what not to touch.
- Check what a subagent returns before you act on it, and say in one line which model and
  effort it ran on.

If you can't choose (the tool doesn't let you, or the right model is from another vendor you
can't reach), carry on with what you have, and tell the user what you would have used.

## Ground rules

- **Never merge to `main`.** Merging deploys to production. Stop at a pull request and wait
  for the user's go-ahead.
- **Install nothing outside the project folder.** Node (via Homebrew) is the one exception.
  No global npm packages, Docker or other system tools. Keep npm's cache in `.npm-cache/`.
- **Never print the WMATA key** or any other secret. Check that `.dev.vars` or `WMATA_KEY`
  is set without showing its value.
- Prefer testing against live data (with a key in `.dev.vars`) over mock data.

## Workflow

- Branch off `main`. One change per pull request.
- Before you open or update a PR, run `npm run check` (lint, tests, build), the same checks CI runs.
- Commit messages follow Conventional Commits with a scope where one fits:
  `feat(frontend): …`, `fix(worker): …`, `docs(readme): …`, `test(worker): …`.
- When a change affects what the app does or how it works, update `README.md` in the same PR.
  Match its style: short, plain sentences.
- The map data in `src/lib/system-map.ts`, `src/lib/system-backdrop.ts` and
  `src/lib/streets/` is generated. Don't edit it by hand. Change `scripts/system-map/` and run
  `python3 scripts/system-map/build.py`.

## Layout

| Path | What's there |
|---|---|
| `src/` | React 19 + TypeScript app (Vite) |
| `worker/index.ts` | Cloudflare Worker: `/api/wmata/*` and the `WmataCache` Durable Object |
| `public/_headers` | Security and cache headers |
| `scripts/system-map/` | Python build for the map data |
| `.github/workflows/ci.yml` | CI: checks on PRs, deploy on `main` |
