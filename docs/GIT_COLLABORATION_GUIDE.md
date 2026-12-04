# Git & GitHub Collaboration Guide (Plain-Language Edition)

Working cleanly with Git and GitHub makes open-source projects reliable, easy to review, and safe to evolve—even when multiple humans and AI agents contribute to the same codebase. Here is how the four core building blocks work in simple language.

---

## 1. Commits — *Saved Snapshots of Meaningful Work*

**What it is:** A commit is a permanent, timestamped snapshot of a specific set of file changes along with a short message explaining *why* you made them.

**Think of it like:** Saving a named milestone in a research manuscript (*"Reconcile grid queue figures across PJM and ENTSO-E"*) instead of hitting Save every time you fix a single typo.

**Good vs. noisy commits:**
- **Good:** `feat(ui): add 3-theme Kestrel tokens and Cmd+K command palette` — one complete, tested unit of value.
- **Noisy:** 12 separate commits saying `fix`, `wip`, `try again`, `update css`.

**Rule of thumb:** Each commit should leave the project building cleanly and represent one logical idea.

---

## 2. Branches — *Safe Parallel Workspaces*

**What it is:** A branch is an independent timeline of commits copied from `main` (the stable, working version of the project). Changes on a branch do not affect `main` until they are reviewed and merged.

**Think of it like:** Making a private working draft of a chapter so you can reorganize sections and test new diagrams without risking the published edition.

**Naming conventions used in `/council`:**
- `feat/<short-topic>` — new feature or enhancement (e.g., `feat/swiss-ui-redesign-and-docs`)
- `fix/<short-topic>` — bug fix (e.g., `fix/citation-jump-scroll`)
- `docs/<short-topic>` — documentation or guide updates (e.g., `docs/architecture-guide`)

```bash
# Create and switch to a new branch from main
git checkout main
git pull
git checkout -b feat/your-change
```

---

## 3. Issues — *Structured Proposals, Bugs & Discussions*

**What it is:** A GitHub Issue is a public task card used to report a bug, propose a feature, or discuss an architectural tradeoff *before* writing code.

**Think of it like:** A research agenda item on a lab whiteboard—everyone agrees on the problem and acceptance criteria before investing hours building a solution.

**What makes a great Issue:**
- **For a bug:** What you expected, what actually happened, steps to reproduce, and any console error.
- **For a feature:** The user problem it solves, why existing tools don't cover it, and what "done" looks like.

---

## 4. Pull Requests (PRs) — *Review & Merge Requests*

**What it is:** A Pull Request asks maintainers to review the commits on your branch and merge them into `main`. GitHub displays an exact line-by-line diff so reviewers can inspect changes, leave inline comments, and verify tests pass.

**Think of it like:** Peer review before publishing—a second pair of eyes catches edge cases, visual regressions, or unclear naming before the change becomes permanent.

**A clean Pull Request checklist:**
1. Keep the PR focused on one goal (don't bundle unrelated refactors into a bug fix).
2. Write a concise summary explaining **what changed**, **why**, and **how you verified it** (`npm run lint`, `npm run build`, visual checks).
3. Link any related Issue (e.g., `Closes #14`) so GitHub closes it automatically when merged.
4. Once approved, merge into `main` and delete the temporary feature branch to keep the repository tidy.
