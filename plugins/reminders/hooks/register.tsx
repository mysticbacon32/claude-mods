import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Dirty, Kind, Reminder } from '../types'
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
const tick = atom({ plugin: 'reminders', key: 'tick' } as const, 0)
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
type Look = 'espresso' | 'terminal' | 'rain'

const LOOK_ORDER: Look[] = ['espresso', 'terminal', 'rain']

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
  rain: {
    name: 'Code Rain',
    card: '#030a05',
    bar: '#0b2414',
    border: '#1f7a3a',
    accent: '#3dff7a',
    title: '#eafff0',
    why: '#9fdcae',
    meta: '#6fbf82',
    heading: '#3dff7a',
    outline: '#1f7a3a',
    mono: false,
  },
}

// Glyphs for the falling column: half-width katakana, digits and a few marks.
const GLYPHS = 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜｦﾝ0123456789Z:="*+<>'

// One glyph for a cell, changing now and then, the same for the same inputs.
function glyphAt(col: number, row: number, tick: number): string {
  const seed = (col * 7919 + row * 104729 + Math.floor(tick / 3) * 31337) >>> 0
  const i = (seed ^ (seed >>> 7) ^ (seed >>> 13)) % GLYPHS.length
  return GLYPHS[i] ?? '0'
}

// A falling drop: its head row this tick, wrapping around past the bottom.
function headRow(col: number, rows: number, tick: number): number {
  const speed = 1 + (col % 2)
  const span = rows + 12
  return (tick * speed + col * 11) % span
}

// Whether the Code Rain column is on screen, so the timer only redraws then.
let isRainShowing = false

const APPEARANCE_KEY = 'appearance'

