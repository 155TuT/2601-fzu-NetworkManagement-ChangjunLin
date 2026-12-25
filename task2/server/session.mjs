import { startCapture, Traffic } from './capture.mjs'

// One capture per local server. All browser tabs see the same session.
export class Session {
  status = 'idle'
  error = ''
  elapsed = 0
  since = 0
  frozenAt = 0
  traffic = new Traffic()
  generation = 0
  #handle
  #queue = Promise.resolve()

  constructor(interfaces, port, notify, capture = startCapture) {
    this.interfaces = interfaces
    this.iface = interfaces.find(i => i.preferred) ?? interfaces[0]
    this.port = port
    this.notify = notify
    this.capture = capture
  }

  snapshot() {
    const now = this.frozenAt || Date.now()
    return {
      ...this.traffic.snapshot(now),
      now,
      generation: this.generation,
      elapsed: this.elapsed + (this.since ? now - this.since : 0),
      status: this.status,
      error: this.error,
      iface: this.iface,
      interfaces: this.interfaces,
    }
  }

  // Serialize pause/start, including requests from different tabs.
  command(action, id) {
    const job = this.#queue.then(() => this.#apply(action, id))
    this.#queue = job.catch(() => {})
    return job
  }

  #freeze(status, error = '') {
    if (!this.frozenAt) this.frozenAt = Date.now()
    if (this.since) this.elapsed += this.frozenAt - this.since
    this.since = 0
    this.status = status
    this.error = error
  }

  async #apply(action, id) {
    if (action === 'reset') {
      this.generation++
      this.elapsed = 0
      if (this.since) this.since = Date.now()
      this.traffic = new Traffic()
      return this.notify()
    }
    if (action === 'connect' && this.status !== 'idle') return
    if (action === 'start' && ['running', 'starting'].includes(this.status)) return
    if (action === 'pause' || action === 'disconnect' || action === 'switch') {
      const next = this.interfaces.find(i => i.id === id)
      if (action === 'switch' && !next) throw new Error('未找到网卡')
      const active = ['running', 'starting'].includes(this.status)
      if (active) this.#freeze(action === 'disconnect' ? 'idle' : 'paused')
      await this.#handle?.stop()
      this.#handle = undefined
      if (action !== 'switch') return this.notify()
      this.iface = next
      this.generation++
      this.error = ''
      this.elapsed = 0
      this.traffic = new Traffic()
      if (!active) {
        this.status = 'paused'
        return this.notify()
      }
    }
    if (!this.iface) {
      this.#freeze('error', '没有可用的网卡，请检查网络连接后重启服务。')
      return this.notify()
    }
    // A failed capture can still be waiting for its child process to close.
    if (this.#handle) {
      await this.#handle.stop()
      this.#handle = undefined
    }
    this.status = 'starting'
    this.error = ''
    this.frozenAt = 0
    this.notify()
    const fail = err => {
      this.#freeze('error', err.message)
      this.notify()
    }
    try {
      this.#handle = this.capture(this.iface, pkt => this.traffic.push(pkt), fail, {
        excludePort: this.port,
        onReady: () => {
          this.since = Date.now()
          this.status = 'running'
          this.notify()
        },
      })
    } catch (err) { fail(err) }
  }
}
