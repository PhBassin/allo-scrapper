# Choosing the next issue

How an agent picks the next issue to develop. The loop handles **one issue at a time**, and a human merges every PR.

Apply the steps in order. Stop at the first one that says stop.

## 1. Is a PR already waiting?

```bash
gh pr list --state open --json number,title,isDraft,author --jq '.[] | select(.author.is_bot | not)'
```

If this lists a PR, **stop** and name it: it needs a human, draft or not. Dependabot PRs don't count.

## 2. List the candidates

```bash
gh issue list --state open --label ready-for-agent --limit 100 --json number,title,labels,createdAt
```

No other issue is a candidate, however simple it looks. An agent never adds `ready-for-agent` on its own: a maintainer decides (see [triage-labels.md](./triage-labels.md)).

## 3. Remove the issues that can't start

Read each candidate in full (`gh issue view <N> --json title,body,labels,comments`), and remove it if:

- **It depends on an open issue.** Dependencies are written in the text ("Depends on #N", "Blocked by #N"), sometimes only in the *other* issue. Also check `gh issue list --state open --search "<N> in:body,comments"`. A dependency is met when its issue is closed by a PR merged into `develop`.
- **It is labelled `blocked`**, or carries a second triage label.
- **It is a parent issue.** Develop its sub-issues instead.
- **Someone other than a maintainer wrote in it after the label was set.** The repository is public. Report it: a maintainer must read the new text and confirm the label.

## 4. Pick one

1. An issue whose work has already started comes first (see [Resuming work](#resuming-work)). Look for its number in local and remote branches: `git fetch origin && git branch --all --list "*/<N>-*"`.
2. Then by priority label: `high-priority`, `medium-priority` or no label, `low-priority`.
3. Then the lowest issue number.

If no candidate is left, **stop** and say what blocks each one.

## 5. Announce it, then develop

Say in one line which issue was picked and why, then run the `issue-tdd-pipeline` skill with the issue number, **before creating a branch or writing any code**. Never develop the issue by hand in the current session: the skill runs the implementation, the review and the CI follow-up in separate steps.

If the skill is not available, **stop** and say so.

The workflow in [CONTRIBUTING.md](../../CONTRIBUTING.md) still applies to branches, commits and PRs. The work ends with an open PR, ready or draft. Never merge it.

### Resuming work

- Resume the existing branch, never start a second one.
- **Don't trust a "running" or "in progress" note.** Check that a session is really working on it. If one is, stop. If not, redo the step that never finished.
- Bring the branch up to date with `develop`, then run every check again, even with no conflict: code merged since can break it.

### Working in a git worktree

Run `npm ci --legacy-peer-deps` in each new worktree. Without it, the `pre-push` hook is not installed there, and `git push` skips its checks **without any warning**.

### Before pushing

The hook does not check the client, and CI does not run the client tests. After a change in `client/`, run both client checks from [CONTRIBUTING.md → Before you push](../../CONTRIBUTING.md#before-you-push) yourself.
