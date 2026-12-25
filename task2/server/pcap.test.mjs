import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pcapReader } from './pcap.mjs'

const hex = str => Buffer.from(str, 'hex')
const question = hex('03577757076578616d706c6503636f6d00') // Www.example.com
const pointer = hex('c00c')
const a = hex('c000022a')
const aaaa = hex('20010db8000000000000000000000001')

function record(owner, type, ttl, payload) {
  const h = Buffer.alloc(10)
  h.writeUInt16BE(type)
  h.writeUInt16BE(1, 2)
  h.writeUInt32BE(ttl, 4)
  h.writeUInt16BE(payload.length, 8)
  return Buffer.concat([owner, h, payload])
}

function message(type = 1, answers) {
  const h = hex('123401000001000000000000')
  const q = hex('00000001')
  q.writeUInt16BE(type)
  if (answers) {
    h.writeUInt16BE(0x8180, 2)
    h.writeUInt16BE(answers.length, 6)
  }
  return Buffer.concat([h, question, q, ...answers ?? []])
}

// Raw IP capture, with IPv4 options or IPv6 fragment header and TCP options.
function frame(payload, { v6 = false, tcp = false, down = false, frag = 0, port = 53 } = {}) {
  const ip = Buffer.alloc(v6 ? 48 : 24)
  const transport = Buffer.alloc(tcp ? 26 : 8)
  const total = ip.length + transport.length + payload.length
  const proto = tcp ? 6 : 17
  if (v6) {
    ip[0] = 0x60
    ip.writeUInt16BE(total - 40, 4)
    ip[6] = 44
    ip[40] = proto
    ip.writeUInt16BE(frag, 42)
    ip[down ? 39 : 23] = 1
    aaaa.copy(ip, down ? 8 : 24)
  } else {
    ip[0] = 0x46
    ip.writeUInt16BE(total, 2)
    ip.writeUInt16BE(frag, 6)
    ip[9] = proto
    hex('0a000001').copy(ip, down ? 16 : 12)
    hex('c0000201').copy(ip, down ? 12 : 16)
  }
  transport.writeUInt16BE(51000, down ? 2 : 0)
  transport.writeUInt16BE(port, down ? 0 : 2)
  if (tcp) {
    transport[12] = 0x60
    transport.writeUInt16BE(payload.length, 24)
  } else transport.writeUInt16BE(payload.length + 8, 4)
  return Buffer.concat([ip, transport, payload])
}

function decode(packet) {
  const pcap = Buffer.alloc(40)
  pcap.writeUInt32LE(0xa1b2c3d4)
  pcap.writeUInt32LE(101, 20)
  pcap.writeUInt32LE(packet.length, 32)
  pcap.writeUInt32LE(packet.length, 36)
  const events = []
  pcapReader(['10.0.0.1', '::1'], event => events.push(event))(Buffer.concat([pcap, packet]))
  assert.equal(events.length, 1)
  return events[0]
}

test('双向 TCP 与 UDP 的本机和对端端口不受 IP 选项影响，截断与非首分片不读端口', () => {
  for (const v6 of [true, false]) for (const tcp of [true, false]) for (const down of [true, false]) {
    const options = { v6, tcp, down, port: 443 }
    const packet = frame(message(), options)
    const event = decode(packet)
    assert.deepEqual([event.protocol, event.localPort, event.peerPort], [tcp ? 'TCP' : 'UDP', 51000, 443])
    assert.equal(event.dns, undefined)
    assert.equal(decode(packet.subarray(0, (v6 ? 48 : 24) + 3)).localPort, undefined)
    assert.equal(decode(frame(message(), { ...options, frag: v6 ? 8 : 1 })).peerPort, undefined)
  }
})

test('标准 DNS 查询和带压缩指针的多级 CNAME 响应使用最短 TTL，排除无关记录', () => {
  const q = decode(frame(message()))
  assert.deepEqual(q.dns, { id: 0x1234, name: 'www.example.com', type: 'A', response: false, server: '192.0.2.1', answers: [] })
  const cdn = hex('0363646ec010')
  const host = hex('04686f7374c010')
  const data = message(1, [
    record(host, 1, 300, a),
    record(pointer, 5, 90, cdn),
    record(cdn, 5, 45, host),
    record(host, 1, 0, hex('c000022b')),
    record(host, 28, 300, aaaa),
    record(hex('056f74686572c010'), 1, 99, hex('c000022c')),
  ])
  const r = decode(frame(data, { down: true }))
  assert.deepEqual(r.dns, { ...q.dns, response: true, answers: [{ ip: '192.0.2.42', ttl: 45 }] })
})

test('IPv6 TCP 上只接收具有完整长度前缀和消息的 AAAA 响应', () => {
  const bytes = frame(message(28, [record(pointer, 28, 60, aaaa)]), { tcp: true, v6: true, down: true })
  assert.deepEqual(decode(bytes).dns, {
    id: 0x1234, name: 'www.example.com', type: 'AAAA', response: true,
    server: '2001:db8::1', answers: [{ ip: '2001:db8::1', ttl: 60 }],
  })
  assert.equal(decode(bytes.subarray(0, -1)).dns, undefined)
})

test('忽略方向错误、端口错误、分片、不完整报文和非法名称，保留非地址查询类型', () => {
  const q = message(65)
  assert.equal(decode(frame(q)).dns.type, 'HTTPS')
  assert.equal(decode(frame(q, { down: true })).dns, undefined)
  assert.equal(decode(frame(q, { port: 5353 })).dns, undefined)
  assert.equal(decode(frame(q, { frag: 0x2000 })).dns, undefined)
  assert.equal(decode(frame(q, { v6: true, frag: 1 })).dns, undefined)
  assert.equal(decode(frame(q).subarray(0, -1)).dns, undefined)
  for (const bad of ['c00c', 'c0ff', '40', '012e', '01e1']) {
    const malformed = Buffer.from(q)
    hex(bad).copy(malformed, 12)
    assert.equal(decode(frame(malformed)).dns, undefined)
  }
})

test('错误码、别名环、零 TTL 别名和截断应答均不生成 IP 映射', () => {
  const negative = message(1, [record(pointer, 1, 60, a)])
  negative[3] |= 3
  const cyclic = message(1, [record(pointer, 5, 90, pointer), record(pointer, 1, 60, a)])
  const alias = hex('0363646ec010')
  const expired = message(1, [record(pointer, 5, 0, alias), record(alias, 1, 60, a)])
  const bytes = message(1, [record(pointer, 1, 10, a)])
  for (const payload of [negative, cyclic, expired, bytes.subarray(0, -1)]) {
    assert.deepEqual(decode(frame(payload, { down: true })).dns?.answers ?? [], [])
  }
})
