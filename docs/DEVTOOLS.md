# Semblance DevTools

A panel in Chrome's DevTools for the Semblance apps on a page: their components, what every interaction
did, a SPARQL workbench over the live graph, and what the rules cost. It is itself a Semblance app
(`packages/devtools`).

## Install

It is in development and not in the Chrome Web Store yet: build it from the repository and load it
unpacked. You need Node 22.12 or later and Chrome 120 or later.

```bash
git clone https://github.com/inferal-oss/semblance.git
cd semblance
npm ci
npm run engine:build -- wat
npm run build --prefix packages/devtools
```

Then, in Chrome:

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Choose **Load unpacked** and pick the `packages/devtools/dist` folder.
3. Open a page with a Semblance app (<https://semblance.dev> is one), then DevTools, and choose the
   **Semblance** panel. It may be behind the **»** at the end of the tabs. If DevTools was open
   already, close it and open it again.

Chrome warns that the extension can use the debugger. It does so only when you ask it to
[look for an app](#which-apps-it-finds); Chrome does not let an extension ask for that permission later.

**Updating:** `git pull`, the last three commands again, then the reload button on the extension's card
in `chrome://extensions`. Keep the folder where it is: Chrome loads the extension from there.

## Which apps it finds

| the app | in the panel |
|---|---|
| a development build (`mount()`, `process.env.NODE_ENV` not `production`) | at once |
| any build with `mount(element, { devtools: true })` | at once |
| a production build, or a version of Semblance from before the option | after **Find it with the debugger** |
| any build with `devtools: false` | after **Find it with the debugger** |

`devtools` is in the versions after 0.1.0. An app that is found at once is in a registry on the page,
where any script of the page can read its whole graph, what is not shown included. That is why
production builds stay out unless they say `devtools: true`.

**Find it with the debugger** searches the page with Chrome's debugger, puts what it finds in the same
registry until the page is reloaded, and lets go; Chrome shows a bar while it looks. It looks in the
page's top frame only.

## What is in it

- **Components**: the tree, searchable. Select a component there, in the Elements panel, or with
  **Pick on page**, to see what the graph says about it, the rules that made it, its HTML and RDF/HTML.
- **Interactions**: every event the page handled, those nothing came of too, with the reactions tried
  and the triples changed.
- **Query**: SPARQL over the page's live graph.
- **Not Semblance**: what is visible on the page that no rendering made ([UNMANAGED.md](UNMANAGED.md)).
- **Performance**: triples, memory, the slowest rules, and layers to turn on and off.

Several apps on one page (a live example inside a page, say) are in the **App** picker.
