import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { pcapReader } from './pcap.mjs'
import { Resolutions } from './resolutions.mjs'

const windows = process.platform === 'win32'
const installed = join(process.env.ProgramFiles || 'C:\\Program Files', 'Wireshark', 'dumpcap.exe')
const dumpcap = process.env.DUMPCAP_PATH || (windows && existsSync(installed) ? installed : 'dumpcap')

// Enumerate using .NET instead of dumpcap -D, which prompts for Npcap admin
// access even when the visitor is only choosing a network interface.
async function windowsDevices() {
  const script = [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    '$adapters = [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()',
    '$adapters | ForEach-Object { [PSCustomObject]@{id=$_.Id; name=$_.Name;',
    'type=[string]$_.NetworkInterfaceType; gateway=$_.GetIPProperties().GatewayAddresses.Count;',
    'dns=@($_.GetIPProperties().DnsAddresses | ForEach-Object { $_.ToString() })} } | ConvertTo-Json -Compress',
  ].join('\n')
  const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { windowsHide: true, timeout: 8000 })
  return new Map([].concat(JSON.parse(stdout || '[]')).map(d => [d.name, d]))
}

export async function listInterfaces() {
  const devices = windows ? await windowsDevices() : null
  const result = []
  for (const [name, info] of Object.entries(networkInterfaces())) {
    const device = devices?.get(name)
    if (!info?.length || (windows && !device)) continue
    const loop = info[0].internal
    const id = windows ? '\\Device\\NPF_' + (loop ? 'Loopback' : device.id) : name
    const addresses = info.map(a => a.address).sort((a, b) => Number(a.includes(':')) - Number(b.includes(':')))
    const virtual = /virtual|vmware|vpn|vbox|hyper-v|vEthernet|tun\d|docker|clash/i.test(name)
    const weight = loop ? -10 : Number(device?.gateway > 0) * 4 + Number(!virtual) * 3
      + Number(addresses.some(ip => !ip.includes(':') && !ip.startsWith('169.254.')))
      + Number(device?.type === 'Wireless80211')
    result.push({ id, name: loop ? '本机回环' : name, addresses, dns: device?.dns ?? [], weight })
  }
  return result.sort((a, b) => b.weight - a.weight)
    .map(({ weight, ...item }, i) => ({ ...item, preferred: i === 0 }))
}

