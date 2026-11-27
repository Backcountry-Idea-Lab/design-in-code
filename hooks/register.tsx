// The design-in-code plugin: a button above the message box that opens the design
// canvas for the project this session is in.
//
// In a project with a design-in-code.config.json it starts the app's dev server (from
// the config's "start") and the canvas, then opens the canvas in Chrome (or the
// default browser). In an app that isn't set up yet, it asks Claude to set it up.
// Anywhere else it shows nothing.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Canvas } from '../types'

const CONFIG = 'design-in-code.config.json'
const FIRST_PORT = 4100

const canvas = atom(
  { plugin: 'design-in-code', key: 'canvas' } as const,
  { kind: 'none', project: null, status: 'idle', message: null } as Canvas,
  { shape: 'canvas-1' },
)

// The module's own: servers it started live as long as it does
let isLooking = false
let hasLooked = false
const running = new Map<string, number>() // project folder → canvas port

// Runs a command in a login shell, so it finds node and npm where the person's own
// terminal does
async function shell($: EngineInterface, command: string, cwd: string, timeoutMs = 10_000) {
  let sh = '/bin/bash'
  try {
    await $.fs.stat('/bin/zsh')
    sh = '/bin/zsh'
  } catch {
    sh = '/bin/bash'
  }
  return $.process.run([sh, '-lc', command], { cwd, timeoutMs })
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

// Whether something answers at a URL
async function answers($: EngineInterface, url: string): Promise<boolean> {
  try {
    const r = await $.process.run(['curl', '-s', '-o', '/dev/null', '-m', '2', '-w', '%{http_code}', url], { timeoutMs: 5000 })
    return /^[23]/.test(r.stdout.trim())
  } catch {
    return false
  }
}

async function waitFor($: EngineInterface, url: string, seconds: number): Promise<boolean> {
  for (let i = 0; i < seconds; i++) {
    if (await answers($, url)) return true
    await $.clock.sleep(1000)
  }
  return false
}

// What the session's folder holds: a project set up for the canvas, an app that could
// be, or neither
async function look($: EngineInterface): Promise<void> {
  if (isLooking) return
  isLooking = true
  hasLooked = true
  try {
    // The session's project folder, where it started: a shell's cd doesn't move it
    const cwd = await $.session.root()
    const skip = "-not -path '*/node_modules/*' -not -path '*/.git/*'"
    const found = await shell($, `find . -maxdepth 5 -name ${CONFIG} ${skip} 2>/dev/null | head -1`, cwd)
    const config = found.stdout.trim()
    if (config) {
      const project = `${cwd}/${config.replace(/^\.\//, '').replace(new RegExp(`/?${CONFIG}$`), '')}`.replace(/\/$/, '')
      await update($, canvas, (c): Canvas => ({ ...c, kind: 'configured', project }))
      return
    }
    const app = await shell($,
      `find . -maxdepth 4 -name package.json ${skip} 2>/dev/null | head -40 | xargs grep -l -E '"(react|react-native|next|expo|vite)"[[:space:]]*:' 2>/dev/null | head -1`, cwd)
    await update($, canvas, (c): Canvas => ({ ...c, kind: app.stdout.trim() ? 'app' : 'none', project: null }))
  } catch {
    // Nothing found is the same as nothing there
  } finally {
    isLooking = false
  }
}

// Keeps a long-running command going for as long as this module is loaded
function keepRunning($: EngineInterface, command: string, cwd: string) {
  void (async () => {
    let sh = '/bin/bash'
    try {
      await $.fs.stat('/bin/zsh')
      sh = '/bin/zsh'
    } catch {
      sh = '/bin/bash'
    }
    try {
      for await (const _ of $.process.spawn({ argv: [sh, '-lc', command], cwd })) {
        // Its output isn't needed: the canvas shows the app
      }
    } catch {
      // It stopped; the next press starts it again
    }
  })()
}

async function say($: EngineInterface, message: string | null, status: Canvas['status'] = 'working') {
  await update($, canvas, (c): Canvas => ({ ...c, message, status }))
}

// The canvas's own server for this project: one already answering, or a new one
async function canvasPort($: EngineInterface, project: string): Promise<number> {
  const known = running.get(project)
  if (known && (await answers($, `http://127.0.0.1:${known}/__dic/config`))) return known
  for (let port = FIRST_PORT; port < FIRST_PORT + 20; port++) {
    const url = `http://127.0.0.1:${port}/__dic/config`
    if (await answers($, url)) {
      // Taken: by this project's canvas, which can be used, or by something else
      const r = await $.process.run(['curl', '-s', '-m', '2', url], { timeoutMs: 5000 }).catch(() => null)
      try {
        if (r && JSON.parse(r.stdout).root === project) {
          running.set(project, port)
          return port
        }
      } catch {
        // Not a canvas
      }
      continue
    }
    if (await answers($, `http://127.0.0.1:${port}/`)) continue
    // The canvas needs its one dependency installed once, inside the plugin's folder
    const root = $.plugin.root
    try {
      await $.fs.stat(`${root}/node_modules/@babel/parser/package.json`)
    } catch {
      await say($, 'Installing the canvas (once)…')
      const installed = await shell($, 'npm install --omit=dev --no-audit --no-fund', root, 180_000)
      if (installed.exitCode !== 0) throw new Error("couldn't install the canvas's dependency with npm")
    }
    keepRunning($, `node ${quote(`${root}/bin/design-in-code.mjs`)} ${quote(project)} --port ${port}`, project)
    if (!(await waitFor($, url, 15))) throw new Error("the canvas didn't start")
    running.set(project, port)
    return port
  }
  throw new Error('no free port for the canvas between 4100 and 4119')
}

// Opens a page in Chrome when it's installed, else in the default browser
async function openInBrowser($: EngineInterface, url: string): Promise<void> {
  const { sysname } = await $.session.machine()
  const tries: string[][] =
    sysname === 'Darwin' ? [['open', '-a', 'Google Chrome', url], ['open', url]]
    : sysname === 'Windows_NT' ? [['cmd', '/c', 'start', 'chrome', url], ['cmd', '/c', 'start', '', url]]
    : [['google-chrome', url], ['xdg-open', url]]
  for (const argv of tries) {
    const r = await $.process.run(argv, { timeoutMs: 10_000 }).catch(() => null)
    if (r && r.exitCode === 0) return
  }
  throw new Error(`couldn't open a browser; the canvas is at ${url}`)
}

async function openCanvas($: EngineInterface): Promise<void> {
  const now = await read($, canvas)
  if (now.status === 'working' || !now.project) return
  const project = now.project
  try {
    await say($, 'Checking the app…')
    const config = JSON.parse(await $.fs.read(`${project}/${CONFIG}`)) as { url?: string; start?: string; name?: string }
    if (config.url && !(await answers($, config.url))) {
      if (config.start) {
        await say($, 'Starting the app…')
        keepRunning($, config.start, project)
        if (!(await waitFor($, config.url, 120))) {
          await say($, `The app didn't start at ${config.url}; opening the canvas anyway`)
        }
      }
    }
    await say($, 'Starting the canvas…')
    const port = await canvasPort($, project)
    await openInBrowser($, `http://localhost:${port}/__dic/`)
    await say($, null, 'idle')
  } catch (err) {
    await say($, `Couldn't open the canvas: ${err instanceof Error ? err.message : String(err)}`, 'idle')
  }
}

async function setUp($: EngineInterface): Promise<void> {
  const root = $.plugin.root
  await $.prompt.submit({
    text: [
      'Set up design-in-code for this project, so its screens show on the design canvas.',
      `The tool is at ${root}; read ${root}/README.md first.`,
      `Write a ${CONFIG} in the app's folder with its screens, their key states and its user flows,`,
      'add the adapter for this kind of code in development only, and give the config a "start" with the command that runs the app\'s web dev server.',
      'Ask me about anything you would otherwise guess, like which states matter.',
    ].join(' '),
  })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await update($, canvas, (c): Canvas => ({ ...c, status: 'idle', message: null }))
    void look($)
    return started
  })

  // A turn may have set the project up, or moved the session: look again
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    void look($)
    return done
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    // Loaded into a session already under way: look at the folder now
    if (!hasLooked) void look($)
    const c = await read($, canvas)
    if (c.kind === 'none' || e.props.hasSurvey) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const isSetUp = c.kind === 'configured'
    return (
      <Box flexDirection="row" justifyContent="flex-end" alignItems="center" gap="sm">
        {c.message ? <Text dimColor>{c.message}</Text> : null}
        <Button
          key="design-canvas"
          label={c.status === 'working' ? 'Opening…' : isSetUp ? 'Design canvas' : 'Set up design canvas'}
          onPress={() => (isSetUp ? openCanvas($) : setUp($))}
        />
      </Box>
    )
  })
}
