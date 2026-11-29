# Design in code

A live design canvas of every screen in your app, laid out as its user flows, where
everything you select maps back to the line of code that made it.

The screens aren't pictures. Each one is your app, running, so when you change the code
every screen updates within a second or two, and states (an open sheet, a step part-way
through a flow) stay where they are.

- **No setup.** In a React app or a site of HTML pages, the canvas finds the screens
  itself and maps what you select to your code with nothing added to the project.
- **Every screen, every key state.** An optional config adds states, each stepped into
  from a screen: tap this, type that.
- **Laid out as flows.** First launch, the main journey, settings: each a row, in order.
- **Select anything.** See the file and line that made it, everywhere else that line
  appears across your screens, what it sits inside, and its size, type and colours.
- **Edit it.** Spacing, colour, text style, font size and radius, snapped to your design
  tokens: pick `space.gutter` or `colors.secondary` and that's what goes in the code.
- **Rewrite it.** Double-click any words on a screen to edit them in place. The change
  goes where the words are written: in the JSX, in a strings file, or where a component
  was given them as a prop.
- **Move it.** Drag the selection among its neighbours, or nudge it with the arrow keys,
  and the code's order or margins follow.
- **Review before it lands.** Every edit previews on the screens at once and waits in
  the Changes list as a small diff. Apply them together, or discard any.
- **Export it.** Pick screens and save them as PNG or JPEG (1x to 4x) or as vector SVG,
  into the project, for documentation that lives with the code.
- **Interact.** Switch modes to use the app in place.

## How it works

Design in code has a **core** that works for any project that runs in a browser, and an
**adapter** per kind of code that maps elements back to their source.

- The core runs a small local server. It shows the canvas, and serves your app's own dev
  server through the same address, so the canvas can reach inside every screen.
- Each element is labelled with where it came from, as a `data-dic` attribute:
  `data-dic="src/app/index.tsx:63:11"`. For React, the canvas reads this from React's
  own development records and the dev server's source maps, so the project needs no
  change. Another framework can be added by labelling its elements the same way.

- An adapter can also edit code. The React adapter changes only the characters an edit
  needs (it never reformats a file), checks the result still parses, and refuses an edit
  it can't make cleanly, saying why.

| Adapter | Covers | Status |
| --- | --- | --- |
| React | React Native / Expo (web preview), React for the web; React 18 and 19 | Expo tested; React web expected to work, not yet tested |
| HTML | Sites written as HTML files with CSS in `<style>` blocks, no build step | Tested |

A project with no adapter still gets the live canvas, its flows and its states;
selecting an element just can't name its source line or edit it yet.

## Install the button

Design in code is also a Claude Code plugin. Installed, it puts a **Design canvas**
button above the message box in any project with a React app or a site of HTML pages
in it: press it to start the canvas and, if it isn't running, the app, and open the
canvas in Chrome (or your default browser, without Chrome). Nothing needs setting up
first. A folder with several projects gets a button for each (**Canvas: Coaching
site**); elsewhere it shows nothing.

In Claude Code in a terminal, at its prompt:

```
/plugin install design-in-code --marketplace Backcountry-Idea-Lab/design-in-code
```

Answer `y` to add the marketplace, then pick where to install it (for you, in every
project, is the usual choice).

In the Claude desktop app, `/plugin` opens plugin settings instead. Ask Claude in a Code
session to install it for you, or run these in a terminal (`claude` being the Claude Code
command):

```bash
claude plugin marketplace add Backcountry-Idea-Lab/design-in-code
```

```bash
claude plugin install design-in-code@design-in-code --scope user
```

The button appears in sessions started after that. The first press installs the canvas's one dependency
inside the plugin's folder with npm.

Servers the button starts stop when the session ends.

## Quick start

You need Node 18 or later, and your app's dev server running.

1. In this folder, run `npm install` once.
2. Start the canvas, pointing it at your project folder:

   ```bash
   node path/to/design-in-code/bin/design-in-code.mjs path/to/your-project
   ```

