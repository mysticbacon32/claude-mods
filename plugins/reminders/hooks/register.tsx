import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Dirty, Kind, Reminder, Source } from '../types'
import { GUIDE } from './guide'

const PANE = 'reminders'
const TITLE = 'Reminders'
const STORE_KEY = 'items'

// Where Ask now opens each question's own session. The `remindersFolder`
// setting wins; left empty, it is a "Claude Reminders" folder in your home.
let remindersDir = ''
let configuredDir = ''

// Session-only values the pane draws from. The list itself lives in $.store,
// which every session shares; `rev` is bumped after each write to redraw.
const rev = atom({ plugin: 'reminders', key: 'rev' } as const, 0)
const kind = atom({ plugin: 'reminders', key: 'kind' } as const, 'ask' as Kind)
const draftText = atom({ plugin: 'reminders', key: 'draftText' } as const, '')
const form = atom({ plugin: 'reminders', key: 'form' } as const, 0)
const showDone = atom({ plugin: 'reminders', key: 'showDone' } as const, false)
const editing = atom({ plugin: 'reminders', key: 'editing' } as const, '')
const folded = atom({ plugin: 'reminders', key: 'folded' } as const, [] as string[])
const uncommitted = atom({ plugin: 'reminders', key: 'uncommitted' } as const, [] as Dirty[])

type Ctx = { cwd: string; transcript?: string }

function folderName(cwd: string): string {
  const parts = cwd.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? cwd
}

function newId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
}

function shortDate(iso: string): string {
  const d = new Date(iso)
  const month = d.toLocaleString('en-US', { month: 'short' })
  const time = d.toLocaleString('en-US', { hour: 'numeric', minute: '2-digit' })
  return `${month} ${d.getDate()}, ${time}`
}

// The espresso palette from the design.
type Look = 'espresso' | 'terminal'

const LOOK_ORDER: Look[] = ['espresso', 'terminal']

type Palette = {
  name: string
  card: string
  /** The band behind a card's actions. */
  bar: string
  border: string
  accent: string
  title: string
  why: string
  meta: string
  /** Section headings; undefined follows the app's own text color. */
  heading?: string
  /** A thin outline around the whole pane; undefined draws none. */
  outline?: string
  mono: boolean
}

const LOOKS: Record<Look, Palette> = {
  espresso: {
    name: 'Espresso',
    card: '#33241c',
    bar: '#3f2d23',
    border: '#5c4234',
    accent: '#d07a4a',
    title: '#f3e6d0',
    why: '#e0cdb4',
    meta: '#bba68f',
    mono: false,
  },
  terminal: {
    name: 'Terminal',
    card: '#16181c',
    bar: '#22252b',
    border: '#3a3e46',
    accent: '#f2b632',
    title: '#f2f2f2',
    why: '#cfcfcf',
    meta: '#a8adb6',
    heading: '#f2b632',
    outline: '#3a3e46',
    // Same typeface and size as Espresso; only the colors differ.
    mono: false,
  },
}

const APPEARANCE_KEY = 'appearance'

async function loadLook($: EngineInterface): Promise<Look> {
  const value = await $.store.get(APPEARANCE_KEY)
  // A look no longer offered, such as the retired Code Rain, falls back to Espresso.
  return value === 'terminal' ? value : 'espresso'
}

// Saved in the shared store, so the choice follows you to every session.
async function saveLook($: EngineInterface, look: Look) {
  await $.store.set(APPEARANCE_KEY, look)
  await update($, rev, n => (n ?? 0) + 1)
}

// Splits what was typed in the one box: line 1 is the reminder, the rest the Why.
function splitEntry(typed: string): { text: string; why: string } {
  // Each line ends in a newline; trim() drops a Windows carriage return too.
  const lines = typed.split('\n').map(l => l.trim())
  const first = lines.findIndex(l => l.length > 0)
  if (first < 0) return { text: '', why: '' }
  return {
    text: lines[first] ?? '',
    why: lines.slice(first + 1).filter(Boolean).join(' '),
  }
}

