# Contributing to allo-scrapper

Thanks for helping out! This guide explains how a change goes from idea to merged pull request. It applies to everyone, human or AI agent.

New to the project? Start with the [README](./README.md) to get the stack running locally.

## Workflow at a glance

1. **Issue** — find or open a GitHub issue describing the change.
2. **Branch** — create a dedicated branch from `develop`.
3. **Red** — write a failing test first, and commit it.
4. **Green** — write the minimal code that makes it pass.
5. **Docs** — update the README or the relevant page in `docs/` if behavior or the API changed.
6. **Commit** — keep commits atomic and follow Conventional Commits.
7. **Pull request** — open a PR against `develop` and wait for review.

## Start with an issue

Every pull request must be linked to an issue. Search the existing ones first; if none fits, open one with the matching label:

```bash
gh issue create --title "feat: description" --body "Details..." --label enhancement
gh issue create --title "fix: description" --body "Details..." --label bug
gh issue create --title "docs: description" --body "Details..." --label documentation
```

## Name your branch

```
main         ← Production releases
  └─ develop ← Integration branch
       └─ feat/*  ← Feature branches
       └─ fix/*   ← Bug fix branches
       └─ docs/*  ← Documentation
```

Always branch from `develop`, never from `main` or from another feature branch. Use the pattern `<type>/<issue-number>-<short-description>`:

```
feat/259-add-theater-modal
fix/42-fix-parser-bug
docs/266-update-readme
```

## Write commit messages

We use [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<scope>): <description>

[optional body]

refs #<issue>
```

- **Types:** `feat`, `fix`, `docs`, `test`, `chore`, `refactor`, `style`, `perf`, `ci`, `build`
- **Scopes:** `scraper`, `api`, `db`, `parser`, `client`, `docker`, `observability`

For example:

```
feat(scraper): add new theater parser strategy

Implements IScraperStrategy for Gaumont theaters.
Supports HTML and JSON-LD parsing.

refs #310
```

The same format applies to your **PR title**: whichever merge method is used, the PR title becomes the commit subject on `develop`.

### Keep commits atomic

Each commit is one logical, self-contained change: it has a single purpose, passes the tests on its own, and can be reviewed in isolation.

Good:

```
test(parser): add test for theater with no movies
feat(parser): handle theaters with no movies showing
docs: document empty theater behavior
```

Bad:

```
feat: add new scraper features and fix bugs and update docs   # too broad
wip: working on parser                                         # work in progress
fix: fix parser bug and update dependencies                    # unrelated changes mixed
```

Split into separate commits when you are adding tests vs implementing, fixing unrelated bugs, updating documentation, changing dependencies, or refactoring vs adding functionality.

## Before you push

A `pre-push` Git hook runs most of the checks for you and **blocks the push if any of them fails**. It is installed automatically by `npm install` (through husky's `prepare` script). The checks, in order:

1. Build the shared protocol package: `npm run build --workspace=allo-scrapper-scraper-protocol`. The server and scraper type-checks need its compiled `dist/`, which is not committed.
2. Type-check the server and the scraper (`cd server && npx tsc --noEmit`, same in `scraper/`).
3. Run the server tests (`npm run test:run`) and the coverage check (`npm run test:coverage`), both in `server/`.
4. Run the scraper tests with their coverage check (`npm run test:coverage` in `scraper/`).

The hook does **not check the client**. CI runs the client type-check and lint, but neither the hook nor CI runs the client tests. If you changed anything in `client/`, run `cd client && npx tsc -b`, `npm run lint --workspace=client` (a warning fails it too) and `npm run test:run --workspace=client` yourself before pushing.

In a real emergency you can skip the hook with `git push --no-verify`. CI re-runs every check of the hook (plus the client type-check, the client lint and the scraper-protocol coverage), so a skipped check still fails the PR.

## Open a pull request

Push your branch and open the PR against `develop`, mentioning the issue it closes:

```bash
git push -u origin feat/310-gaumont-strategy
gh pr create --title "feat(scraper): add Gaumont parser strategy" --body "## Summary
- Added GaumontScraperStrategy
- Supports pagination
- Closes #310"
```

Before asking for review, check that:

- [ ] The checks in [Before you push](#before-you-push) pass
- [ ] Code coverage is maintained
- [ ] Commits follow Conventional Commits
- [ ] The PR title follows Conventional Commits (it becomes the commit subject on `develop`)
- [ ] Documentation is updated
- [ ] Release PRs (`develop`→`main`) only: a version label is added (`patch`, `minor`, or `major`)
- [ ] Release PRs only: the description lists the new or changed env vars and the compose changes since the last release, or says there are none (see [Releases and versioning](#releases-and-versioning))
- [ ] Release PRs only: `newTag` in `deploy/k8s/kustomization.yaml` is the version this release will get, and the compose changes are mirrored in `deploy/k8s/`
- [ ] Any PR changing a service in `docker-compose.yaml` (image, env var, command, volume): the same change is made in `deploy/k8s/`

Fill in the PR template: summary, related issue, type of change and checklist.

During review:

1. Make sure the CI checks pass, then request a review.
2. Address feedback with **new commits** rather than force-pushing, so reviewers can see what changed.
3. If the branch is meant for a merge commit (see below), fold those fixups into the commits they belong to once the review is done. Otherwise the PR is squashed and they disappear anyway.

## Merge your PR

Two merge methods are allowed into `develop`:

- **Squash** small PRs, and any PR whose commits are noise (wip, fixups).
- Use a **merge commit** for a feature branch whose commits are atomic and meaningful, for example one per sub-issue. Keeping them lets `git bisect`, `git blame` and partial reverts work at that granularity. Such a branch must contain only clean Conventional Commits; if it doesn't, squash it.

## Multi-part work

When a piece of work is split into sub-issues that depend on each other, **don't stack pull requests** (one PR targeting another PR's branch): every merge then needs a manual retarget, and every fix a rebase cascade. Instead:

1. Create one feature branch for the parent issue: `feat/<parent#>-<desc>`.
2. Make one commit (or a few) per sub-issue, referencing it with `Refs #<sub#>`.
3. Open a single PR to `develop` that closes the parent and every sub-issue, and merge it with a merge commit.