3. Open <http://localhost:4100/__dic/>.

A config is optional; see [Config](#config) for what it adds.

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
| Drag the selection | Move it before or after a neighbour |
| ← ↑ → ↓ | Nudge the selection 1px (its margin in the code) |
| ⇧ + arrow | Nudge it 10px |
| ⌥ + arrow | Swap it with the neighbour before or after it |
| Esc, or click the background | Clear the selection |

### Editing

Select an element, then change a field in the inspector and press Return.

- **Edits go to** picks where a change is written: the element's own named style (like
  `styles.heading`, with how many elements share it), or *this element only*.
- **Fields** take a number, a colour, or a token's name (`space.gutter`,
  `colors.secondary`). Colour chips set a colour token in one click.
- **Text style** swaps the element's text token, like `type.title` for `type.body`.

Each edit appears on every screen at once, as a preview, and joins the **Changes** list
with its diff. **Apply** writes them all to your code, and the screens reload with it;
**Discard** drops one, or all. A newer edit to the same property replaces the older one.
The list is kept in your project's `.design-in-code/` folder, so add that folder to your
`.gitignore`.

### Editing text

Double-click words on a screen to edit them where they are; press Return to keep the
change, Shift-Return for a new line, Esc to cancel. The inspector's **Text** section shows
the same, with where the words live.

Words can be written in the JSX (`<Text>Skip</Text>`), as a string in the code, or in a
strings file (`t('skip')`, with `strings` in your config). When a component shows a prop
(`<Text>{label}</Text>`), the canvas follows it back to where the component is used on
that screen (`<TextLink label={t('allMountains')} />`) and edits it there.

- A string from a strings file changes everywhere it's used, and the preview shows that.
- Placeholders like `{amount}` must stay in the text: the app fills them in.
- Words that come from data, like a mountain's name, say so and can't be edited here.

### Exporting screens

Click a screen's name above its frame to pick it (⇧-click to add more, ⌘A for every
screen), then choose a format in the inspector and press **Export**.

- **PNG** or **JPEG**, at **1x**, **2x**, **3x** or **4x**: a 390-wide screen at 3x is
  1170 pixels wide.
- **SVG** is vector: text stays text and boxes stay shapes, with the page's images and
  the fonts its text uses embedded, so it looks the same wherever it's opened.
- Each screen is drawn on its own in a hidden Chrome, stepped into its state as on the
  canvas, with the config's saved data. A site's pages are drawn whole.
- Files go in the project's `design-exports/` folder (`exportDir` in a config names
  another), named by screen and size: `menu@2x.png`, `menu.svg`. Exporting again
  replaces them, so git keeps their history. The inspector lists what was saved.

Exporting needs Chrome, Chromium, Edge or Brave installed; `CHROME_PATH` points to one
somewhere else. A state that can't be reached (its step finds nothing to press) is
named in the list rather than exported.

### Moving with the keyboard

The arrow keys nudge the selection like in a design tool: 1px, or 10px with ⇧. In a
layout that stacks and flows, a nudge is margin, so ↑ and ↓ change `marginTop` and ← and
→ change `marginLeft`, written where **Edits go to** points. Presses close together become
one change, and nudging back to where the code has it drops the change.

⌥ + arrow swaps the selection with its neighbour, in the order you see on the screen.

Reordering works between elements written side by side in the same file. Something from
a list (`.map`), a condition, or another component can't swap with its neighbour there,
and the canvas says so.

React Native for the web gives plain style objects (like a `type.title` token that isn't
in a `StyleSheet`) priority over `StyleSheet` styles, whatever their order, while phones
follow the order. When an edit would look different on the web than on a phone because
of this, its entry in Changes says so.

## Config

Without a config, the canvas works out:

- **The name** from `package.json`.
- **How to run the app**: Expo on port 8081, Next.js on 3000, Vite on 5173, Create
  React App on 3000, else the `dev` or `start` script. The button runs it when nothing
  answers there.
