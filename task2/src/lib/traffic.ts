import { useEffect, useState } from 'react'

export type Adapter = { id: string; name: string; addresses: string[]; dns: string[] }
export type Connection = {
  protocol: string; local: string; localPort: number; peerPort: number; bytes: number; packets: number
}
type Resolution = { name: string; server: string; time: number; expires: number }
type Question = { name: string; server: string; type: string; answers: {ip: string; ttl: number}[] }
export type DnsRecord = Question & { seq: number; protocol: string; time: number; state: 'matched' | 'query' | 'response' }
type Bytes = { up: number; down: number; packets: number }
type Flow = Bytes & { last: number; lastUp?: number; lastDown?: number }
export type Peer = Flow & {
  ip: string; protocols: Record<string, Flow>; connections: Connection[]; names: Resolution[]
}
export type Packet = {
  seq: number; time: number; local: string; peer: string; protocol: string
  direction: 'up' | 'down'; bytes: number
  localPort?: number; peerPort?: number; resolution?: Resolution; dns?: Question & { response: boolean }
}
export type Snapshot = Bytes & {
  now: number
  generation: number
  elapsed: number
  status: 'idle' | 'starting' | 'running' | 'paused' | 'error'
  error: string
  iface?: Adapter
  interfaces: Adapter[]
  peers: Peer[]
  history: (Bytes & { time: number; peers: number })[]
}

const empty: Snapshot = {
  now: 0, generation: 0, elapsed: 0, up: 0, down: 0, packets: 0, status: 'idle', error: '',
  interfaces: [], peers: [], history: [],
}

export function useTraffic() {
  const [data, update] = useState(empty)
  const [offline, setOffline] = useState(false)
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const events = new EventSource('/api/stream')
    events.onmessage = event => {
      update(JSON.parse(event.data))
      setOffline(false)
    }
    events.onerror = () => setOffline(true)
    return () => events.close()
  }, [])

  async function command(action: 'start' | 'pause' | 'reset' | 'switch', id?: string) {
    setBusy(true)
    setFailure('')
    try {
      const response = await fetch('/api/control', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, id }),
      })
      if (!response.ok) throw new Error()
    } catch {
      setFailure('操作失败，请检查本地采集服务后重试。')
    } finally { setBusy(false) }
  }
  const error = offline ? '与本地采集服务的连接已断开，正在重新连接…' : failure || data.error
  return { data, command, busy: busy || offline || data.status === 'idle', error, offline }
}

export type Capture = ReturnType<typeof useTraffic>
export function endpoint(ip: string, port?: number) {
  if (port == null) return ip
  return (ip.includes(':') ? '[' + ip + ']' : ip) + ':' + port
}

export function useRecords<T>(path: '/api/dns' | '/api/packets', data: Snapshot) {
  const [items, update] = useState<T[]>([])
  const [failed, fail] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    fetch(path, { signal }).then(async response => {
      if (!response.ok) throw new Error()
      const list = await response.json()
      if (!signal.aborted) { update(list); fail(false) }
    }).catch(() => { if (!signal.aborted) fail(true) })
    return () => controller.abort()
  }, [path, data.packets, data.status, failed && data.now])
  return { items, failed }
}
export const volume = (p: Bytes) => p.up + p.down
export const number = (value: number) => value.toLocaleString('en-US')
export function bytes(value: number) {
  let unit = 0
  while (value >= 1024 && unit < 4) { value /= 1024; unit++ }
  return [value.toFixed(!unit ? 0 : value >= 100 ? 1 : 2), ['B', 'KB', 'MB', 'GB', 'TB'][unit]]
}
export const size = (value: number) => bytes(value).join(' ')
export function duration(ms: number) {
  const total = Math.floor(ms / 1000)
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
    .map(n => String(n).padStart(2, '0')).join(':')
}
export const time = (t: number) => new Date(t).toTimeString().slice(0, 8)
export const shortIP = (ip: string) => ip.length > 16 ? ip.slice(0, 7) + '…' + ip.slice(-6) : ip
export const protocolNames = (peers: Peer[]) => [...new Set(peers.flatMap(p => Object.keys(p.protocols)))].sort()

export function addressType(ip: string) {
  if (/^(22[4-9]|23[0-9])\.|^ff[\da-f]{2}:/i.test(ip)) return '组播'
  if (ip === '255.255.255.255') return '广播'
  if (/^(10\.|127\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|169\.254\.|::1$|f[cd][\da-f]{2}:|fe[89ab][\da-f]:)/i.test(ip)) return '本地'
  return '外部'
}
