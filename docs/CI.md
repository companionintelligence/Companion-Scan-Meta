# Running CI for this repo

Automatic workflow triggers in this repository are **gated**, apart from the
spec check: pushing does not start any other GitHub-hosted run any more. Checks
run on local hardware, and the other workflows are started deliberately.

`spec-check.yml` runs on every pull request, on pushes to `main`, and by hand
(`gh workflow run spec-check.yml --ref <branch>`). It costs nothing: the
repository is public, and its job runs on `ubuntu-24.04`, a standard
GitHub-hosted runner, which GitHub does not bill for public repositories.

Why: GitHub Actions was costing the org $563/month, almost all of it hosted
compute for checks that run just as well on hardware we already own.

Starting a gated workflow needs the [`gh` CLI](https://cli.github.com) and push
access. `--ref` matters - the workflow file is read from that branch, so a
workflow that only exists on your feature branch must be dispatched against it.

Full cross-repo runbook: `CI-Local-CICD/RUNBOOK.md` (regenerate with
`ci-local docs`). This file is generated - do not hand-edit.

---

Default branch: `main`

### Test locally

```bash
ci-local run --repo Companion-Scan-Meta
```

### Spec checks

From `.agent-configs/specs.toml`. Run only these with `ci-local run --repo Companion-Scan-Meta --only spec`. A required check fails the run; an advisory one is reported as a warning.

- `spec:capture` (advisory): `agentctl spec verify --only capture`
- `spec:localscan` (advisory): `agentctl spec verify --only localscan`

### Run a check workflow on GitHub

**CI** — `ci.yml`

```bash
gh workflow run ci.yml --repo companionintelligence/CI-WebXR-Scan-Meta --ref main
```

### Still automatic

These run without being asked - no action needed:

- `spec-check.yml` on pull_request, push