async function loadLook($: EngineInterface): Promise<Look> {
  const value = await $.store.get(APPEARANCE_KEY)
  return value === 'terminal' || value === 'rain' ? value : 'espresso'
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

// The last part of a folder path, for a card's title.
function lastPart(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
}

// Each watched folder that git says has changes not yet committed, with the
// changed files as `git status --short` lists them. A folder git can't read is
// left out rather than shown as an error.
async function checkUncommitted($: EngineInterface): Promise<Dirty[]> {
  const found: Dirty[] = []
  for (const folder of projectFolders) {
    try {
      const { exitCode, stdout } = await $.process.run(['git', '-C', folder, 'status', '--short'], { timeoutMs: 15000 })
      const files = exitCode === 0 ? stdout.split('\n').map(l => l.trimEnd()).filter(Boolean) : []
      if (files.length > 0) {
        const session = await lastSession($, folder)
        found.push({ folder, name: lastPart(folder), files, ...(session ? { session: session.title, sessionAt: session.at } : {}) })
      }
    } catch {
      // git missing or the folder gone: nothing to show for it.
    }
  }
  return found
}

async function lastSession($: EngineInterface, folder: string): Promise<{ title: string; at: number } | undefined> {
  try {
    const home = await homeFolder($)
    if (!home) return undefined
    const dir = `${home.replace(/\\/g, '/')}/.claude/projects/${folder.replace(/[^A-Za-z0-9]/g, '-')}`
    const newest = (await $.fs.list(dir))
      .filter(f => f.kind === 'file' && f.name.endsWith('.jsonl'))
      .sort((a, b) => b.mtimeMs - a.mtimeMs)[0]
    if (!newest) return undefined
    const path = `${dir}/${newest.name}`
    // The title is written again and again, so the last part of a long
    // transcript holds it; the start covers a short one.
    const tail = Math.max(0, newest.size - 262144)
    const text = (await $.fs.read(path, { offset: tail, length: 262144 })) as string
    const titles = [...text.matchAll(/"customTitle":"((?:[^"\\]|\\.)*)"/g)]
    const raw = titles[titles.length - 1]?.[1] ?? ''
    const title = raw ? (JSON.parse(`"${raw}"`) as string) : 'an untitled session'
    return { title, at: newest.mtimeMs }
  } catch {
    return undefined
  }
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

    // Moves the Code Rain column a step about three times a second, and only
    // while that look is on screen; otherwise it does nothing.
    $.clock.every(300, () => {
      if (isRainShowing) void update($, tick, n => (n ?? 0) + 1)
    })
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
      ...(projectFolders.length > 0 ? [`Uncommitted (${((await read($, uncommitted)) ?? []).length})`] : []),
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
        // Close the pane so the filled prompt box and its send button are in
        // view. Closing doesn't move the keyboard to the prompt box (tested in
        // the desktop app), so the person clicks send rather than pressing Enter.
        try {
          await $.ui.close({ id: PANE })
        } catch {
          // Kept open by a hook: the request is still in the prompt box.
        }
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

    const isRain = look === 'rain'
    isRainShowing = isRain
    const now = isRain ? await read($, tick) : 0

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

    // Code Rain: black card, green outline, a box before each to-do, and the
    // actions spread across the foot of the card.
    const rainCard = (item: Reminder) => {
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
            <Box flexDirection="row" columnGap={1}>
              {item.kind === 'todo' ? <Text color={t.accent}>{isOpen ? '☐' : '☑'}</Text> : null}
              <Box flexShrink={1}>
                <Text size="body" weight="bold" color={isOpen ? t.title : t.meta} strikethrough={!isOpen}>
                  {item.text}
                </Text>
              </Box>
            </Box>
            {whyLines(item)}
          </Box>
          {/* The actions keep a row of their own at the foot of the card. */}
          {actionsFor(item, isOpen, { ask: '→', del: '🗑︎' })}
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
      item.id === editingId ? editCard(item) : isRain ? rainCard(item) : plainCard(item)

    // A line that fills the room left in its row. Its box starts at zero width
    // and only grows into free space, so the line can never widen the pane;
    // the text inside is as long as the pane and cut at the box's edge.
    const span = Math.max(10, e.props.bodyColumns ?? 40)
    const rule = (key: string, glyph: string, color: string) => (
      <Box key={key} width={0} flexGrow={1} overflow="hidden">
        <Text color={color} wrap="clip">
          {glyph.repeat(span)}
        </Text>
      </Box>
    )

    // A section's heading is its fold switch: ▾ open, ▸ folded.
    const toggleFold = (title: string) =>
      update($, folded, list => ((list ?? []).includes(title) ? (list ?? []).filter(x => x !== title) : [...(list ?? []), title]))
    const foldKey = (title: string) => `fold-${title.toLowerCase().replace(/[^a-z]+/g, '-')}`

    const heading = (title: string, count: number, isFolded: boolean) =>
      isRain ? (
        <Box marginTop={1} marginBottom={1} flexDirection="row" alignItems="center" columnGap={1}>
          <Box flexShrink={0}>
            <Button key={foldKey(title)} label={`${isFolded ? 'Show' : 'Hide'} ${title}`} plain onPress={() => toggleFold(title)}>
              <Text size="footnote" weight="bold" color={t.heading}>
                {isFolded ? '▸' : '▾'} {title.toUpperCase()} ({count})
              </Text>
            </Button>
          </Box>
          {rule(`rule-${title}`, '─', '#1f7a3a')}
        </Box>
      ) : (
        <Box marginTop={1} marginBottom={1} flexDirection="row">
          <Button key={foldKey(title)} label={`${isFolded ? 'Show' : 'Hide'} ${title}`} plain onPress={() => toggleFold(title)}>
            <Text size="heading" weight="bold" mono={t.mono} color={t.heading}>
              {isFolded ? '▸' : '▾'} {title} <Text color={t.accent}>({count})</Text>
            </Text>
          </Button>
        </Box>
      )

    // Uncommitted: one card per watched project with changes: which project,
    // the latest session there (most likely where the work was done), and
    // where the folder is. Nothing to press; it clears once committed.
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
          {d.session ? (
            <Text size="footnote" italic mono={t.mono} color={t.why}>
              Last session: {d.session}
              {d.sessionAt ? ` · ${timeSince(d.sessionAt)}` : ''}
            </Text>
          ) : null}
          <Text size="caption" mono={t.mono} color={t.meta}>
            {d.folder}
          </Text>
        </Box>
      </Box>
    )
    const uncommittedSection = () => {
      const title = 'Uncommitted'
      const isFolded = foldedSections.includes(title)
      return (
        <Box key="section-uncommitted" flexDirection="column">
          {heading(title, dirty.length, isFolded)}
          {isFolded ? null : dirty.length === 0 ? (
            <Text size="footnote" dimColor mono={t.mono}>
              Everything is committed.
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

    // The rain behind everything. One absolute Box laid first, with the body
    // (positioned too) laid after it, so the cards and text paint over it and
    // take the clicks; the rain shows in the gaps. Each column is one Text, its glyphs grouped into runs by color, so
    // the whole field stays a few hundred pieces however tall it is.
    const fieldRows = Math.max(30, Math.min(160, (e.viewport?.rows ?? 60) + 20))
    const fieldCols = Math.max(4, Math.floor(span / 3))
    const shade = (behind: number) =>
      behind === 0 ? '#9dffb8' : behind > 0 && behind < 4 ? '#2fbf5a' : behind > 0 && behind < 12 ? '#145c2b' : '#06200f'
    const rainBehind = () => (
      <Box
        key="rain"
        position="absolute"
        top={0}
        left={0}
        width={span}
        height={fieldRows}
        flexDirection="row"
        columnGap={2}
        overflow="hidden"
      >
        {Array.from({ length: fieldCols }, (_, col) => {
          const head = headRow(col, fieldRows, now)
          const runs: { color: string; text: string }[] = []
          for (let row = 0; row < fieldRows; row++) {
            const color = shade(head - row)
            const glyph = glyphAt(col, row, now) + (row < fieldRows - 1 ? '\n' : '')
            const last = runs[runs.length - 1]
            if (last && last.color === color) last.text += glyph
            else runs.push({ color, text: glyph })
          }
          return (
            <Text key={`rain-${col}`} size="caption" mono wrap="clip">
              {runs.map((r, i) => (
                <Text key={`r-${col}-${i}`} color={r.color}>
                  {r.text}
                </Text>
              ))}
            </Text>
          )
        })}
      </Box>
    )

    const title = isRain ? (
      <Text size="title" weight="bold" color={t.accent} wrap="truncate-end">
        R E M I N D E R S
      </Text>
    ) : (
      <Text size="title" weight="bold" mono={t.mono}>
        Reminders
      </Text>
    )

    // position="relative": the desktop app stacked the absolute rain above
    // this unpositioned column, so the glyphs drew over the cards and took
    // every click in Code Rain. Positioned and laid after the rain, the column
    // stacks on top.
    const body = (
      <Box flexDirection="column" width={0} flexGrow={1} position="relative">
        {/* Title on the left, the appearance switch kept on the same row. */}
        <Box flexDirection="row" alignItems="center" columnGap={1} marginBottom={isRain ? 0 : 1}>
          <Box width={0} flexGrow={1} overflow="hidden">
            {title}
          </Box>
          {/* Appearance: a dropdown of the three looks; a pick saves it. */}
          <Select
            key="appearance"
            options={LOOK_ORDER.map(l => ({ value: l, label: LOOKS[l].name }))}
            value={look}
            onSelect={(v: string) => {
              if (v === 'espresso' || v === 'terminal' || v === 'rain') void saveLook($, v)
            }}
          />
        </Box>
        {isRain ? <Box flexDirection="row" marginBottom={1}>{rule('rule-title', '━', t.accent)}</Box> : null}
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
          placeholder={isRain ? 'Add a reminder…' : k === 'ask' ? 'What should Claude be reminded about?' : 'What do you need to do?'}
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
        {...(isRain ? { backgroundColor: '#010402' } : {})}
      >
        {isRain ? rainBehind() : null}
        {body}
      </Box>
    )
  })
}
