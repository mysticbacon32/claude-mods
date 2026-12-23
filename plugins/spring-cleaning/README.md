# spring-cleaning

A Claude Code skill that checks your Claude setup and project folders for clutter and drift. It shows what each finding costs in tokens and storage, then fixes only the items you pick. Every delete can be undone for 30 days.

## What it checks

You can run all seven areas or choose some of them.

| Area | What it flags |
| --- | --- |
| **Skills and plugins** | Where each skill lives and whether it's on; 14/30/60-day usage from your session history; hooks; skills that tell Claude to load them on every task; duplicates; tools that may not run on your system; skills and plugins unused for 60 days (a plugin's tools, agents and commands count as use) |
| **Leftover files** | Folders left behind by removed plugins, old backups and test output, empty folders, and holding-folder items past their 30 days |
| **Uncommitted and unpushed git work** | Changed and new files in every git repo under your project folders, and commits not yet pushed to GitHub (a project with no GitHub copy never counts as unpushed) |
| **Notes drift** | Memory notes and CLAUDE.md files that point to missing paths, missing notes or removed plugins, status notes that haven't changed in 30+ days, and project `STATUS.md` files that haven't changed in 30+ days (with how many commits the project has had since) |
| **Settings files** | Plugins installed but switched off, plugin sources nothing uses, and one-off permission approvals |
| **Old sessions** | Sessions untouched for 30+ days that could be archived |
| **Scratch and transcript clutter** | Old scratch folders, large files, and how much space transcripts use (measured, never deleted) |

## How a run goes

1. **Choose.** A full run, or pick areas.
2. **Gather.** A read-only script collects the facts.
3. **Look closer.** Claude reads the actual files and drops false alarms.
4. **Savings page.** A private claude.ai artifact lists every finding with its estimated tokens per session and per month, plus exact storage. It's updated at the same link each run.
5. **You pick.** Reply with numbers: "do 1, 3, 5" or "all safe ones".
6. **Fix and confirm.** Claude does only those and checks each one worked. Deletes and commits are confirmed once more first.
7. **Log.** Every run is written to a change log, with the steps to undo each change.

Each finding is labeled **safe** (easy to undo), **careful** (a delete or a commit), or **you** (an account change only you can make in the Claude app).

## Safety

- Nothing changes until you pick.
- Deletes move to a holding folder (`~/.claude/spring-cleaning/holding/<date>/`) for 30 days. To undo, say "undo item 3 from the last spring cleaning".
- Commits are never pushed. A commit is undone with a new commit that reverses it, never by rewriting history.
- Session transcripts are never deleted, because usage counts and conversation search rely on them.
- Sessions are archived, never deleted.

## Optional schedule

After the first run, it offers to run every 3 months (9 AM on the 1st of January, April, July and October) as a desktop app scheduled task. Scheduled runs are report-only: they update the savings page and the log, change nothing, and send you a summary. To act on one, run the skill and say "fix from the last report".

## Install

**As a plugin**, from this marketplace:

```
claude plugin install spring-cleaning --marketplace mysticbacon32/claude-mods
```

The desktop app's Plugins settings page doesn't list this marketplace's skills and mods, so install from a terminal with the command above, then start a new session. To get a newer version later, run `claude plugin marketplace update claude-mods` first, since your computer keeps its own copy of the marketplace and doesn't refresh it on its own.

**As a plain skill:** copy `skills/spring-cleaning/` into `~/.claude/skills/`.

The skill is switched off by default (`disable-model-invocation: true`), so it costs nothing until you run it. As a plain skill, run it with `/spring-cleaning`. As a plugin, skills are named after their plugin, so look for `spring-cleaning` in the `/` menu.

## First run

It asks two questions and saves the answers to `~/.claude/spring-cleaning/config.json`:

```json
{ "projectRoots": ["~/Projects"], "logFile": "~/.claude/spring-cleaning/spring-cleaning-log.md", "ignorePaths": ["Dead Projects"] }
```

- `projectRoots`: the folders that hold your projects. Subfolders are scanned up to a few levels deep.
- `logFile`: where the change log lives. A folder you back up is a good choice.
- `ignorePaths` (optional): folders to skip everywhere, such as an archive of shelved projects. A plain name matches any folder with that name; a path like `~/Archive` matches that folder and everything inside it.

## Requirements

- Claude Code with Node.js on your path.
- `git` for the git check.
- Built and tested on Windows. The scripts use cross-platform paths, but the macOS and Linux paths for desktop-app plugins aren't confirmed yet. If those can't be found, the report lists them under "Couldn't check".

## About the numbers

- **Token figures are estimates:** text length ÷ 4 characters per token. They show what gets loaded into each session, not what you're billed. Prompt caching makes the billed effect smaller.
- **Monthly figures** multiply the per-session cost by your real session count over the last 30 days.
- **Storage figures are exact** file sizes.
- **Some findings are about risk or accuracy,** not cost: uncommitted work, notes that no longer match, and hooks that start extra Claude calls. The page shows these without a number.

## Known limits

- **Plugins you can't switch off:** some account plugins load in sessions but aren't listed on the Plugins page ([known bug](https://github.com/anthropics/claude-code/issues/95157)). They're reported as information only and left out of the savings. The list is `hiddenPlugins` in `CONFIG`; delete an entry once its bug is fixed.

## Files

| File | Job |
| --- | --- |
| `SKILL.md` | The instructions Claude follows |
| `gather.js` | Read-only fact collector; cutoffs live in `CONFIG` at the top |
| `render.js` + `template.html` | Build the savings page |
| `hold.js` | Moves deletes into the holding folder, restores them, and purges old holding folders |

## License

[MIT](LICENSE)
