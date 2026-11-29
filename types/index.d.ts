export type Project = {
  /** The project's folder, absolute */
  dir: string
  /** What the button calls it, when there's more than one */
  label: string
}

export type Canvas = {
  /** The projects the canvas can show, in the session's folder */
  projects: Project[]
  /** What the buttons are doing */
  status: 'idle' | 'working'
  /** The project being opened */
  opening: string | null
  /** A short line beside the buttons: what's happening, or what went wrong */
  message: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'design-in-code': { canvas: Shaped<Canvas> }
  }
}
