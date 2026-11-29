# Corely Learning Log

What we learned while building Corely, written down so the next person (or agent) doesn't relearn it.
Each file covers one piece of work: what was built, the decisions and why, what went wrong, and how to test it.
The overall product and system design lives in [`../DESIGN.md`](../DESIGN.md).

## How to write an entry

One file per area, named `NN-area.md` (NN = wave, e.g. `10-auth-sessions.md`). Use these headings:

1. **What we built:** a few lines, linking to the main files.
2. **Decisions:** each choice, the alternatives considered and why this one won.
3. **Gotchas:** anything that surprised us or broke, and the fix.
4. **How to test it:** commands, seed data, what to click.
5. **Still open:** what's left and what it depends on (often a key, an account or a decision from the owner).

## Entries

| File | Topic |
|---|---|
| [00-gap-analysis.md](00-gap-analysis.md) | Auditing Corely against its goals with parallel agents |
| [01-ui-build.md](01-ui-build.md) | Completing the dashboard UI honestly, the shared UI foundation |
| [02-mobile-from-vyapar.md](02-mobile-from-vyapar.md) | Phone experience, patterns taken from the Vyapar app |
| [03-supabase-rls.md](03-supabase-rls.md) | Turning on Row Level Security in production |

Later waves add their own entries below as they land.
