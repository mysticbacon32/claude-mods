import { expect, mock, test } from 'claude-code/testing'

const now = new Date().toISOString()
const from = { folder: 'scratch-2026-12-03-c86c75', cwd: 'C:/x/scratch-2026-12-03-c86c75' }
const SEED = [
  { id: 'todo1', kind: 'todo', text: 'test item', why: 'just testing', by: 'you', from, addedAt: now, status: 'open' },
  { id: 'nowhy', kind: 'ask', text: 'What is a lint rule?', by: 'you', from, addedAt: now, status: 'open' },
  {
    id: 'long',
    kind: 'ask',
    text: 'Look into making a check to review the proof, not the diff, because a really long question with a lot of words should wrap across several lines in the pane without cutting anything off at all.',
    why: 'Saw a talk about code review, and this why line is also long enough that it has to wrap onto a second line.',
    by: 'you',
    from: { folder: 'my-project', cwd: '/home/me/my-project' },
    addedAt: now,
    status: 'open',
  },
  {
    id: 'byclaude',
    kind: 'ask',
    text: 'Should the Claude Field Guide get cards for "mod", "hot reloading" and "claude plugin validate"?',
    why: 'These terms came up while building the reminders mod',
    by: 'claude',
    from,
    addedAt: now,
    status: 'open',
  },
]

const pane = (bodyColumns: number) =>
  ({
    plugin: 'reminders',
    component: 'Pane',
    requestId: 'reminders',
    surface: 'desktop',
    props: {
      title: 'Reminders',
      isFocused: true,
      bodyColumns,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 60 },
      view: {},
    },
  }) as const

test('every kind of reminder draws, at a normal and a narrow width', async ($, on) => {
  mock.store(on, { items: SEED })
  for (const width of [48, 28]) {
    const ui = await $.ui.mount(pane(width))
    expect((await ui.find({ type: 'Text', text: /^▾ Questions for Claude/ }))?.text).toContain('(2)')
    expect((await ui.find({ type: 'Text', text: /^▾ By Claude/ }))?.text).toContain('(1)')
    expect((await ui.find({ type: 'Text', text: /^▾ To-dos/ }))?.text).toContain('(1)')
    expect(await ui.find({ type: 'Text', text: /without cutting anything off at all/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /ago|no-folder/ })).toBeUndefined()
    expect(await ui.find({ type: 'Button', key: 'ask-long' })).toBeDefined()
    expect(await ui.find({ type: 'Button', key: 'ask-byclaude' })).toBeDefined()
    expect(await ui.find({ type: 'Button', key: 'ask-todo1' })).toBeUndefined()
    expect(await ui.find({ type: 'Button', key: 'done-todo1' })).toBeDefined()
    expect(await ui.findAll({ type: 'Text', text: /^Why:/ })).toHaveLength(3)
    // One box, so exactly one Input, and no Add button of the mod's own.
    expect(await ui.findAll({ type: 'Input' })).toHaveLength(1)
    expect(await ui.find({ type: 'Button', key: 'add' })).toBeUndefined()
    // Only the two type buttons at the top: no By Claude filter.
    expect(await ui.find({ type: 'Button', key: 'only-claude' })).toBeUndefined()
    await ui.unmount()
  }
})

test('Done, Delete and Ask now still work', async ($, on) => {
  mock.store(on, { items: SEED })
  const filled: string[] = []
  on('session.cwd', () => ({ value: '/home/me/my-project' }))
  on('prompt.read', () => ({ value: { text: '', cursor: 0 } }))
  on('prompt.fill', (_, e) => {
    filled.push(e.text)
    return { isFilled: true }
  })
  const ui = await $.ui.mount(pane(48))
  await ui.press({ key: 'done-todo1' })
  await ui.press({ key: 'del-nowhy' })
  await ui.press({ key: 'ask-long' })
  expect((await ui.find({ type: 'Text', text: /^▾ To-dos/ }))?.text).toContain('(0)')
  expect(await ui.find({ type: 'Text', text: /What is a lint rule/ })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'ask-long' })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /^▾ Questions for Claude/ }))?.text).toContain('(0)')
  expect(filled[0]).toContain('review the proof')
  expect(filled[0]).toContain('Start a separate session in my reminders folder')
  await ui.press({ key: 'toggle-done' })
  expect(await ui.find({ type: 'Text', text: /test item/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /review the proof/ })).toBeDefined()
  await ui.unmount()
})