// Where this session runs; set at session.start.
let ctx: Ctx = { cwd: '' }

  async function loadItems($: EngineInterface): Promise<Reminder[]> {
    const value = await $.store.get(STORE_KEY)
    return Array.isArray(value) ? (value as Reminder[]) : []
  }

  // Read-modify-write with the store's version, so two sessions adding at the
  // same moment both land.
  async function changeItems($: EngineInterface, fn: (list: Reminder[]) => Reminder[]) {
    for (let tries = 0; tries < 5; tries++) {
      const held = await $.store.get(STORE_KEY, { isVersioned: true })
      const list = Array.isArray(held.value) ? (held.value as Reminder[]) : []
      try {
        await $.store.set(STORE_KEY, fn(list), { ifVersion: held.version })
        await update($, rev, n => (n ?? 0) + 1)
        return
      } catch {
        // Another session wrote first: read again and retry.
      }
    }
    throw new Error('Could not save the reminder list. Try again.')
  }

  function makeItem(fields: {
    kind: Kind
    text: string
    why?: string
    yourWords?: string
    by: 'you' | 'claude'
  }): Reminder {
    return {
      id: newId(),
      kind: fields.kind,
      text: fields.text.trim(),
      ...(fields.why?.trim() ? { why: fields.why.trim() } : {}),
      ...(fields.yourWords?.trim() ? { yourWords: fields.yourWords.trim() } : {}),
      by: fields.by,
      from: {
        folder: folderName(ctx.cwd),
        cwd: ctx.cwd,
        ...(ctx.transcript ? { transcript: ctx.transcript } : {}),
      },
      addedAt: new Date().toISOString(),
      status: 'open',
    }
  }

  // Ask now: the words put in the prompt box for the user to send. Sent by the
  // user, they let Claude start the session in the reminders folder, which a
  // turn the mod starts may not do. Kept to what the answer needs: the
  // question, the why, and a short note of where and when it came up.
  function startRequest(item: Reminder): string {
    const words = item.by === 'claude' ? item.yourWords : item.text
    const where = /^scratch-/i.test(item.from.folder) ? 'a no-folder session' : `the ${item.from.folder} folder`
    // A Windows path in its own spelling: the app refuses C:/... for C:\...
    const folder = /^[A-Za-z]:/.test(remindersDir) ? remindersDir.replace(/\//g, '\\') : remindersDir
    const details = [
      `Reminder: ${item.text}`,
      words && words !== item.text ? `My own words: ${words}` : '',
      item.why ? `Why: ${item.why}` : '',
      `Added ${shortDate(item.addedAt)} in ${where}${item.by === 'claude' ? ', by Claude' : ''}.`,
    ]
      .filter(Boolean)
      .join('\n')
    return `Start a separate session in my reminders folder (${folder}), using the saved environment for that folder if there is one, and detach it so it isn't nested under this session. In it, answer this saved reminder, following the CLAUDE.md there:\n\n${details}`
  }

// The project folders to watch for uncommitted work, from the setting: one
// list, split on semicolons or new lines.
let projectFolders: string[] = []

// How long ago a time was, in the largest whole unit.
function timeSince(ms: number): string {
  const minutes = Math.round((Date.now() - ms) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}

// "1 file", "3 files".
function plural(n: number): string {
  return `${n} file${n === 1 ? '' : 's'}`
}

// The last part of a folder path, for a card's title.
function lastPart(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
}

// How many commits the current branch has that its GitHub copy (the upstream)
// doesn't. No upstream, such as a project kept only on this computer, counts
// as none, so it never nags.
async function commitsNotPushed($: EngineInterface, folder: string): Promise<number> {
  try {
    const { exitCode, stdout } = await $.process.run(['git', '-C', folder, 'rev-list', '--count', '@{upstream}..HEAD'], { timeoutMs: 15000 })
    const n = exitCode === 0 ? Number.parseInt(stdout.trim(), 10) : 0
    return Number.isFinite(n) ? n : 0
  } catch {
    return 0
  }
}

// Each watched folder with work not yet saved to GitHub: changes git says
// aren't committed (the changed files as `git status --short` lists them, and
// the sessions that edited them), commits not pushed, or both. A folder git
// can't read is left out rather than shown as an error.
async function checkUncommitted($: EngineInterface): Promise<Dirty[]> {
  const found: Dirty[] = []
  let edits: Edits[] | undefined
  for (const folder of projectFolders) {
    try {
      const { exitCode, stdout } = await $.process.run(['git', '-C', folder, 'status', '--short'], { timeoutMs: 15000 })
      const files = exitCode === 0 ? stdout.split('\n').map(l => l.trimEnd()).filter(Boolean) : []
      const ahead = exitCode === 0 ? await commitsNotPushed($, folder) : 0
      if (files.length > 0 || ahead > 0) {
        if (files.length > 0) edits = edits ?? (await recentEdits($))
        found.push({ folder, name: lastPart(folder), files, ...(ahead > 0 ? { ahead } : {}), sources: files.length > 0 && edits ? sourcesOf(folder, files, edits) : [] })
      }
    } catch {
      // git missing or the folder gone: nothing to show for it.
    }
  }
  return found
}

// One transcript's file edits, kept between checks and read again only when
// the transcript changes.
type Edits = { key: string; mtime: number; size: number; title: string; paths: Set<string> }
const editsCache = new Map<string, Edits>()
const EDIT_CALL = /"name":"(?:Edit|Write|MultiEdit|NotebookEdit)","input":\{"(?:file_path|notebook_path)":"((?:[^"\\]|\\.)*)"/g
const LOOK_BACK_MS = 30 * 24 * 3600000
const READ_CAP = 64 * 1024 * 1024

function samePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function unescapeJson(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string
  } catch {
    return raw
  }
}

// Every session transcript changed in the last 30 days, in any project
// folder (a session can edit files outside its own folder), newest first.
async function recentEdits($: EngineInterface): Promise<Edits[]> {
  const home = await homeFolder($)
  if (!home) return []
  const root = `${home.replace(/\\/g, '/')}/.claude/projects`
  const cutoff = Date.now() - LOOK_BACK_MS
  const out: Edits[] = []
  let dirs
  try {
    dirs = (await $.fs.list(root)).filter(d => d.kind === 'dir')
  } catch {
    return []
  }
  for (const dir of dirs) {
    let entries
    try {
      entries = await $.fs.list(`${root}/${dir.name}`)
    } catch {
      continue
    }
    for (const f of entries) {
      if (f.kind !== 'file' || !f.name.endsWith('.jsonl') || f.mtimeMs < cutoff) continue
      const key = `${root}/${dir.name}/${f.name}`
      let e = editsCache.get(key)
      if (!e || e.mtime !== f.mtimeMs || e.size !== f.size) {
        try {
          const offset = Math.max(0, f.size - READ_CAP)
          const text = (await $.fs.read(key, { offset, length: f.size - offset })) as string
          const paths = new Set<string>()
          for (const m of text.matchAll(EDIT_CALL)) paths.add(samePath(unescapeJson(m[1])))
          const titles = [...text.matchAll(/"customTitle":"((?:[^"\\]|\\.)*)"/g)]
          const raw = titles[titles.length - 1]?.[1] ?? ''
          e = { key, mtime: f.mtimeMs, size: f.size, title: raw ? unescapeJson(raw) : 'an untitled session', paths }
          editsCache.set(key, e)
        } catch {
          continue
        }
      }
      if (e.paths.size > 0) out.push(e)
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime)
}

