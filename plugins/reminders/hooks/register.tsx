import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Kind, Reminder } from '../types'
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

// A session the app made without a project folder has a long "scratch-…" name.
function sourceLabel(folder: string): string {
  return /^scratch-/i.test(folder) ? 'from a no-folder session' : `from ${folder}`
}

function timeAgo(iso: string): string {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  if (days < 7) return `${days}d ago`
  return shortDate(iso)
}

// The espresso palette from the design.
type Look = 'espresso' | 'terminal' | 'rain'

const LOOK_ORDER: Look[] = ['espresso', 'terminal', 'rain']

type Palette = {
  name: string
  card: string
  footer: string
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
    footer: '#3f2d23',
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
    footer: '#1f2227',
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
    footer: '#030a05',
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

  function askNowPrompt(item: Reminder): string {
    const words = item.by === 'claude' ? item.yourWords : item.text
    const lines = [
      `Reminder: ${item.text}`,
      words && words !== item.text ? `The user's own words: ${words}` : '',
      item.why ? `Why it came up: ${item.why}` : '',
      `Added: ${shortDate(item.addedAt)}, in the "${item.from.folder}" folder (${item.from.cwd})${item.by === 'claude' ? ', by Claude' : ''}.`,
      item.from.transcript ? `Source transcript, for context if needed: ${item.from.transcript}` : '',
      'Answer this reminder, following the CLAUDE.md in this folder.',
    ].filter(Boolean)
    const brief = lines.join('\n')
    return [
      'The reminders mod: the user pressed Ask now on a saved reminder.',
      `Start a new session for it with start_session: initiation "user_asked", context "fresh", cwd "${remindersDir}", a short title naming the question, and exactly this brief:`,
      '',
      brief,
      '',
      "Don't answer it here. Reply with only the new session's link.",
      "If this app can't start a new session, answer the reminder here instead, following the steps in that folder's CLAUDE.md.",
    ].join('\n')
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
      description: 'Open the Reminders pane and list your open reminders',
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

  // /reminders: open the pane and list what's open.
  on('command.run', { command: 'reminders' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })
    const open = (await loadItems($)).filter(i => i.status === 'open').reverse()
    if (open.length === 0) return { text: 'No open reminders.' }
    const lines = open.map(
      i => `${i.kind === 'ask' ? '[Ask]  ' : '[To-do]'} ${i.text}  (${i.from.folder}, ${shortDate(i.addedAt)}${i.by === 'claude' ? ', from Claude' : ''})`,
    )
    return { text: `Open reminders (${open.length}):\n${lines.join('\n')}` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input, Select } = $.ui.resolve(e)
    await read($, rev)
    const items = await loadItems($)
    const k = await read($, kind)
    const formNo = await read($, form)
    const isShowingDone = await read($, showDone)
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
      await $.prompt.submit({ text: askNowPrompt(item), consent: 'Pressed Ask now on a reminder' })
      await setStatus(item.id, 'asked')
    }

    const remove = (id: string) => changeItems($, list => list.filter(i => i.id !== id))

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

    const metaFor = (item: Reminder) =>
      [
        sourceLabel(item.from.folder),
        timeAgo(item.addedAt),
        item.by === 'claude' ? 'added by Claude' : '',
        item.status === 'asked' ? 'asked' : item.status === 'done' ? 'done' : '',
      ]
        .filter(Boolean)
        .join(' · ')

    const actionsFor = (item: Reminder, isOpen: boolean, glyphs: { ask: string; del: string }) => (
      <Box flexDirection="row" columnGap={2} flexShrink={0}>
        {isOpen && item.kind === 'ask' ? action(`ask-${item.id}`, glyphs.ask, 'Ask now', () => askNow(item)) : null}
        {isOpen
          ? action(`done-${item.id}`, '✓', 'Done', () => setStatus(item.id, 'done'))
          : action(`undo-${item.id}`, '↺', 'Reopen', () => setStatus(item.id, 'open'))}
        {action(`del-${item.id}`, glyphs.del, 'Delete', () => remove(item.id))}
      </Box>
    )

    const whyLines = (item: Reminder) => (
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

    // Espresso and Terminal: title and Why on the card, then a lighter footer
    // band with where it came from on the left and the actions on the right.
    // The footer wraps: when crowded, the actions drop to their own line.
    const footerCard = (item: Reminder) => {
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
          <Box flexDirection="column" paddingX={1} paddingTop={1} paddingBottom={1}>
            <Text size="body" weight="bold" mono={t.mono} color={isOpen ? t.title : t.meta} strikethrough={!isOpen}>
              {item.text}
            </Text>
            {whyLines(item)}
          </Box>
          <Box
            flexDirection="row"
            flexWrap="wrap"
            justifyContent="space-between"
            alignItems="center"
            columnGap={2}
            backgroundColor={t.footer}
            paddingX={1}
          >
            <Box flexShrink={1}>
              <Text size="caption" mono={t.mono} color={t.meta}>
                {metaFor(item)}
              </Text>
            </Box>
            <Box flexDirection="row" flexGrow={1} justifyContent="flex-end">
              {actionsFor(item, isOpen, { ask: '↗', del: '🗑︎' })}
            </Box>
          </Box>
        </Box>
      )
    }

    // Code Rain: black card, green outline, actions on the title's row, a box
    // before each to-do, and where it came from as one quiet line at the end.
    const rainCard = (item: Reminder) => {
      const isOpen = item.status === 'open'
      return (
        <Box
          key={`card-${item.id}`}
          flexDirection="column"
          borderStyle="round"
          borderColor={t.border}
          backgroundColor={t.card}
          paddingX={1}
          paddingY={1}
          marginBottom={1}
        >
          <Box flexDirection="row" flexWrap="wrap" justifyContent="space-between" columnGap={2}>
            <Box flexDirection="row" columnGap={1} flexShrink={1}>
              {item.kind === 'todo' ? <Text color={t.accent}>{isOpen ? '☐' : '☑'}</Text> : null}
              <Text size="body" weight="bold" color={isOpen ? t.title : t.meta} strikethrough={!isOpen}>
                {item.text}
              </Text>
            </Box>
            <Box flexGrow={1} flexDirection="row" justifyContent="flex-end">
              {actionsFor(item, isOpen, { ask: '→', del: '🗑︎' })}
            </Box>
          </Box>
          {whyLines(item)}
          <Text size="caption" color={t.meta}>
            {metaFor(item)}
          </Text>
        </Box>
      )
    }

    const card = isRain ? rainCard : footerCard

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

    const heading = (title: string, count: number) =>
      isRain ? (
        <Box marginTop={1} marginBottom={1} flexDirection="row" alignItems="center" columnGap={1}>
          <Box flexShrink={0}>
            <Text size="footnote" weight="bold" color={t.heading}>
              {title.toUpperCase()} ({count})
            </Text>
          </Box>
          {rule(`rule-${title}`, '─', '#1f7a3a')}
        </Box>
      ) : (
        <Box marginTop={1} marginBottom={1}>
          <Text size="heading" weight="bold" mono={t.mono} color={t.heading}>
            {title} <Text color={t.accent}>({count})</Text>
          </Text>
        </Box>
      )

    const section = (title: string, list: Reminder[], empty: string) => (
      <Box key={`section-${title}`} flexDirection="column">
        {heading(title, list.length)}
        {list.length === 0 ? (
          <Text size="footnote" dimColor mono={t.mono}>
            {empty}
          </Text>
        ) : (
          list.map(card)
        )}
      </Box>
    )

    // The falling column at the pane's right edge: a few streams of glyphs,
    // each with a bright head and a tail that fades to dark green.
    const rows = Math.max(12, Math.min(80, (e.viewport?.rows ?? 40) - 2))
    const rainColumn = () => (
      <Box key="rain" flexDirection="row" flexShrink={0} columnGap={1} overflow="hidden">
        {[0, 1].map(col => {
          const head = headRow(col, rows, now)
          return (
            <Text key={`rain-${col}`} size="caption" mono wrap="clip">
              {Array.from({ length: rows }, (_, row) => {
                const behind = head - row
                const color =
                  behind === 0 ? '#eafff0' : behind > 0 && behind < 4 ? '#3dff7a' : behind > 0 && behind < 10 ? '#1f9e4a' : '#0f4a22'
                return (
                  <Text key={`g-${col}-${row}`} color={color}>
                    {glyphAt(col, row, now)}
                    {row < rows - 1 ? '\n' : ''}
                  </Text>
                )
              })}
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

    const body = (
      <Box flexDirection="column" width={0} flexGrow={1}>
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
        {body}
        {isRain ? rainColumn() : null}
      </Box>
    )
  })
}
