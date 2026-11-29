// The design-in-code plugin: a button above the message box that opens the design
// canvas for the project this session is in.
//
// For each project in the session's folder that the canvas can show (a React app, a
// site of HTML pages, or anything with a design-in-code.config.json) there's a button.
// A press starts the canvas, then the app's dev server if it has one and it isn't
// running, then opens the canvas in Chrome (or the default browser). Where there's no
// such project it shows nothing.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Canvas } from '../types'

const CONFIG = 'design-in-code.config.json'
const FIRST_PORT = 4100

const canvas = atom(
  { plugin: 'design-in-code', key: 'canvas' } as const,
  { projects: [], status: 'idle', opening: null, message: null } as Canvas,
  { shape: 'canvas-2' },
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

// "coaching-site" → "Coaching site", "@acme/web-app" → "Web app"
const pretty = (name: string) => {
  const words = name.replace(/^@[^/]+\//, '').replace(/[-_]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}
// Folders that hold a site's pages, named for that rather than for the project
const GENERIC = new Set(['site', 'public', 'www', 'docs', 'web', 'html', 'pages', 'src'])
const APP_DEPS = /"(react|react-native|next|expo|vite|react-scripts)"\s*:/

// The projects in the session's folder the canvas can show: anything with a config, a
// React app, or a site of HTML pages (an index.html outside any package)
async function look($: EngineInterface): Promise<void> {
  if (isLooking) return
  isLooking = true
  hasLooked = true
  try {
    // The session's project folder, where it started: a shell's cd doesn't move it
    const cwd = await $.session.root()
    const prune = "\\( -name node_modules -o -name .git -o -name dist -o -name build -o -name .claude -o -name .next -o -name .expo \\) -prune"
    const found = await shell($,
      `find . -maxdepth 5 ${prune} -o \\( -name ${CONFIG} -o -name package.json -o -name index.html \\) -print 2>/dev/null | head -200`, cwd)
    const files = found.stdout.split('\n').map(f => f.trim().replace(/^\.\//, '')).filter(Boolean)
    const dirOf = (f: string) => (f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '')
    const abs = (d: string) => (d ? `${cwd}/${d}` : cwd)
    const packages = new Set(files.filter(f => f.endsWith('package.json')).map(dirOf))
    const inPackage = (d: string) => [...packages].some(p => p === '' || d === p || d.startsWith(`${p}/`))
    const projects = new Map<string, string>() // folder → label

    for (const f of files.filter(f => f.endsWith(CONFIG))) {
      let label = ''
      try { label = (JSON.parse(await $.fs.read(abs(f))) as { name?: string }).name ?? '' } catch { label = '' }
      const d = dirOf(f)
      projects.set(d, label || pretty(d.split('/').pop() || 'Project'))
    }
    for (const d of packages) {
      if ([...projects.keys()].some(p => p === d)) continue
      let text = ''
      try { text = await $.fs.read(abs(d ? `${d}/package.json` : 'package.json')) } catch { continue }
      if (!APP_DEPS.test(text)) continue
      let label = ''
      try { label = (JSON.parse(text) as { name?: string }).name ?? '' } catch { label = '' }
      projects.set(d, pretty(label || d.split('/').pop() || 'App'))
    }
    for (const f of files.filter(f => f.endsWith('index.html'))) {
      const site = dirOf(f)
      if (inPackage(site)) continue
      // A site in "site/" belongs to the folder around it
      const parts = site.split('/')
      const last = parts[parts.length - 1] ?? ''
      const d = parts.length > 1 && GENERIC.has(last) ? parts.slice(0, -1).join('/') : site
      if ([...projects.keys()].some(p => p === d || site.startsWith(`${p}/`))) continue
      projects.set(d, pretty(d.split('/').pop() || 'Site'))
    }
    const list = [...projects].map(([d, label]) => ({ dir: abs(d).replace(/\/$/, ''), label })).slice(0, 4)
    await update($, canvas, (c): Canvas => ({ ...c, projects: list }))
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

async function openCanvas($: EngineInterface, project: string): Promise<void> {
  const now = await read($, canvas)
  if (now.status === 'working') return
  await update($, canvas, (c): Canvas => ({ ...c, opening: project }))
  try {
    // The canvas first: it reads the project, config or not, and says how to run the app
    await say($, 'Starting the canvas…')
    const port = await canvasPort($, project)
    const told = await $.process.run(['curl', '-s', '-m', '3', `http://127.0.0.1:${port}/__dic/config`], { timeoutMs: 6000 })
    const config = JSON.parse(told.stdout) as { url?: string; start?: string; serve?: string }
    if (!config.serve && config.url && !(await answers($, config.url)) && config.start) {
      await say($, 'Starting the app…')
      keepRunning($, config.start, project)
      if (!(await waitFor($, config.url, 120))) {
        await say($, `The app didn't start at ${config.url}; opening the canvas anyway`)
      }
    }
    await openInBrowser($, `http://localhost:${port}/__dic/`)
    await say($, null, 'idle')
  } catch (err) {
    await say($, `Couldn't open the canvas: ${err instanceof Error ? err.message : String(err)}`, 'idle')
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await update($, canvas, (c): Canvas => ({ ...c, status: 'idle', opening: null, message: null }))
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
    if (!c.projects.length || e.props.hasSurvey) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const one = c.projects.length === 1
    return (
      <Box flexDirection="row" justifyContent="flex-end" alignItems="center" gap="sm">
        {c.message ? <Text dimColor>{c.message}</Text> : null}
        {c.projects.map(p => (
          <Button
            key={`design-canvas:${p.dir}`}
            label={c.status === 'working' && c.opening === p.dir ? 'Opening…' : one ? 'Design canvas' : `Canvas: ${p.label}`}
            onPress={() => openCanvas($, p.dir)}
          />
        ))}
      </Box>
    )
  })
}
