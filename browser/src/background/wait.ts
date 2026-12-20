export function waitForLoad(
  tabId: number,
  options: { previousUrl?: string; timeoutMs?: number } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 15_000
  const previousUrl = options.previousUrl
  return new Promise((resolve, reject) => {
    let sawLoading = false
    let settled = false
    const cleanup = () => {
      clearTimeout(timer)
      chrome.tabs.onUpdated.removeListener(listener)
    }
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      cleanup()
      if (error) reject(error)
      else resolve()
    }
    const listener = (updatedId: number, info: { status?: string }) => {
      if (updatedId !== tabId) return
      if (info.status === "loading") {
        sawLoading = true
        return
      }
      if (info.status !== "complete") return
      void chrome.tabs
        .get(tabId)
        .then((tab) => {
          if (tab.status === "loading") return
          if (sawLoading || previousUrl === undefined || tab.url !== previousUrl) finish()
        })
        .catch(() => finish())
    }
    const timer = setTimeout(
      () => finish(new Error("Timed out waiting for the page to load.")),
      timeoutMs,
    )
    chrome.tabs.onUpdated.addListener(listener)
    void chrome.tabs
      .get(tabId)
      .then((tab) => {
        if (tab.status === "loading") {
          sawLoading = true
          return
        }
        if (previousUrl === undefined || tab.url !== previousUrl) finish()
        // Se a URL ainda é a anterior e o status já é complete, a navegação
        // pode não ter começado; espera o evento de loading.
      })
      .catch(() => finish())
  })
}