test('one box: line 1 is the reminder, line 2 the Why', async ($, on) => {
  mock.store(on, { items: [] })
  const ui = await $.ui.mount(pane(48))
  await ui.press({ key: 'kind-todo' })
  await ui.input({ key: 'text-0', text: 'buy strings\nold ones are dead', kind: 'submit' })
  expect((await ui.find({ type: 'Text', text: /^▾ To-dos/ }))?.text).toContain('(1)')
  expect(await ui.find({ type: 'Text', text: /^buy strings$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Why: old ones are dead$/ })).toBeDefined()
  await ui.unmount()
})

test('one line only saves with no Why; blank saves nothing', async ($, on) => {
  mock.store(on, { items: [] })
  const ui = await $.ui.mount(pane(48))
  await ui.input({ key: 'text-0', text: '   \n  ', kind: 'submit' })
  expect((await ui.find({ type: 'Text', text: /^▾ Questions for Claude/ }))?.text).toContain('(0)')
  await ui.input({ key: 'text-0', text: 'what is lint?', kind: 'submit' })
  expect((await ui.find({ type: 'Text', text: /^▾ Questions for Claude/ }))?.text).toContain('(1)')
  expect(await ui.findAll({ type: 'Text', text: /^Why:/ })).toHaveLength(0)
  await ui.unmount()
})


test('the appearance dropdown switches looks and keeps every reminder', async ($, on) => {
  mock.store(on, { items: SEED })
  const ui = await $.ui.mount(pane(48))
  const picker = await ui.find({ type: 'Select', key: 'appearance' })
  expect(picker?.props).toMatchObject({
    value: 'espresso',
    options: [
      { value: 'espresso', label: 'Espresso' },
      { value: 'terminal', label: 'Terminal' },
    ],
  })
  expect(await ui.find({ type: 'Button', key: 'appearance' })).toBeUndefined()
  await ui.select({ key: 'appearance', value: 'terminal' })
  expect((await ui.find({ type: 'Select', key: 'appearance' }))?.props).toMatchObject({ value: 'terminal' })
  const title = await ui.find({ type: 'Text', text: /^What is a lint rule\?$/ })
  expect(title?.props).toMatchObject({ mono: false, color: '#f2f2f2' })
  expect((await ui.find({ type: 'Text', text: /^▾ Questions for Claude/ }))?.text).toContain('(2)')
  expect((await ui.find({ type: 'Text', text: /^▾ By Claude/ }))?.text).toContain('(1)')
  expect((await ui.find({ type: 'Text', text: /^▾ To-dos/ }))?.text).toContain('(1)')
  // At a narrow width everything is still there.
  await ui.redraw({ ...pane(28).props, bodyColumns: 28 })
  expect(await ui.find({ type: 'Text', text: /without cutting anything off at all/ })).toBeDefined()
  // And back to Espresso.
  await ui.select({ key: 'appearance', value: 'espresso' })
  expect((await ui.find({ type: 'Select', key: 'appearance' }))?.props).toMatchObject({ value: 'espresso' })
  await ui.unmount()
})

test('a saved Code Rain pick, now retired, opens as Espresso', async ($, on) => {
  mock.store(on, { items: SEED, appearance: 'rain' })
  const ui = await $.ui.mount(pane(48))
  expect((await ui.find({ type: 'Select', key: 'appearance' }))?.props).toMatchObject({ value: 'espresso' })
  expect(await ui.find({ type: 'Button', key: 'ask-nowhy' })).toBeDefined()
  await ui.unmount()
})

