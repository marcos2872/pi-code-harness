/**
 * Simulates `chrome.scripting.executeScript` for the a11y bridge. The real
 * serialized function is invoked against a fake `window.__piA11y`, so both the
 * background bridge code and the page-side dispatch shape are exercised.
 */
export function createBridge(chrome: any): any {
  const state = {
    frameApis: {} as Record<number, Record<string, Function> | undefined>,
    afterInjectApis: undefined as
      | Record<number, Record<string, Function> | undefined>
      | undefined,
    executeCalls: [] as any[],
    injectCalls: [] as any[],
    throwOnExecute: null as ((options: any) => void) | null,
    throwOnInject: false,
  }

  const install = () => {
    chrome.scripting.executeScript = async (options: any) => {
      state.executeCalls.push(options)
      if (state.throwOnExecute) state.throwOnExecute(options)
      if (options.files) {
        state.injectCalls.push(options)
        if (state.throwOnInject) throw new Error("Cannot access contents of the page")
        if (state.afterInjectApis) {
          state.frameApis = state.afterInjectApis
          state.afterInjectApis = undefined
        }
        return []
      }
      const run = (frameId: number) => {
        const api = state.frameApis[frameId]
        const previous = (globalThis as any).window ?? {}
        ;(globalThis as any).window = {
          innerWidth: previous.innerWidth ?? 1000,
          innerHeight: previous.innerHeight ?? 800,
          ...previous,
          __piA11y: api,
        }
        return options.func(...(options.args ?? []))
      }
      if (options.target?.allFrames) {
        return Object.entries(state.frameApis).map(([key]) => {
          const frameId = Number(key)
          return { frameId, result: run(frameId) }
        })
      }
      const frameId = options.target?.frameIds?.[0] ?? 0
      return [{ frameId, result: run(frameId) }]
    }
  }

  install()

  return {
    state,
    reset() {
      state.frameApis = {}
      state.afterInjectApis = undefined
      state.executeCalls.length = 0
      state.injectCalls.length = 0
      state.throwOnExecute = null
      state.throwOnInject = false
      install()
    },
    setMain(api: Record<string, Function> | undefined) {
      state.frameApis[0] = api
    },
    setFrame(frameId: number, api: Record<string, Function> | undefined) {
      state.frameApis[frameId] = api
    },
    setAfterInject(apis: Record<number, Record<string, Function> | undefined>) {
      state.afterInjectApis = apis
    },
  }
}
