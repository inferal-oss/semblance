// The panel's way to the inspected page: it evaluates expressions there and gets JSON back. The page
// cannot call the panel (that would take a content script, and with it access to every site), so the
// panel asks what happened since it last did.
import { agent, AGENT_VERSION, type Agent } from './agent.ts'
import type { ChromeDevtools } from './chrome.ts'

/** Evaluate an expression in the inspected page; its value as JSON. */
export type Evaluate = (expression: string) => Promise<unknown>

export function inspectedWindow(api: ChromeDevtools): Evaluate {
  return (expression) =>
    new Promise((done, fail) =>
      api.inspectedWindow.eval(expression, (result, failure) => {
        if (failure?.isError || failure?.isException) fail(new Error(failure.value ?? failure.description ?? 'the page could not be asked'))
        else done(result)
      }),
    )
}

const FIND = `globalThis[Symbol.for('semblance.devtools')]`

export class Connection {
  constructor(private readonly evaluate: Evaluate) {}

  /**
   * Ask the page's agent. The agent is sent only when the page has none of this version (a page just
   * loaded): asked first without it. Null when the page has no Semblance app to inspect.
   */
  async ask<K extends Exclude<keyof Agent, 'version' | 'locate' | 'element' | 'finding'>>(method: K, ...args: Parameters<Agent[K]>): Promise<ReturnType<Agent[K]> | null> {
    return (await this.run(`{ value: a.${method}(${(args as unknown[]).map((x) => JSON.stringify(x) ?? 'undefined').join(', ')}) ?? null }`)) as ReturnType<Agent[K]> | null
  }

  /** The component of the element selected in the Elements panel. */
  selected(): Promise<ReturnType<Agent['locate']>> {
    return this.run(`{ value: a.locate($0) }`) as Promise<ReturnType<Agent['locate']>>
  }

  /** Select a component's element in the Elements panel. */
  async reveal(app: number, iri: string): Promise<void> {
    await this.run(`(inspect(a.element(${app}, ${JSON.stringify(iri)})), { value: null })`)
  }

  /** Select a survey's finding in the Elements panel. */
  async revealFinding(app: number, index: number): Promise<void> {
    await this.run(`(inspect(a.finding(${app}, ${index})), { value: null })`)
  }

  private async run(expression: string): Promise<unknown> {
    const ask = `(() => { const r = ${FIND}; if (!r) return { none: true }; const a = r.agent; if (a?.version !== ${JSON.stringify(AGENT_VERSION)}) return { missing: true }; return ${expression} })()`
    let answer = (await this.evaluate(ask)) as { value?: unknown; none?: boolean; missing?: boolean }
    if (answer.missing) {
      await this.evaluate(`void (${agent.toString()})(${JSON.stringify(AGENT_VERSION)})`)
      answer = (await this.evaluate(ask)) as typeof answer
    }
    return answer.value ?? null
  }
}