test('Ask now fills the prompt box with a request for a session in the reminders folder', { options: { remindersFolder: '/home/me/notes/reminders' } }, async ($, on) => {
  mock.store(on, { items: SEED })
  const sent: string[] = []
  const filled: string[] = []
  on('prompt.read', () => ({ value: { text: 'half-typed', cursor: 10 } }))
  on('prompt.fill', (_, e) => {
    filled.push(`${e.mode ?? 'replace'}:${e.text}`)
    return { isFilled: true }
  })
  on('prompt.submit', (_, e) => {
    sent.push(e.text)
    return { text: e.text }
  })
  const closed: string[] = []
  on('ui.close', (_, e) => {
    closed.push(e.id)
    return { value: undefined }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/home/me/my-project', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount(pane(48))
  // The request goes after what was typed, and nothing is sent.
  await ui.press({ key: 'ask-nowhy' })
  // The pane stays open.
  expect(closed).toEqual([])
  expect(filled[0]).toContain('append:')
  expect(filled[0]).toContain('Start a separate session in my reminders folder (/home/me/notes/reminders)')
  expect(filled[0]).toContain('detach it')
  expect(filled[0]).toContain('What is a lint rule?')
  // Short: where it came from as a note, no paths or transcript.
  expect(filled[0]).toContain('in a no-folder session')
  expect(filled[0]).not.toContain('C:/x')
  expect(filled[0]).not.toContain('transcript')
  expect(sent).toHaveLength(0)
  await ui.unmount()
})

test('a section heading folds its cards away and back', async ($, on) => {
  mock.store(on, { items: SEED })
  const ui = await $.ui.mount(pane(48))
  expect(await ui.find({ type: 'Text', text: /What is a lint rule/ })).toBeDefined()
  await ui.press({ key: 'fold-questions-for-claude' })
  expect(await ui.find({ type: 'Text', text: /What is a lint rule/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /Questions for Claude/ }))?.text).toContain('▸')
  // The other sections stay open.
  expect(await ui.find({ type: 'Text', text: /^test item$/ })).toBeDefined()
  await ui.press({ key: 'fold-questions-for-claude' })
  expect(await ui.find({ type: 'Text', text: /What is a lint rule/ })).toBeDefined()
  await ui.unmount()
})

test('Edit opens the reminder in a box; Save changes it, Cancel and a blank first line keep it', async ($, on) => {
  mock.store(on, { items: SEED })
  const ui = await $.ui.mount(pane(48))
  // The box opens holding the reminder, with the Why on the second line.
  await ui.press({ key: 'edit-todo1' })
  expect((await ui.find({ type: 'Input', key: 'edit-box-todo1' }))?.props.value).toBe('test item\njust testing')
  await ui.input({ key: 'edit-box-todo1', text: 'test item, now edited\njust testing, with more thoughts', kind: 'submit' })
  expect(await ui.find({ type: 'Input', key: 'edit-box-todo1' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^test item, now edited$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Why: just testing, with more thoughts$/ })).toBeDefined()
  // Cancel leaves it as it was.
  await ui.press({ key: 'edit-nowhy' })
  await ui.press({ key: 'cancel-nowhy' })
  expect(await ui.find({ type: 'Input', key: 'edit-box-nowhy' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^What is a lint rule\?$/ })).toBeDefined()
  // A blank first line keeps the reminder rather than deleting it.
  await ui.press({ key: 'edit-nowhy' })
  await ui.input({ key: 'edit-box-nowhy', text: '  ', kind: 'submit' })
  expect(await ui.find({ type: 'Text', text: /^What is a lint rule\?$/ })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /^▾ Questions for Claude/ }))?.text).toContain('(2)')
  await ui.unmount()
})