- **The screens** from file-based routes: Expo Router's `app/` (or `src/app/`), Next.js's
  `app/**/page.tsx` or `pages/`. Routes that need a value (`[id]`) are left out. An app
  that sets its routes up in code gets the screens its home screen links to, and theirs,
  following links (`<a href>`) only: the canvas never presses buttons to explore, since
  a button can do something real.
- **The flows**: one row per top-level part of the address.

A site of HTML pages with no `package.json` is served by the canvas itself, from the
folder holding its `index.html`, and reloads when a file changes. Each page shows twice:
a desktop row (1280 wide) and a phone row (390 wide), in the order the home page's
links name them. Each frame is as tall as its whole page, so nothing below the fold is
hidden, and it follows the page when its height changes; scrolling over a frame pans the
canvas. `"fullPage": false` in a config (or on a flow or screen) keeps frames at screen
height, as app screens are; `true` makes an app's screens whole too.

A config adds what can't be worked out, or says otherwise: key states, your own flows,
saved data a screen needs to show (to skip onboarding, say), design tokens and a strings
file. Its keys win over what's found; a config that lists flows replaces the screens
found.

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
| `start` | The command that runs it, from the project's folder; the button runs it when nothing answers at `url` |
| `adapter` | Which adapter maps and edits code (default `"react"`); `false` for none |
| `exportDir` | Where exported screens are saved (default `design-exports`) |
| `tokens` | Where your design tokens are, to snap edits to (see below) |
| `strings` | Where your app's words are kept, if it has a strings file (see below) |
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

### Tokens

```json
"tokens": { "file": "src/lib/theme.ts", "space": "space", "color": "colors", "text": "type", "radius": "radius" }
```

`file` is the module that exports your tokens; each other key names the exported object
for that kind of token. Every key but `file` is optional. Values the canvas can read
(numbers, strings, simple sums, other tokens) are shown beside their names.

### Strings

```json
"strings": { "file": "src/lib/strings.ts", "functions": ["t"], "object": "en" }
```

`file` is the module that holds your words as an object of strings; `functions` are the
functions that look one up by its key (`t('skip')`); `object` names the object, when the
file has more than one (one per language, say).

Every screen shares one browser storage, since they run at one address. States that need
different stored values can't sit side by side yet.

## React

Nothing to add: in development, React records where each element was made (React 19's
element stacks, React 18's `_debugSource`), and the canvas maps those places to your files
with the source maps your dev server already serves.

A Babel plugin is included for builds that keep no such records. Its labels are used
instead of React's when they're there. Add it in development only, so release builds are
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

## HTML

For sites written as HTML files with their CSS in `<style>` blocks. The canvas labels
each element as it serves the page, so the files stay as they are.

- **Edits go to** lists the CSS rules that style the selection, as the page holds them
  (`.hero .btn`, `.btn`, a rule inside `@media (max-width: 560px)` when the frame is that
  narrow), and **This element only**, its `style` attribute. A rule with a class is
  picked unless you choose another.
- **On every page with the same rule** (on unless you turn it off) makes the change on
  each page whose copy of that rule says the same as this one, and Changes names those
  pages. Pages whose rule differs are left alone.
- **Tokens** are the CSS variables on `:root`: colours become colour chips, lengths
  join the spacing list, and picking one writes `var(--ink)`.
- **Text** edits the words in the HTML, escaping `<`, `>` and `&`. **Moving** reorders
  elements that sit side by side in the page.

The HTML adapter's config keys: `serve`, the folder to serve the pages from (found when
there's no config), and `adapter: "html"`.

## Writing an adapter

An adapter adds `data-dic="path/to/file:line:column"` to the elements a page draws, in
development only. Paths are relative to the project folder. That's all the core reads.

## Coming next

- Dragging into another container
- A way to add states and flows from the canvas itself
- Isolated storage per screen, so states that need different saved data sit side by side
- Adapters beyond React

## License

[MIT](LICENSE)