export function startCapture(iface, onPacket, onError, { excludePort, onReady } = {}) {
  const hosts = iface.addresses.map(ip => 'host ' + ip).join(' or ')
  let filter = '(ip or ip6) and (' + hosts + ')'
  if (Number.isInteger(excludePort) && iface.addresses.some(ip => ip === '127.0.0.1' || ip === '::1')) {
    filter += ' and not tcp port ' + excludePort
  }
  // Allow a complete DNS response on a typical 1500-byte MTU. No files or
  // raw frame contents are retained after parsing headers and DNS records.
  const child = spawn(dumpcap, ['-q', '-p', '-i', iface.id, '-f', filter, '-F', 'pcap', '-s', '1600', '-w', '-'],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const closed = new Promise(resolve => child.once('close', () => resolve()))
  let stopping = false, details = ''
  const hint = windows ? '请检查 Npcap 是否可用，并确认 Windows 抓包授权。' : '请检查 dumpcap 的抓包权限。'
  const timer = setTimeout(() => fail(new Error('启动抓包超时。' + hint)), 25000)
  function stop() {
    if (!stopping) {
      stopping = true
      clearTimeout(timer)
      if (child.pid && child.exitCode === null) child.kill()
    }
    return closed
  }
  function fail(err) {
    if (stopping) return
    stop()
    onError(err.code === 'ENOENT' ? new Error('找不到 dumpcap，请安装 Wireshark 或设置 DUMPCAP_PATH。') : err)
  }
  const read = pcapReader(iface.addresses, onPacket, () => {
    clearTimeout(timer)
    onReady?.()
  })
  child.stdout.on('data', chunk => {
    if (stopping) return
    try { read(chunk) } catch (err) { fail(err) }
  })
  child.stderr.setEncoding('utf8').on('data', text => { details = (details + text).slice(-512) })
  child.on('error', fail)
  child.stdout.on('error', fail)
  child.once('close', () => {
    if (stopping) return
    console.error(details.trim())
    fail(new Error('无法继续采集 ' + iface.name + '。' + hint + ' 可切换网卡或点击“开始采集”重试。'))
  })
  return { stop }
}

function count(flow, direction, time, bytes) {
  const field = direction === 'up' ? 'lastUp' : 'lastDown'
  flow[field] = Math.max(flow[field] ?? 0, time)
  flow.last = Math.max(flow.last, time)
  flow[direction] += bytes
  flow.packets++
}

export class Traffic {
  #peers = new Map()
  #totals = { up: 0, down: 0, packets: 0 }
  #bins = Array(60)
  #recent = Array(500)
  dns = new Resolutions()

  push(pkt) {
    const { peer: ip, local, direction, bytes, protocol, time, localPort, peerPort } = pkt
    const peer = this.#peers.get(ip) ?? { ip, up: 0, down: 0, packets: 0, protocols: {}, last: 0, pairs: new Map() }
    this.#peers.delete(ip)
    this.#peers.set(ip, peer)
    if (this.#peers.size > 1000) this.#peers.delete(this.#peers.keys().next().value)
    count(peer, direction, time, bytes)
    const flow = peer.protocols[protocol] ??= { up: 0, down: 0, packets: 0, last: 0 }
    count(flow, direction, time, bytes)
    if (localPort != null && peerPort != null) {
      const key = [protocol, local, localPort, peerPort].join('/')
      const pairs = peer.pairs
      const pair = pairs.get(key) ?? { protocol, local, localPort, peerPort, packets: 0, bytes: 0 }
      pair.packets++
      pair.bytes += bytes
      pairs.delete(key)
      pairs.set(key, pair)
      if (pairs.size > 32) pairs.delete(pairs.keys().next().value)
    }
    this.#totals[direction] += bytes
    const seq = ++this.#totals.packets
    if (pkt.dns) this.dns.observe(pkt, seq)
    const record = { seq, ...pkt }
    if (!pkt.dns) {
      const name = this.dns.forIP(ip, time)[0]
      if (name) record.resolution = name
    }
    this.#recent[(seq - 1) % this.#recent.length] = record

    const sec = Math.floor(time / 1000)
    const slot = sec % 60
    let bin = this.#bins[slot]
    if (bin && bin.time > sec * 1000) return
    if (bin?.time !== sec * 1000) {
      bin = { time: sec * 1000, up: 0, down: 0, packets: 0, peers: new Set() }
      this.#bins[slot] = bin
    }
    bin[direction] += bytes
    bin.packets++
    bin.peers.add(ip)
  }

  recent() {
    const count = this.#totals.packets
    const size = this.#recent.length
    return Array.from({ length: Math.min(count, size) }, (_, i) => ({ ...this.#recent[(count - 1 - i) % size] }))
  }

  snapshot(now = Date.now()) {
    const end = Math.floor(now / 1000)
    const history = Array.from({ length: 60 }, (_, i) => {
      const sec = end - 59 + i
      const bin = this.#bins[sec % 60]
      return bin?.time === sec * 1000 ? { ...bin, peers: bin.peers.size }
        : { time: sec * 1000, up: 0, down: 0, packets: 0, peers: 0 }
    })
    const peers = Array.from(this.#peers.values(), ({ pairs, ...p }) => {
      const protocols = {}
      for (const name in p.protocols) protocols[name] = { ...p.protocols[name] }
      const connections = Array.from(pairs.values(), pair => ({ ...pair })).reverse()
      return { ...p, protocols, connections, names: this.dns.forIP(p.ip, now) }
    }).reverse()
    return { ...this.#totals, peers, history }
  }
}