// Which session last edited each changed file: the newest transcript that
// wrote it. An untracked folder ("dir/") matches any file edited inside it.
function sourcesOf(folder: string, files: string[], edits: Edits[]): Source[] {
  const byKey = new Map<string, Source>()
  let byHand = 0
  for (const line of files) {
    let rel = line.slice(3)
    if (rel.includes(' -> ')) rel = rel.split(' -> ').pop() as string
    rel = rel.replace(/^"|"$/g, '')
    const isDir = rel.endsWith('/')
    const abs = samePath(`${folder}/${rel}`)
    const hit = edits.find(e => (isDir ? [...e.paths].some(p => p.startsWith(abs + '/')) : e.paths.has(abs)))
    if (!hit) {
      byHand++
      continue
    }
    const src = byKey.get(hit.key) ?? { title: hit.title, at: hit.mtime, files: 0 }
    src.files++
    byKey.set(hit.key, src)
  }
  const sources = [...byKey.values()].sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
  if (byHand > 0) sources.push({ files: byHand })
  return sources
}

async function refreshUncommitted($: EngineInterface) {
  if (projectFolders.length === 0) return
  const found = await checkUncommitted($)
  await update($, uncommitted, () => found)
}

// The home folder, from whichever variable this system sets.
async function homeFolder($: EngineInterface): Promise<string> {
  const windows = await $.env.get('USERPROFILE')
  if (windows) return windows
  return (await $.env.get('HOME')) ?? ''
}

// Makes sure the reminders folder has its CLAUDE.md, so the answering session
// knows what to do. A CLAUDE.md already there is left alone.
async function ensureRemindersFolder($: EngineInterface) {
  if (!remindersDir) return
  const guide = `${remindersDir}/CLAUDE.md`
  if (!(await $.fs.exists(guide))) await $.fs.write(guide, GUIDE)
}

