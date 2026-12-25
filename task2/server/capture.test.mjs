import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Traffic } from './capture.mjs'
import { pcapReader } from './pcap.mjs'

function capture(link, frames) {
  const header = Buffer.alloc(24)
  header.writeUInt32LE(0xa1b2c3d4)
  header.writeUInt32LE(link, 20)
  const parts = [header]
  for (const frame of frames) {
    const record = Buffer.alloc(16)
    record.writeUInt32LE(100)
    record.writeUInt32LE(123456, 4)
    record.writeUInt32LE(frame.length, 8)
    record.writeUInt32LE(1200, 12)
    parts.push(record, frame)
  }
  return Buffer.concat(parts)
}

test('读取任意分块，按原始帧长统计，丢弃非本机流量与残缺的 IP 头', () => {
  const frame = Buffer.from('00000000000000000000000008004500001400000000400600000a000001c0000201', 'hex')
  const other = Buffer.from(frame)
  other[29] = 2
  const bytes = capture(1, [other, frame, frame.subarray(0, 33)])
  const result = []
  let ready = 0
  const read = pcapReader(['10.0.0.1'], p => result.push(p), () => ready++)
  for (const byte of bytes) read(Buffer.from([byte]))
  assert.equal(ready, 1)
  assert.deepEqual(result, [
    { peer: '192.0.2.1', local: '10.0.0.1', direction: 'up', protocol: 'TCP', time: 100123, bytes: 1200 },
  ])
})

test('识别带扩展头的 IPv6 入站包和 Npcap 回环链路', () => {
  const frame = Buffer.from('18000000600000000008004020010db8000000000000000000000001000000000000000000000000000000013a00000000000000', 'hex')
  const packets = []
  pcapReader(['::1'], p => packets.push(p))(capture(0, [frame]))
  assert.deepEqual(packets, [
    { peer: '2001:db8::1', local: '::1', direction: 'down', protocol: 'ICMPv6', time: 100123, bytes: 1200 },
  ])
})

test('滚动 60 秒按秒分桶，延迟到达的旧包不覆盖新桶，历史快照保持独立', () => {
  const traffic = new Traffic()
  const pkt = { peer: '192.0.2.1', direction: 'down', bytes: 10, protocol: 'TCP', time: 100200 }
  traffic.push(pkt)
  const before = traffic.snapshot(100999)
  traffic.push({ ...pkt, time: 160000, direction: 'up', protocol: 'UDP' })
  traffic.push(pkt)
  const after = traffic.snapshot(160001)
  assert.equal(before.history.length, 60)
  assert.deepEqual(before.history.at(-1), { time: 100000, up: 0, down: 10, packets: 1, peers: 1 })
  assert.deepEqual(before.peers[0].protocols, { TCP: { up: 0, down: 10, packets: 1, last: 100200, lastDown: 100200 } })
  assert.deepEqual(after.history.filter(b => b.up || b.down), [{ time: 160000, up: 10, down: 0, packets: 1, peers: 1 }])
  assert.deepEqual(after.peers[0], {
    ip: pkt.peer, up: 10, down: 20, packets: 3, last: 160000, lastDown: 100200, lastUp: 160000, connections: [], names: [],
    protocols: {
      TCP: { up: 0, down: 20, packets: 2, last: 100200, lastDown: 100200 },
      UDP: { up: 10, down: 0, packets: 1, last: 160000, lastUp: 160000 },
    },
  })
})

test('从时间 0 开始补零并按秒统计去重对端和包数，最近记录按需读取', () => {
  const traffic = new Traffic()
  assert.deepEqual(traffic.recent(), [])
  const first = { local: '10.0.0.1', peer: '192.0.2.1', direction: 'up', bytes: 10, protocol: 'UDP', time: 0 }
  traffic.push(first)
  traffic.push({ ...first, direction: 'down', time: 1 })
  traffic.push({ ...first, peer: '192.0.2.2', time: 999 })
  const snapshot = traffic.snapshot(1000)
  assert.equal('recent' in snapshot, false)
  assert.equal(snapshot.history.length, 60)
  assert.deepEqual(snapshot.history.at(-2), { time: 0, up: 20, down: 10, packets: 3, peers: 2 })
  assert.deepEqual(snapshot.history.at(-1), { time: 1000, up: 0, down: 0, packets: 0, peers: 0 })
  assert.deepEqual(traffic.recent().map(p => p.seq), [3, 2, 1])
  assert.deepEqual(traffic.recent().at(-1), { ...first, seq: 1 })
})

test('对端列表限制为最近 1000 个地址，会话累计不因淘汰而丢失', () => {
  const traffic = new Traffic()
  for (let i = 0; i <= 1000; i++) {
    traffic.push({ peer: '2001:db8::' + i, direction: 'up', protocol: 'UDP', bytes: 25, time: 100000 + i })
  }
  const { peers, up, packets } = traffic.snapshot(101000)
  assert.equal(peers.length, 1000)
  assert.equal(peers[0].ip, '2001:db8::1000')
  assert.equal(peers.at(-1).ip, '2001:db8::1')
  assert.equal(packets, 1001)
  assert.equal(up, 25025)
  const recent = traffic.recent()
  assert.equal(recent.length, 500)
  assert.equal(recent[0].seq, 1001)
  assert.equal(recent.at(-1).seq, 502)
})

const editcap = join(process.env.ProgramFiles || 'C:\\Program Files', 'Wireshark', 'editcap.exe')
const sample = join(import.meta.dirname, '../../task1/assets/snmp-session.pcapng')
test('实验一真实抓包与本机收发统计一致', { skip: !existsSync(editcap) || !existsSync(sample) }, () => {
  const traffic = new Traffic()
  const data = execFileSync(editcap, ['-F', 'pcap', '-s', '56', sample, '-'], { windowsHide: true })
  pcapReader(['169.254.241.223'], p => traffic.push(p))(data)
  const { packets, up, down, peers } = traffic.snapshot()
  assert.deepEqual([packets, up, down], [20, 820, 995])
  assert.equal(peers.length, 1)
  assert.equal(peers[0].ip, '169.254.55.227')
  const udp = peers[0].protocols.UDP
  assert.deepEqual([udp.packets, udp.up, udp.down], [20, 820, 995])
})
