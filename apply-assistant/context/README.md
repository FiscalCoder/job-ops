# Project context

This folder is the shared memory of this fork. It holds what the code alone doesn't tell you: what runs where, the owner's standing rules, decisions and their reasons, lessons learned the hard way, and what is still open.

It's written for anyone who picks up the work: another LLM session, self-heal's Claude (it sees this folder at `/base/apply-assistant/context/`), or a person. Read this page, then the file for your task.

| File | Read it when |
|---|---|
| [01-system-map.md](01-system-map.md) | You need to know what runs where, how a job goes from found to applied, where data lives, how deploys and timers work |
| [02-rules.md](02-rules.md) | Always, before changing anything: the owner's standing rules for working on this repo and for what the applier may and may not do |
| [03-unattended-applying.md](03-unattended-applying.md) | You touch auto-apply, the extension's unattended mode, self-heal, keeper, post-application steps or Claude pacing |
| [04-job-pipeline.md](04-job-pipeline.md) | You touch Job Ops: sources, scoring, the daily search, tailoring, boards, Gmail |
| [05-lessons.md](05-lessons.md) | You debug something: pitfalls already hit, with their causes |
| [06-history.md](06-history.md) | You wonder why something is the way it is: dated decisions |
| [07-open-items.md](07-open-items.md) | You plan what to do next: known gaps and pending work |

## Keeping it true

- **The repo is public** (a GitHub fork). Nothing personal goes here: no names, contact details, answers, salary, education, resume text, scoring-prompt text, private notes, other users' details, tokens or passwords. Company names are allowed (the owner's call, 2026-12-18). Personal facts live only in the private answer bank and the owner's private notes.
- Add what you learn that the next person would need, in the file it belongs to, with a date. Correct what turns out wrong instead of adding a contradiction.
- Code facts (file, function, constant) can go stale: check the code before relying on one.
- Changes to `apply-assistant/**/*.md` start no deploy (see `.github/workflows/`).
- Other places that are also context: `apply-assistant/self-heal/README.md`, `apply-assistant/auto-apply/README.md`, `apply-assistant/KEPT_FIXES.md` (fixes that must keep their tests), `apply-assistant/SELF_HEAL_LOG.md` (what self-heal changed), and the plans at the repo root (`AUTO_APPLY_RESEARCH.md`, `PHASE1_GREENHOUSE_PLAN.md`, `AUTOPILOT_PLAN.md`, `APPLY_TRACE_AND_KIT_PLAN.md`, `ALTERNATIVES_EVALUATION.md`, `CREDIT_AND_REMOTE_STRATEGY.md`). Self-heal's private issue and decision lists (`ISSUES.md`, `DECISIONS.md`) stay on the server, because they quote real applications.