Sub-issues that are independent of each other get their own branch and PR off `develop`, as usual.

## Releases and versioning

Releases happen by merging a **release PR** from `develop` into `main`. On that merge, CI bumps the version, tags it, updates `CHANGELOG.md` and builds the Docker images. Once the images are published, it moves the `stable` git tag and publishes the GitHub release. `main` is then merged back into `develop` automatically.

The bump type comes from the release PR only:

1. its `major`, `minor` or `patch` label, if present;
2. otherwise its title: `BREAKING CHANGE:` or `[major]` → major, `feat:` → minor, `fix:` → patch;
3. otherwise patch.

Release PRs are titled `chore(release): …`, which matches no rule, so **always label them**. Labels on PRs into `develop` have no effect on the version.

A release reaches production as a new image, which Watchtower swaps in while keeping each container's config. Compose changes don't follow on their own: the operator installs them with `scripts/deploy-update.sh <tag>` (see [`deploy/README.md`](./deploy/README.md#update-to-a-new-release)). So every release PR description lists, under a **Deployment changes** heading:

- the env vars added, removed or whose default changed, and whether production must set them in `.env`;
- the other changes to `docker-compose.yaml` and `deploy/docker-compose.prod.yml`.

Find them with `git diff <last-release>..develop -- docker-compose.yaml deploy/ .env.example`, where `<last-release>` is the last **published** GitHub release, not the last tag: a version whose images failed has a tag but was never released. Write "None" when the list is empty.

The Kubernetes template in [`deploy/k8s/`](./deploy/k8s/README.md) pins its image tag and has no `deploy-update.sh`: operators deploy a release by taking that release's `deploy/k8s/` and re-applying it. So the release PR also:

- sets both `newTag` values in `deploy/k8s/kustomization.yaml` to the version the release will get (the current version bumped by the PR's label, without the `v`: `4.11.0`);
- checks that every compose change listed under **Deployment changes** is mirrored in `deploy/k8s/` (`allo-scrapper.yaml`, `app.env.example`, `secrets.env.example`); `docker-compose.yaml` stays the source of truth. Run `bash .github/scripts/validate-k8s.sh` after editing.

### When the images of a release fail

The **Version Tag & Release** workflow is red and links to the Docker build. The version commit and its tag exist, but there is no GitHub release and the `stable` git tag has not moved.

- **Outage** (registry, npm, runner, build too long): open the red workflow run and choose **Re-run failed jobs**. It uses a build that succeeded in the meantime, waits for one in progress, or starts a new one, then publishes the release. Never choose **Re-run all jobs**: it creates one more version. Once a newer version is tagged, published or not, no build is started for the failed one: it could move the `stable` image tag back. Finish the newer version instead, and complete its notes as described below.
- **Real fault** (the code does not build, an image does not start): leave the failed version as it is. Run the **Sync main to develop** workflow by hand, so that `develop` has the failed version's number and changelog, then fix the fault on `develop` and open a new release PR. The new release gets the next version number, but its notes only cover the changes made since the failed version. Edit them by hand once they are published:
  - add the failed version's section of `CHANGELOG.md`;
  - correct **Upgrade Notes**: breaking changes and number of new migrations since the last published release (`git diff --name-only <last-release>..<new-tag> -- migrations/`);
  - make the **Full Changelog** link start from the last published release.

## Testing expectations

Server coverage is enforced per file, and the push is blocked below these thresholds:

| Metric | Minimum |
|---|---|
| Lines | 80% |
| Functions | 80% |
| Statements | 80% |
| Branches | 65% |

Where tests live:

- Unit tests sit next to the code they cover, as `*.test.ts`.
- Parser fixtures go in `scraper/tests/fixtures/`.
- End-to-end Playwright tests live in `e2e/` at the repository root (see below).

### E2E tests

The Playwright suite runs against its own Docker stack, built from your working tree. CI does not run it: run it yourself when you change a user workflow.

You need Docker with Compose 2.24.4 or later, the dependencies (`npm install --legacy-peer-deps`) and the browser (`npx playwright install chromium`).

```bash
npm run e2e:stack:up     # build, start from an empty database, seed
npm run e2e              # run the suite, as many times as you want
npm run e2e:stack:down   # remove the containers, the data, the images and the secrets
```

- **One spec:** `npm run e2e -- e2e/movie-search.spec.ts`. One test: add `-g "part of its name"`. `npm run e2e:headed` and `npm run e2e:ui` show the browser.
- **Report:** `npx playwright show-report` opens the HTML report, written to `playwright-report/`. Screenshots of the failures are in `test-results/`.
- **Server logs:** `npm run e2e:stack:logs -- ics-web`.
- **Port 3000 already in use** (by `npm run dev`, for example): run `export E2E_PORT=3300` first. The stack and the suite both read it.
- **Several git worktrees:** each checkout has its own stack. Give each one its own `E2E_PORT`, and run `npm run e2e:stack:down` before you delete a worktree.
- **After a code change:** run `npm run e2e:stack:up` again. It always starts from the same data and drops what the previous run left.

What the stack contains:

- the account `admin` / `admin`, and the highest rate limits the schema accepts. Production keeps its own values;
- the fixed theaters, movies, showtimes (today and the next 6 days) and scrape reports of `server/scripts/e2e-seed.ts`. A spec that needs other data adds it there. The seed refuses any database whose name does not end with `_e2e`;
- a scraper with no internet access: it takes the scrape jobs, and they fail without reaching the source site. No scheduled scrape runs.

## Code style

- TypeScript strict mode everywhere. Prefer explicit types over `any`, and interfaces for object shapes.
- Functional components for React.
- Prefer named exports.
- The client is linted with ESLint (`npm run lint --workspace=client`).

Naming:

| What | Convention | Example |
|---|---|---|
| Server and scraper files | kebab-case | `cors-config.ts` |
| React component files | PascalCase | `FilterBar.tsx` |
| Functions and variables | camelCase | `parseTheaterPage()` |
| Classes, types, interfaces | PascalCase | `HttpClient`, `Theater` |
| Constants | UPPER_SNAKE_CASE | `MAX_RETRY_COUNT` |

Comments explain **why**, not what: document complex business logic and public functions (JSDoc), and skip the obvious.

## Documentation

Update the docs in the same PR as the change:

| When you… | Update |
|---|---|
| add or change an API endpoint | [API reference](./docs/reference/api/README.md) |
| add or change an environment variable | [Configuration guide](./docs/getting-started/configuration.md) |
| change the database schema | [Database reference](./docs/reference/database/README.md) |
| add a user-facing feature | [README](./README.md) |
| change how the app is deployed | [Deployment guides](./docs/guides/deployment/) |

Test every command before documenting it.

## Getting help

- Architecture and API docs live in [`docs/`](./docs/README.md).
- Search closed issues and PRs: the question may already be answered.
- Use issues for feature requests and bug reports.
- AI coding agents also read [`AGENTS.md`](./AGENTS.md), which covers agent-specific guidance.
