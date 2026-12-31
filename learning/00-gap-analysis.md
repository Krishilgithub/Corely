# Gap analysis with parallel agents

## What we built
`docs/gap-analysis/`: UI, feature and implementation gap files with file:line evidence, 174 graded requirements, and an interactive report.

## Decisions
- **Split by area, not by file type.** Five read-only auditors (connectors, AI features, enterprise/security, dashboard UI, specs), then a sixth that graded every requirement against the code. Each wrote structured JSON so the results could be merged by script.
- **Merge duplicates explicitly.** The same defect showed up from several angles (e.g. "every role can read every source" was reported by three auditors). A merge map kept one primary gap and listed the absorbed IDs.
- **Re-check criticals by hand.** Every critical security finding was re-read in the code before it went in the report.

## Gotchas
- Docs drift fast: `docs/md/CLAUDE.md` described behaviour (retries, purge of deleted items) that only one connector actually had. Trust code over docs, and say so in the report.
- The project's own earlier audits (`docs/corely-*.html`) and an agreed scope from 2026-10-21 existed. Read them first; they changed the verdict (target customer, autonomous agents out of scope).

## How to test it
Re-run the audit scripts against a new commit and diff the JSON. The gap IDs (CON-*, AI-*, ENT-*, UI-*) are stable references used across commits and PRs.

## Still open
The scope question (large enterprises vs 50–1,000 employees; whether Noviant takes actions in other tools) was decided by the owner on 2026-11-29: build everything, including actions.
