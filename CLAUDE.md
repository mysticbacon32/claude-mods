# claude-mods

Personal Claude Code add-ons, published as a plugin marketplace from this repo's `main` branch. **The repo is public:** never commit personal details, local paths with a user name, or anything about an employer.

| Plugin | What it is |
|---|---|
| `plugins/reminders` | A mod: the Reminders pane, `/remind`, and Ask now. Its README lists what each file does. |
| `plugins/spring-cleaning` | A skill: finds clutter in a Claude setup and fixes only what the user picks. |

## Checks

```
claude plugin test          # run from plugins/reminders
claude plugin validate .    # run from the repo root
node --check <file.js>      # for the spring-cleaning scripts, which have no tests
```

Before calling work done, run the ones that apply and show the output. The tests don't show how the pane looks in the desktop app, so say when that wasn't checked.

## Changing a plugin

- **Bump `version` in its `.claude-plugin/plugin.json`.** Without a new number, installed copies don't update.
- Update that plugin's `README.md` when behavior changes.
- `hooks/guide.ts` is the `CLAUDE.md` the reminders mod writes into a new reminders folder. It never overwrites an existing one, so a change there reaches only new folders.
- Check the mod API against the type files Claude Code writes to `.claude-plugin/types/` (git-ignored), not from memory.

## Getting an update onto the owner's laptop

Merge to `main` first. Then, for each plugin:

- **reminders** is installed from the marketplace: `claude plugin marketplace update claude-mods`, then `claude plugin update reminders@claude-mods`, then start a new session.
- **spring-cleaning** is used as a plain skill: copy `plugins/spring-cleaning/skills/spring-cleaning/` to `~/.claude/skills/spring-cleaning/`. If the laptop copy was edited directly, bring those changes into the repo first.

## How to work here

- Work on a branch (`claude/<topic>` in a cloud session) and open a pull request. Never merge to `main` unless the owner asks.
- For a new feature, build a small rough version the owner can try before the real one.
- American spelling and plain English. Always say what wasn't checked.
