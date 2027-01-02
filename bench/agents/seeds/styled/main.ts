import { mount } from '@semblance-dev/semblance/web'
import ontology from 'virtual:semblance/ontology'
import data from './data.ttl?raw'
import app from './app.ttl?raw'
import './status.css'

await mount(document.getElementById('app')!, { root: 'https://example.org/app#page', graphs: [data, app], ontology })
