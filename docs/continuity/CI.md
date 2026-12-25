# Automated checks (CI)

`.github/workflows/ci.yml` runs on every pull request and push to `main`:
**Tests**, **A4 layout** and **Dependency security** (`npm audit`, high and
above). No secrets and no real data. To check a branch from the iPhone, open a
pull request.

## Proof that it fails (25 Dec 2026)

- Passing: run 51855078520 (commit 73e50ff).
- Deliberately failing test: run 51855279321 (commit 208e03b), "Tests" failed.
- Reverted in commit 743e975.

The layout and security jobs have not been made to fail on purpose.

## Recommended protection for `main` (not applied)

GitHub → Settings → Rules → Rulesets → new branch ruleset for `main`:

- Require a pull request before merging (0 approvals: you work alone).
- Require status checks: Tests, A4 layout, Dependency security; branch up to date.
- Block force pushes and branch deletion.

In Render, set auto-deploy to wait for the checks to pass, so a red commit is
never deployed.