export const register: Register = (on, options) => {
  configuredDir = String(options.remindersFolder ?? '').trim()
  projectFolders = String(options.projectFolders ?? '')
    .split(/[;\n]/)
    .map(f => f.trim())
    .filter(Boolean)

  on('session.start', async ($, e, next) => {
    if (configuredDir) {
      remindersDir = configuredDir
    } else {
      const home = await homeFolder($)
      const slash = home.includes('/') ? '/' : '\\'
      remindersDir = home ? `${home}${slash}Claude Reminders` : ''
    }
    ctx = { cwd: e.cwd }
    try {
      const info = await $.session.info()
      ctx = { cwd: e.cwd, transcript: info.transcriptPath }
    } catch {
      // No transcript path: reminders just won't link back to it.
    }

    const failed: string[] = []
    const attempt = async (label: string, work: () => Promise<unknown>) => {
      try {
        await work()
      } catch (err) {
        failed.push(`${label}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    await attempt('/remind', () => $.command.register({
      name: 'remind',
      description: 'Add a reminder: /remind <text>, /remind todo <text>, optional "| why"',
    }))
    await attempt('/reminders', () => $.command.register({
      name: 'reminders',
      description: 'Open the Reminders pane',
    }))
    await attempt('add_reminder tool', () => $.tool.register({
      name: 'add_reminder',
      description:
        "Add an item to the user's personal reminders list, shared across all their sessions. " +
        'Use when the user says "remind me to..." or "save this for later", or to park a follow-up you suggested so it doesn\'t get buried in the chat. ' +
        'Write `text` as one clear, self-contained sentence, since it will be read later out of context. ' +
        'Put the user\'s own words in `your_words` when they said any. After adding, tell the user in one line what you added.',
      whenToUse: 'The user asks to be reminded of something, or you want to park a follow-up for later.',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'The reminder, reworded clearly by you.' },
          kind: {
            type: 'string',
            enum: ['ask', 'todo'],
            description: '"ask" for a question to ask Claude later; "todo" for something the user does themselves.',
          },
          why: { type: 'string', description: 'Why it came up, in a short phrase (optional).' },
          your_words: { type: 'string', description: "The user's original words, unchanged (optional)." },
        },
        required: ['text', 'kind'],
      },
    }))

    if (failed.length > 0) {
      $.ui.log(`reminders: setup failed: ${failed.join(' | ')}`)
      void $.ui.toast(`Reminders setup failed: ${failed.join(' | ')}`)
    }

    void refreshUncommitted($)
    $.clock.every(120000, () => void refreshUncommitted($))

    return next(e)
  })

  // Claude's tool: Claude writes its own clear wording.
  on('tool.run', { tool: 'mcp__reminders__add_reminder' }, async ($, e) => {
    // A tool call's arguments sit on the event itself, beside `tool`.
    const input = e as unknown as Record<string, unknown>
    const text = String(input.text ?? '').trim()
    if (!text) return { deny: 'text is required.' }
    const k: Kind = input.kind === 'todo' ? 'todo' : 'ask'
    const item = makeItem({ kind: k, text, why: String(input.why ?? ""), yourWords: String(input.your_words ?? ""), by: 'claude' })
    await changeItems($, list => [...list, item])
    return { result: `Added to reminders (${k === 'ask' ? 'Ask Claude' : 'To-do'}): ${item.text}` }
  })

  // /remind: your words, kept exactly as typed. No rewording.
  on('command.run', { command: 'remind' }, async ($, e) => {
    let rest = e.args.trim()
    let k: Kind = 'ask'
    const todo = /^(todo|to-do)\b[:\s]*/i.exec(rest)
    if (todo) {
      k = 'todo'
      rest = rest.slice(todo[0].length)
    }
    const [text, ...whyParts] = rest.split('|')
    if (!text?.trim()) {
      return { text: 'Usage: /remind <text>   or   /remind todo <text>   (add "| why" for a note)' }
    }
    const item = makeItem({ kind: k, text, why: whyParts.join('|'), by: 'you' })
    await changeItems($, list => [...list, item])
    return { text: `Saved to reminders (${k === 'ask' ? 'Ask Claude' : 'To-do'}).` }
  })

  // /reminders: open the pane.
  on('command.run', { command: 'reminders' }, async $ => {
    // Only the pane, and no line in the chat: a list here would also land in
    // Claude's context.
    await $.ui.open({ id: PANE, title: TITLE })
    return {}
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    void refreshUncommitted($)
    return done
  })

  // A row above the prompt box: one button that opens the pane, with what's
  // open in each section. It steps aside while a survey holds that band.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    await read($, rev)
    const open = (await loadItems($)).filter(i => i.status === 'open')
    const counts = [
      `Ask Claude (${open.filter(i => i.by === 'you' && i.kind === 'ask').length})`,
      `From Claude (${open.filter(i => i.by === 'claude').length})`,
      `To-dos (${open.filter(i => i.by === 'you' && i.kind === 'todo').length})`,
      ...(projectFolders.length > 0 ? [`Unsaved work (${((await read($, uncommitted)) ?? []).length})`] : []),
    ].join('   ')
    const { Box, Button, Text } = $.ui.resolve(e)
    return (
      <Box flexDirection="row">
        <Button key="open-reminders" label="Open Reminders" plain onPress={() => void $.ui.open({ id: PANE, title: TITLE })}>
          <Text color={LOOKS.terminal.heading}>☰ {counts}</Text>
        </Button>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input, Select } = $.ui.resolve(e)
    await read($, rev)
    const items = await loadItems($)
    const k = await read($, kind)
    const formNo = await read($, form)
    const isShowingDone = await read($, showDone)
    const dirty = (await read($, uncommitted)) ?? []
    const foldedSections = (await read($, folded)) ?? []
    const editingId = await read($, editing)
    const look = await loadLook($)
    const t = LOOKS[look]

    // One box: the first line is the reminder, any lines after it the Why.
    const add = async (typed?: string) => {
      const { text, why } = splitEntry(typed ?? (await read($, draftText)))
      if (!text) return
      const chosen = await read($, kind)
      const item = makeItem({ kind: chosen, text, why, by: 'you' })
      await changeItems($, list => [...list, item])
      await update($, draftText, () => '')
      await update($, form, n => (n ?? 0) + 1)
    }

    const setStatus = (id: string, status: Reminder['status']) =>
      changeItems($, list =>
        list.map(i =>
          i.id === id
            ? { ...i, status, ...(status === 'open' ? { closedAt: undefined } : { closedAt: new Date().toISOString() }) }
            : i,
        ),
      )

    const askNow = async (item: Reminder) => {
      try {
        await ensureRemindersFolder($)
      } catch {
        // The answering session can still start; it just won't find the guide.
      }
      // Put the request in the prompt box, after anything already typed there,
      // for the user to send: only a request the user sends may start a session
      // in another folder.
      const box = await $.prompt.read()
      const filled = await $.prompt.fill(
        box.text.trim() ? { text: `\n\n${startRequest(item)}`, mode: 'append' } : { text: startRequest(item) },
      )
      if (filled.isFilled) {
        await setStatus(item.id, 'asked')
        // The pane stays open (the person asked for that). The keys stay in
        // it too, so they click send rather than pressing Enter.
        $.ui.toast('Ask now: click send to start its session in your reminders folder.')
      } else {
        $.ui.toast("Ask now couldn't fill the prompt box. Close any open dialog and try again.")
      }
    }

    const remove = (id: string) => changeItems($, list => list.filter(i => i.id !== id))

    // Edit: the same one-box rule as adding. A blank first line keeps the
    // reminder as it was rather than deleting it.
    const saveEdit = async (id: string, typed: string) => {
      const { text, why } = splitEntry(typed)
      if (text) {
        await changeItems($, list =>
          list.map(i => (i.id === id ? { ...i, text, why: why || undefined } : i)),
        )
      }
      await update($, editing, () => '')
    }

    // Three groups: your questions, everything Claude added, your to-dos.
    const open = items.filter(i => i.status === 'open').reverse()
    const openAsks = open.filter(i => i.by === 'you' && i.kind === 'ask')
    const openClaude = open.filter(i => i.by === 'claude')
    const openTodos = open.filter(i => i.by === 'you' && i.kind === 'todo')
    const closed = items.filter(i => i.status !== 'open').reverse()

    // One compact icon action. `label` is the accessible name; the glyph is
    // what shows. Buttons take only text children, so the icons are glyphs.
    const action = (key: string, glyph: string, name: string, onPress: () => unknown) => (
      <Button key={key} label={name} plain onPress={() => void onPress()}>
        <Text color={t.accent} weight="semibold" mono={t.mono}>
          {glyph}
        </Text>
      </Button>
    )

    const actionsFor = (item: Reminder, isOpen: boolean, glyphs: { ask: string; del: string }) => (
      // marginTop: a clear gap between the reminder's text and its buttons.
      <Box flexDirection="row" justifyContent="space-between" paddingX={1} marginTop="md" backgroundColor={t.bar}>
        {isOpen && item.kind === 'ask' ? action(`ask-${item.id}`, glyphs.ask, 'Ask now', () => askNow(item)) : null}
        {action(`edit-${item.id}`, '✎', 'Edit', () => update($, editing, () => item.id))}
        {isOpen
          ? action(`done-${item.id}`, '✓', 'Done', () => setStatus(item.id, 'done'))
          : action(`undo-${item.id}`, '↺', 'Reopen', () => setStatus(item.id, 'open'))}
        {action(`del-${item.id}`, glyphs.del, 'Delete', () => remove(item.id))}
      </Box>
    )

    // Nothing at all when there's no Why, so the gap above it isn't drawn.
    const whyLines = (item: Reminder) =>
      !item.why && !(item.by === 'claude' && item.yourWords) ? null : (
      <Box flexDirection="column">
        {item.why ? (
          <Text size="footnote" italic mono={t.mono} color={t.why}>
            Why: {item.why}
          </Text>
        ) : null}
        {item.by === 'claude' && item.yourWords ? (
          <Text size="footnote" italic mono={t.mono} color={t.why}>
            Your words: {item.yourWords}
          </Text>
        ) : null}
      </Box>
    )

    // Espresso and Terminal: the title and Why, then the actions spread
    // across the foot of the card.
    const plainCard = (item: Reminder) => {
      const isOpen = item.status === 'open'
      return (
        <Box
          key={`card-${item.id}`}
          flexDirection="column"
          borderStyle="round"
          borderColor={t.border}
          backgroundColor={t.card}
          marginBottom={1}
        >
          <Box flexDirection="column" rowGap="xs" paddingX={1}>
            <Text size="body" weight="bold" mono={t.mono} color={isOpen ? t.title : t.meta} strikethrough={!isOpen}>
              {item.text}
            </Text>
            {whyLines(item)}
          </Box>
          {/* The actions keep a row of their own at the foot of the card, so
              wrapping text or a resize never moves them. */}
          {actionsFor(item, isOpen, { ask: '↗', del: '🗑︎' })}
        </Box>
      )
    }

    // The card being edited: one box holding the reminder, and the Why on the
    // lines after it, with Save beside it and Cancel under it.
    const editCard = (item: Reminder) => (
      <Box
        key={`card-${item.id}`}
        flexDirection="column"
        borderStyle="round"
        borderColor={t.accent}
        backgroundColor={t.card}
        paddingX={1}
        paddingY={1}
        marginBottom={1}
      >
        <Input
          key={`edit-box-${item.id}`}
          value={item.why ? `${item.text}\n${item.why}` : item.text}
          submitLabel="Save"
          rows={3}
          autoFocus
          onSubmit={(v: string) => void saveEdit(item.id, v)}
        />
        <Box flexDirection="row" justifyContent="space-between" marginTop={1}>
          <Text size="caption" color={t.meta} mono={t.mono}>
            Shift+Enter for the why
          </Text>
          <Button key={`cancel-${item.id}`} plain onPress={() => update($, editing, () => '')}>
            <Text color={t.accent} mono={t.mono}>
              Cancel
            </Text>
          </Button>
        </Box>
      </Box>
    )

    const card = (item: Reminder) =>
      item.id === editingId ? editCard(item) : plainCard(item)

    // A section's heading is its fold switch: ▾ open, ▸ folded.
    const toggleFold = (title: string) =>
      update($, folded, list => ((list ?? []).includes(title) ? (list ?? []).filter(x => x !== title) : [...(list ?? []), title]))
    const foldKey = (title: string) => `fold-${title.toLowerCase().replace(/[^a-z]+/g, '-')}`

    const heading = (title: string, count: number, isFolded: boolean) => (
      <Box marginTop={1} marginBottom={1} flexDirection="row">
        <Button key={foldKey(title)} label={`${isFolded ? 'Show' : 'Hide'} ${title}`} plain onPress={() => toggleFold(title)}>
          <Text size="heading" weight="bold" mono={t.mono} color={t.heading}>
            {isFolded ? '▸' : '▾'} {title} <Text color={t.accent}>({count})</Text>
          </Text>
        </Button>
      </Box>
    )

    // Unsaved work: one card per watched project with changes not committed or commits not pushed: which project,
    // how many commits wait to be pushed, the sessions that edited the changed files, and where the folder is. Nothing to press; it clears once committed and pushed.
    const dirtyCard = (d: Dirty) => (
      <Box
        key={`dirty-${d.folder}`}
        flexDirection="column"
        borderStyle="round"
        borderColor={t.border}
        backgroundColor={t.card}
        marginBottom={1}
      >
        <Box flexDirection="column" rowGap="xs" paddingX={1}>
          <Text size="body" weight="bold" mono={t.mono} color={t.title}>
            {d.name}
          </Text>
          {d.ahead ? (
            <Text size="footnote" mono={t.mono} color={t.why}>
              {`${d.ahead} commit${d.ahead === 1 ? '' : 's'} not pushed to GitHub`}
            </Text>
          ) : null}
          {(d.sources ?? []).map((src, i) => (
            <Text key={`src-${i}`} size="footnote" italic mono={t.mono} color={t.why}>
              {src.title
                ? `Edited in: ${src.title}${src.at ? ` · ${timeSince(src.at)}` : ''}${(d.sources ?? []).length > 1 ? ` (${plural(src.files)})` : ''}`
                : `Not edited by Claude: ${plural(src.files)}`}
            </Text>
          ))}
          <Text size="caption" mono={t.mono} color={t.meta}>
            {d.folder}
          </Text>
        </Box>
      </Box>
    )
    const uncommittedSection = () => {
      const title = 'Unsaved work'
      const isFolded = foldedSections.includes(title)
      return (
        <Box key="section-uncommitted" flexDirection="column">
          {heading(title, dirty.length, isFolded)}
          {isFolded ? null : dirty.length === 0 ? (
            <Text size="footnote" dimColor mono={t.mono}>
              Everything is committed and pushed.
            </Text>
          ) : (
            dirty.map(dirtyCard)
          )}
        </Box>
      )
    }

    const section = (title: string, list: Reminder[], empty: string) => {
      const isFolded = foldedSections.includes(title)
      return (
        <Box key={`section-${title}`} flexDirection="column">
          {heading(title, list.length, isFolded)}
          {isFolded ? null : list.length === 0 ? (
            <Text size="footnote" dimColor mono={t.mono}>
              {empty}
            </Text>
          ) : (
            list.map(card)
          )}
        </Box>
      )
    }

    const title = (
      <Text size="title" weight="bold" mono={t.mono}>
        Reminders
      </Text>
    )

    const body = (
      <Box flexDirection="column" width={0} flexGrow={1}>
        {/* Title on the left, the appearance switch kept on the same row. */}
        <Box flexDirection="row" alignItems="center" columnGap={1} marginBottom={1}>
          <Box width={0} flexGrow={1} overflow="hidden">
            {title}
          </Box>
          {/* Appearance: a dropdown of the looks; a pick saves it. */}
          <Select
            key="appearance"
            options={LOOK_ORDER.map(l => ({ value: l, label: LOOKS[l].name }))}
            value={look}
            onSelect={(v: string) => {
              if (v === 'espresso' || v === 'terminal') void saveLook($, v)
            }}
          />
        </Box>
        <Box flexDirection="row" columnGap={1} marginBottom={1}>
          <Button key="kind-ask" variant={k === 'ask' ? 'primary' : 'secondary'} onPress={() => update($, kind, () => 'ask')}>
            <Text mono={t.mono}>Ask Claude</Text>
          </Button>
          <Button key="kind-todo" variant={k === 'todo' ? 'primary' : 'secondary'} onPress={() => update($, kind, () => 'todo')}>
            <Text mono={t.mono}>To-do</Text>
          </Button>
        </Box>
        {/* One box and the app's own Add button beside it: a mod can't hide that
            button, so a second box would bring a second one. */}
        <Input
          key={`text-${formNo}`}
          placeholder={k === 'ask' ? 'What should Claude be reminded about?' : 'What do you need to do?'}
          submitLabel="Add"
          rows={3}
          autoFocus
          onInput={(v: string) => void update($, draftText, () => v)}
          onSubmit={(v: string) => void add(v)}
        />
        <Box marginTop={1}>
          <Text size="caption" dimColor mono={t.mono}>
            Shift+Enter to add why
          </Text>
        </Box>
        {section('Questions for Claude', openAsks, 'No saved questions.')}
        {section('By Claude', openClaude, 'Nothing added by Claude yet.')}
        {section('To-dos', openTodos, 'No to-dos.')}
        {projectFolders.length > 0 ? uncommittedSection() : null}
        {closed.length > 0 ? (
          <Box marginTop={1}>
            <Button key="toggle-done" plain onPress={() => update($, showDone, v => !v)}>
              <Text dimColor mono={t.mono}>
                {isShowingDone ? '▾' : '▸'} Done ({closed.length})
              </Text>
            </Button>
          </Box>
        ) : null}
        {isShowingDone ? closed.map(card) : null}
      </Box>
    )

    return (
      <Box
        flexDirection="row"
        columnGap={1}
        paddingY={1}
        {...(t.outline ? { borderStyle: 'round', borderColor: t.outline, paddingX: 1 } : {})}
      >
        {body}
      </Box>
    )
  })
}
