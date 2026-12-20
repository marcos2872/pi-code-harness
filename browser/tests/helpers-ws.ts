/* Fake global WebSocket para testar RelayClient sem rede. */

export interface WebSocketInstance {
  url: string
  readyState: number
  sent: string[]
  listeners: Map<string, Set<(event: any) => void>>
  throwOnSend: boolean
  addEventListener(type: string, fn: (event: any) => void): void
  removeEventListener(type: string, fn: (event: any) => void): void
  send(data: string): void
  close(code?: number, reason?: string): void
  emit(type: string, event?: any): void
  open(): void
  message(data: any): void
  serverClose(code?: number, reason?: string): void
  error(): void
  messages(): any[]
}

export interface WebSocketManager {
  instances: WebSocketInstance[]
  ctor: any
  last(): WebSocketInstance
  reset(): void
  throwOnConstruct: Error | null
}

export function installFakeWebSocket(): WebSocketManager {
  const manager: WebSocketManager = {
    instances: [],
    ctor: null,
    last() {
      return manager.instances[manager.instances.length - 1]
    },
    reset() {
      manager.instances = []
      manager.throwOnConstruct = null
    },
    throwOnConstruct: null,
  }

  class FakeWebSocket implements WebSocketInstance {
    static CONNECTING = 0
    static OPEN = 1
    static CLOSING = 2
    static CLOSED = 3
    CONNECTING = 0
    OPEN = 1
    CLOSING = 2
    CLOSED = 3

    url: string
    readyState = FakeWebSocket.CONNECTING
    sent: string[] = []
    listeners = new Map<string, Set<(event: any) => void>>()
    throwOnSend = false

    constructor(url: string) {
      if (manager.throwOnConstruct) throw manager.throwOnConstruct
      this.url = url
      manager.instances.push(this)
    }

    addEventListener(type: string, fn: (event: any) => void) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set())
      this.listeners.get(type)!.add(fn)
    }

    removeEventListener(type: string, fn: (event: any) => void) {
      this.listeners.get(type)?.delete(fn)
    }

    send(data: string) {
      if (this.throwOnSend) throw new Error("send failed")
      this.sent.push(data)
    }

    close(code = 1000, reason = "") {
      if (this.readyState === FakeWebSocket.CLOSED) return
      this.readyState = FakeWebSocket.CLOSED
      this.emit("close", { code, reason, wasClean: code === 1000 })
    }

    emit(type: string, event: any = {}) {
      for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event)
    }

    open() {
      this.readyState = FakeWebSocket.OPEN
      this.emit("open", {})
    }

    message(data: any) {
      this.emit("message", { data })
    }

    serverClose(code = 1000, reason = "") {
      this.readyState = FakeWebSocket.CLOSED
      this.emit("close", { code, reason, wasClean: code === 1000 })
    }

    error() {
      this.emit("error", {})
    }

    messages(): any[] {
      return this.sent.map((item) => JSON.parse(item))
    }
  }

  manager.ctor = FakeWebSocket
  ;(globalThis as any).WebSocket = FakeWebSocket
  return manager
}
