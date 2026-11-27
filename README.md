# Design in code

A live design canvas of every screen in your app, laid out as its user flows, where
everything you select maps back to the line of code that made it.

The screens aren't pictures. Each one is your app, running, so when you change the code
every screen updates within a second or two, and states (an open sheet, a step part-way
through a flow) stay where they are.

- **Every screen, every key state.** Your config lists the screens and how to step each
  one into a state: tap this, type that.
- **Laid out as flows.** First launch, the main journey, settings: each a row, in order.
- **Select anything.** See the file and line that made it, everywhere else that line
  appears across your screens, what it sits inside, and its size, type and colours.
- **Interact.** Switch modes to use the app in place.

## How it works

Design in code has a **core** that works for any project that runs in a browser, and an
**adapter** per kind of code that maps elements back to their source.

- The core runs a small local server. It shows the canvas, and serves your app's own dev
  server through the same address, so the canvas can reach inside every screen.
- An adapter tags each element with where it came from, as a `data-dic` attribute:
  `data-dic="src/app/index.tsx:63:11"`. The core reads only that attribute, so any
  framework can be added by writing an adapter for it.

| Adapter | Covers | Status |
| --- | --- | --- |
| React | React Native / Expo (web preview), React for the web | Expo tested; React web expected to work, not yet tested |

A project with no adapter still gets the live canvas, its flows and its states;
selecting an element just can't name its source line yet.

## Quick start

You need Node 18 or later, and your app's dev server running.

1. Add a `design-in-code.config.json` to your project (see [Config](#config)).
2. Add the React adapter to your build, in development only (see [React](#react)).
3. Start the canvas, pointing it at your project folder:

   ```bash
   node path/to/design-in-code/bin/design-in-code.mjs path/to/your-project
   ```

4. Open <http://localhost:4100/__dic/>.

`--port` picks another port for the canvas.

### Using the canvas

| Do this | To |
| --- | --- |
| `V` | Select elements |
| `I` | Interact: use the app |
| Scroll, or drag the background | Pan |
| Hold space and drag | Pan from anywhere, over screens too |
| Pinch, or ⌘/Ctrl + scroll | Zoom |
| ⌘ + / ⌘ − / ⌘ 0 | Zoom in, out, to 100% |
| ⇧ 1 | Fit every screen |
| ⌥-click | Select the parent of the selection |
| Esc, or click the background | Clear the selection |

## Config

`design-in-code.config.json`, in your project's folder:

```json
{
  "name": "My app",
  "url": "http://localhost:8081",
  "device": { "width": 390, "height": 844 },
  "storage": {
    "onboarded": true
  },
  "flows": [
    {
      "title": "First launch",
      "description": "Optional line under the title",
      "screens": [
        { "id": "welcome", "title": "Welcome", "path": "/welcome" },
        { "id": "welcome-search", "title": "Welcome", "state": "Searching", "path": "/welcome",
          "steps": [{ "type": "whis", "into": "Search" }] }
      ]
    }
  ]
}
```

| Key | What it is |
| --- | --- |
| `name` | The project's name, shown in the canvas |
| `url` | Where your app's dev server runs |
| `device` | The size of each screen's frame, in CSS pixels (default 390 × 844) |
| `storage` | Values put in `localStorage` before any screen loads; objects are saved as JSON. Use it to skip onboarding, pick an account, and so on |
| `flows` | Rows of screens, in order, each with a `title` and an optional `description`; `"connected": false` drops the arrows between them |

Each screen:

| Key | What it is |
| --- | --- |
| `id` | Unique on the canvas |
| `title` | The screen's name |
| `state` | Which state this is, shown beside the name |
| `path` | The address within the app, with any query (`/lingo?term=Pow`) |
| `steps` | What to do, in order, once the screen has loaded |

Steps:

| Step | Does |
| --- | --- |
| `{ "click": "Change" }` | Presses the element that reads exactly this text |
| `{ "press": "css selector" }` | Presses the first element that matches |
| `{ "type": "whis", "into": "Search" }` | Types into the field with this placeholder or label |
| `{ "scroll": 600 }` | Scrolls the screen's main scroller to this point |
| `{ "wait": 500 }` | Waits, in milliseconds |

Each step can take `"after": ms`, how long to wait once it's done (default 350). A step
that fails shows on that screen's frame.

Every screen shares one browser storage, since they run at one address. States that need
different stored values can't sit side by side yet.

## React

The React adapter is a Babel plugin. Add it in development only, so release builds are
untouched.

### Expo / React Native

`babel.config.js` in your app:

```js
module.exports = function (api) {
  api.cache.using(() => process.env.NODE_ENV);
  const plugins = [];
  if (process.env.NODE_ENV !== 'production') {
    try {
      plugins.push(require.resolve('path/to/design-in-code/adapters/react/babel-plugin.cjs'));
    } catch {
      // Not on this machine: build as usual
    }
  }
  return { presets: ['babel-preset-expo'], plugins };
};
```

Then start the dev server once with its cache cleared, `npx expo start --web --clear`, so
every file is built with the plugin.

### React for the web (Vite)

```js
// vite.config.js
import react from '@vitejs/plugin-react';

export default ({ mode }) => ({
  plugins: [
    react({
      babel: {
        plugins: mode === 'development' ? ['path/to/design-in-code/adapters/react/babel-plugin.cjs'] : [],
      },
    }),
  ],
});
```

Plugin options: `root`, the folder paths are written from (default: the project's), and
`reactNative`, `true` or `false` to force how components are tagged (default: per file).

## Writing an adapter

An adapter adds `data-dic="path/to/file:line:column"` to the elements a page draws, in
development only. Paths are relative to the project folder. That's all the core reads.

## Coming next

- Drag to reorder, nudge spacing and move between containers
- An inspector that edits spacing, colour, type and text, snapped to your design tokens
- A review queue: edits collect as proposed code changes you look over and apply together
- Adapters beyond React

## License

[MIT](LICENSE)
