import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Traffic } from './capture.mjs'

const server = '192.0.2.2'
const ip = '203.0.113.44'
const dns = { type: 'A', name: 'demo.example', server, id: 5, answers: [], response: false }
const base = { local: '10.0.0.3', localPort: 55432, peer: server, peerPort: 53, protocol: 'UDP', bytes: 81 }
const request = { ...base, direction: 'up', time: 1000, dns }
const reply = { ...base, direction: 'down', time: 1030, dns: { ...dns, response: true, answers:[{ ip, ttl: 2 }] } }
const connection = { ...base, peer: ip, peerPort: 443, time: 1032, direction: 'up', protocol: 'TCP' }

test('匹配 DNS 请求、应答和后续双向连接，过期时不再绑定，历史记录保留当时的来源', () => {
  const traffic = new Traffic()
  traffic.push(request)
  traffic.push(reply)
  traffic.push(connection)
  traffic.push({ ...connection, direction:'down', bytes: 300 })
  const peer = traffic.snapshot(1032).peers[0]
  assert.deepEqual(peer.names, [{server, name:dns.name, time:1030, expires:3030}])
  assert.equal(peer.connections.length, 1)
  assert.equal(peer.connections[0].bytes, 381)
  assert.equal(peer.connections[0].packets, 2)
  assert.equal(traffic.dns.recent().length, 1)
  assert.equal(traffic.dns.recent()[0].state, 'matched')
  assert.deepEqual(traffic.snapshot(3030).peers[0].names, [])
  traffic.push({ ...connection, time:3030 })
  const records = traffic.recent()
  assert.equal(records[0].resolution, undefined)
  assert.equal(records[1].resolution.server, server)
  assert.equal(records[1].peerPort, 443)
})

test('不采用未配对、过期或来源和端口不符的应答', () => {
  for (const change of [{peer:ip,dns:{...reply.dns,server:ip}}, {localPort: 77}, {protocol:'TCP'},
    {time: 18000}, {dns:{...reply.dns,id:222}}, {dns:{...reply.dns,name:'other.example'}}]) {
    const t = new Traffic()
    t.push(request)
    t.push({...reply, ...change})
    assert.equal(t.dns.recent()[0].state, 'response')
    assert.deepEqual(t.dns.forIP(ip, 1032), [])
  }
})

test('按协议、本机地址和双端端口区分连接，有界保留最近记录', () => {
  const t = new Traffic()
  for (const delta of [{},{local:'10.0.0.4'},{protocol:'UDP'},{localPort: 9},{peerPort: 8443}]) t.push({...connection,...delta})
  const snapshot = t.snapshot()
  assert.equal(snapshot.peers[0].connections.length, 5)
  for(let i=0; i<40; i++) t.push({...connection,localPort:i})
  assert.equal(snapshot.peers[0].connections.length, 5)
  assert.equal(t.snapshot().peers[0].connections.length, 32)
  assert.equal(t.snapshot().peers[0].packets, 45)
})
