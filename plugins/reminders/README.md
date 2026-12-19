# reminders

A Claude Code mod that adds a Reminders pane: one list of questions and to-dos shared by every session. Save a thought mid-task without interrupting Claude, then come back to it when you're ready. **Ask now** answers each question in its own session, so your answers collect in one folder.

## Adding a reminder

There are three ways, and none of them interrupts Claude while it works:

| Way | How |
| --- | --- |
| **The pane** | Pick **Ask Claude** or **To-do**, type the reminder, and press Enter. For a note on why it came up, press Shift+Enter and type it on the second line. Your words are saved exactly as typed. |
| **`/remind`** | `/remind what is a lint rule?` saves a question. `/remind todo buy strings` saves a to-do. Add `\| why` for a note: `/remind check the proof, not the diff \| from a talk on code review`. A command typed while Claude is working waits until it finishes, so use the pane when Claude is busy. |
| **Ask Claude** | Say "remind me to…" and Claude adds it with clear wording, keeping your original words beside it. Claude can also park a follow-up it suggested so it doesn't get buried in the chat, and tells you in one line when it does. |

Each reminder records the folder it was added in and when. The pane keeps the cards to the reminder itself, but Ask now passes those details to Claude, so the question still makes sense later.

## The pane

Open it with the amber **☰ Ask Claude (2)   From Claude (1)   To-dos (3)** button just above the prompt box, which shows what's open in each section. It appears once a session has started; the desktop app's new-session page shows nothing from mods. Or type `/reminders`. Either way it opens only the pane, so your list never lands in the chat or in Claude's context. In the desktop app, `/remind` and `/reminders` don't appear in the `/` menu, but they run when you type the full name and press Enter.

- **Three sections:** Questions for Claude, By Claude (anything Claude added), and To-dos. Each section shows its count. Press a section's heading to fold it away (▸) or open it again (▾).
- **Unsaved work** (when `projectFolders` is set): one card for each watched git project with changes not yet committed, commits not yet pushed to GitHub, or both. Each card names the project, how many commits wait to be pushed, the latest session in that folder (most likely where the work was done) and the folder's path, so you know where to go. A project with no GitHub copy never counts as unpushed. It checks when a session starts, after each of Claude's turns, and every two minutes, and a card clears itself once the work is committed and pushed. The band adds an **Unsaved work (#)** count.
- **Actions on every card,** spread evenly across the bottom of the card: ↗ **Ask now** (questions only), ✎ **Edit**, ✓ **Done** and 🗑 **Delete**. Edit opens the reminder in a box with the why on the second line; press Enter to save. Finished items fold into a **Done** section, where you can reopen them.
- **No nudges.** Nothing pops up or counts down. Your reminders wait until you open the pane.
- **Two looks** from the dropdown at the top: **Espresso** (warm brown cards) and **Terminal** (near-black with amber). Your pick follows you to every session.

## Ask now

Pressing **Ask now** puts a request in your prompt box to start a new session in your reminders folder, with the question, your why note, and a short note of where and when you added it. The pane stays open. Click send in the prompt box, and Claude starts that session as its own row in the sidebar, not nested under the session you pressed Ask now in. If you save the reminders folder as an environment in the app, Claude starts the session with it, so answered reminders collect in that environment's sidebar section. Anything you had already typed stays, with the request added after it.

Why you send it yourself: the app doesn't let a mod start a session, or let Claude start one in another folder on a turn a mod began. A request you send yourself can. (Pressing Enter right after doesn't work, because the keyboard stays in the pane, so click send instead.)

The first time, the mod writes a `CLAUDE.md` into that folder telling each answering session how to work. It asks the session to read loose wording generously, say back how it understood the question, and save a short summary to `answers/` when done. An existing `CLAUDE.md` is never overwritten, so you can edit yours freely.

Starting a new session needs the Claude desktop app. Elsewhere, Claude answers the request in the session you're in.

## Settings

| Setting | What it does |
| --- | --- |
| `projectFolders` | Git project folders to watch for uncommitted work, separated by semicolons. Leave it empty to hide the Unsaved work group. |
| `remindersFolder` | Where Ask now opens each question's session. Leave it empty for a `Claude Reminders` folder in your home folder. |

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install reminders --marketplace mysticbacon32/claude-mods
```

From a shell, with your reminders folder set in the same step:

```
claude plugin install reminders --marketplace mysticbacon32/claude-mods --config remindersFolder="C:/Users/you/Documents/Reminders"
```

The desktop app's Plugins settings page doesn't list this marketplace's skills and mods, so install from a terminal with the command above, then start a new session. To get a newer version later, run `claude plugin marketplace update claude-mods` first, since your computer keeps its own copy of the marketplace and doesn't refresh it on its own.

## Where things are kept

- **The list:** in the mod's own store under your Claude configuration folder, shared by every session on your computer. Claude only reads a reminder when you press Ask now, so the list uses no tokens otherwise.
- **The add-reminder tool:** each session lists it by name only, and loads the rest when it's used.
- **Answers:** in your reminders folder, one session and one `answers/` file per question.

## Requirements

- Claude Code with mods turned on. Built and tested with version 2.1.334.
- The Claude desktop app for Ask now to open new sessions.
- Built and tested on Windows.

## Files

| File | Job |
| --- | --- |
| `hooks/register.tsx` | The pane, the ☰ Reminders button, `/remind` and `/reminders` commands, Claude's add-reminder tool, and Ask now |
| `hooks/guide.ts` | The `CLAUDE.md` written into the reminders folder |
| `types/index.d.ts` | The reminder's shape and the pane's saved values |
| `tests/pane.test.tsx` | Tests for every reminder kind, both widths, each action, the two looks and the folder setting |

Run the tests with `claude plugin test` from this folder.

## License

[MIT](LICENSE)
