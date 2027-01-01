import { mount } from '@semblance-dev/semblance/web'
import ontology from 'virtual:semblance/ontology'
import data from './data.ttl?raw'
import app from './app.ttl?raw'

const mounted = await mount(document.getElementById('app')!, { root: 'https://example.org/app#page', graphs: [data, app], ontology })

const promo = document.createElement('div')
promo.className = 'promo'
promo.innerHTML = `<h2>New region: Lisbon</h2><p>Lower latency for <strong>southern Europe</strong>.</p><a href="https://example.org/lisbon">Read more</a>`
mounted.renderer.slot('promo')?.append(promo)
