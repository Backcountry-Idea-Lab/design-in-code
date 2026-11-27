export type Canvas = {
  /** What the session's folder holds: an app set up for the canvas, an app not set up yet, or neither */
  kind: 'configured' | 'app' | 'none'
  /** The folder with design-in-code.config.json, when there is one */
  project: string | null
  /** What the button is doing */
  status: 'idle' | 'working'
  /** A short line beside the button: what's happening, or what went wrong */
  message: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'design-in-code': { canvas: Shaped<Canvas> }
  }
}
