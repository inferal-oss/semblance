// The extension's DevTools page: it only adds the panel (src/main.ts).
import { devtools } from './chrome.ts'

devtools()!.panels.create('Semblance', '', 'panel.html')