test('the band above the prompt counts what is open in each section and opens the pane', { options: { projectFolders: '' } }, async ($, on) => {
  mock.store(on, { items: SEED })
  const opened: string[] = []
  on('ui.open', (_, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  const band = await $.ui.mount({
    plugin: 'reminders',
    component: 'AbovePrompt',
    surface: 'desktop',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, rows: 10 },
  } as never)
  expect((await band.find({ type: 'Text', text: /Ask Claude/ }))?.text).toBe('☰ Ask Claude (2)   From Claude (1)   To-dos (1)')
  await band.press({ key: 'open-reminders' })
  expect(opened).toEqual(['reminders'])
  await band.unmount()
})

test('Unsaved work: projects with uncommitted changes or unpushed commits get a card, and a count in the band', { options: { projectFolders: '/work/alpha; /work/beta; /work/gamma', remindersFolder: '/work/reminders' } }, async ($, on) => {
  mock.store(on, { items: [] })
  const clock = mock.clock(on)
  const asked: string[] = []
  on('process.run', (_, e) => {
    asked.push(e.argv.join(' '))
    const folder = e.argv[2]
    // beta has nothing uncommitted but 2 commits not pushed; gamma has nothing at all.
    if (e.argv[3] === 'rev-list') return { value: { exitCode: 0, stdout: folder === '/work/beta' ? '2\n' : '0\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    return { value: { exitCode: 0, stdout: folder === '/work/alpha' ? ' M README.md\n?? notes.txt\n' : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  // Claude Code's transcripts: the newer session edited README.md; notes.txt
  // was changed by hand.
  const listed: string[] = []
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  on('fs.list', (_, e) => {
    const path = String(e.path).replace(/\\/g, '/')
    listed.push(path)
    if (path.endsWith('/.claude/projects')) return { value: [{ name: '-work-alpha', kind: 'dir', size: 0, mtimeMs: 0, isLink: false }] }
    return {
      value: [
        { name: 'old.jsonl', kind: 'file', size: 50, mtimeMs: Date.now() - 40 * 24 * 3600000, isLink: false },
        { name: 'new.jsonl', kind: 'file', size: 80, mtimeMs: Date.now() - 2 * 3600000, isLink: false },
      ],
    }
  })
  on('fs.read', () => ({
    value:
      '{"type":"custom-title","customTitle":"Fix the \\"parser\\"","sessionId":"x"}\n' +
      '{"type":"tool_use","name":"Edit","input":{"file_path":"/work/alpha/README.md","old_string":"a"}}\n',
  }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/work/alpha', surface: 'desktop', isInteractive: true })
  // The check runs in the background once the session starts.
  await clock.settle()
  const ui = await $.ui.mount(pane(48))
  expect(asked).toContain('git -C /work/alpha status --short')
  expect(asked).toContain('git -C /work/beta status --short')
  expect(asked).toContain('git -C /work/beta rev-list --count @{upstream}..HEAD')
  expect((await ui.find({ type: 'Text', text: /Unsaved work/ }))?.text).toContain('(2)')
  expect(await ui.find({ type: 'Text', text: /^alpha$/ })).toBeDefined()
  expect(listed[0]).toMatch(/\/home\/me\/\.claude\/projects$/)
  expect((await ui.find({ type: 'Text', text: /^Edited in:/ }))?.text).toBe('Edited in: Fix the "parser" · 2h ago (1 file)')
  expect((await ui.find({ type: 'Text', text: /^Not edited by Claude:/ }))?.text).toBe('Not edited by Claude: 1 file')
  expect(await ui.find({ type: 'Text', text: /README/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^beta$/ })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /not pushed to GitHub/ }))?.text).toBe('2 commits not pushed to GitHub')
  expect(await ui.find({ type: 'Text', text: /gamma/ })).toBeUndefined()
  const band = await $.ui.mount({
    plugin: 'reminders',
    component: 'AbovePrompt',
    surface: 'desktop',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, rows: 10 },
  } as never)
  expect((await band.find({ type: 'Text', text: /Ask Claude/ }))?.text).toContain('Unsaved work (2)')
  await band.unmount()
  await ui.unmount()
})

test('Ask now writes a Windows reminders folder with backslashes, as the app expects', { options: { remindersFolder: 'C:/Users/me/Reminders' } }, async ($, on) => {
  mock.store(on, { items: SEED })
  const filled: string[] = []
  on('prompt.read', () => ({ value: { text: '', cursor: 0 } }))
  on('prompt.fill', (_, e) => {
    filled.push(e.text)
    return { isFilled: true }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: 'C:/work', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount(pane(48))
  await ui.press({ key: 'ask-nowhy' })
  expect(filled[0]).toContain('(C:\\Users\\me\\Reminders)')
  expect(filled[0]).toContain('there:\n\nReminder: What is a lint rule?')
  await ui.unmount()
})
