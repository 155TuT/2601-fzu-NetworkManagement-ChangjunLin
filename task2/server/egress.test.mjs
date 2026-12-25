import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import https from 'node:https'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { getEgress } from './egress.mjs'

// No requests leave the process. Record the actual HTTPS options under test.
function fake(t, ...replies) {
  const calls = []
  t.mock.method(https, 'get', (url, options, respond) => {
    calls.push({ url, ...options })
    const request = new EventEmitter()
    const reply = replies.shift()
    queueMicrotask(() => {
      if (reply instanceof Error) return request.emit('error', reply)
      const res = Readable.from([Buffer.from(reply?.body ?? '')])
      res.statusCode = reply?.status ?? 200
      respond(res)
    })
    return request
  })
  return calls
}

test('公网查询仅使用固定 HTTPS 端点，分别绑定双栈地址并合并并发请求', async t => {
  const calls = fake(t, { body: '1.1.1.1\n' }, { body: '2606:4700:4700::1111' })
  const iface = { id: 'dual', addresses: ['169.254.0.3', '10.0.0.9', 'fe80::1', '2401:20::1'] }
  const [a, b] = await Promise.all([getEgress(iface), getEgress(iface, { refresh: true })])
  assert.equal(a, b)
  assert.deepEqual(a, { ipv4: '1.1.1.1', ipv6: '2606:4700:4700::1111', checkedAt: a.checkedAt })
  assert.ok(Number.isFinite(a.checkedAt))
  assert.deepEqual(calls.map(c => [c.url, c.family, c.localAddress, c.agent]), [
    ['https://api.ipify.org/', 4, '10.0.0.9', false],
    ['https://api6.ipify.org/', 6, '2401:20::1', false],
  ])
  assert.ok(calls.every(c => c.signal instanceof AbortSignal))
})

test('仅有回环、链路本地或保留地址时不发起查询', async t => {
  const calls = fake(t)
  await assert.rejects(getEgress({ addresses: ['::1', '127.0.0.1', 'fe80::2', '169.254.2.3', '198.18.0.1'] }), /网卡/)
  assert.equal(calls.length, 0)
})

test('不使用私网回复、错族回复、超长响应或重定向，双栈部分成功时标明超时', async t => {
  const timeout = Object.assign(new Error('internal detail'), { name: 'AbortError' })
  const calls = fake(t, { body: '10.1.2.3' }, { body: '::1' }, { body: '1.1.1.1'.padEnd(65) },
    { status: 302, body: '8.8.8.8' }, { body: '8.8.4.4' }, timeout, timeout)
  for (let id = 1; id <= 4; id++) {
    await assert.rejects(getEgress({ id, addresses: ['100.64.0.1'] }), /IPv4 出口查询失败/)
  }
  const result = await getEgress({ id: 5, addresses: ['192.168.0.1', '2401::3'] })
  assert.equal(result.ipv4, '8.8.4.4')
  assert.equal(result.ipv6, undefined)
  assert.deepEqual(result.errors, { ipv6: 'IPv6 查询超时' })
  assert.equal(calls.length, 7)
})

test('网卡绑定超时后只对超时地址族使用系统路由，并在返回值中标明', async t => {
  const calls = fake(t, Object.assign(new Error(), {name:'AbortError'}),
    {body:'2606:4700:4700::1111'}, {body:'1.1.1.1'})
  const result = await getEgress({id:'route', addresses:['10.0.0.8','2401::2']})
  assert.equal(result.ipv4, '1.1.1.1')
  assert.equal(result.ipv6, '2606:4700:4700::1111')
  assert.deepEqual(result.systemRoute, ['ipv4'])
  assert.deepEqual(calls.map(c=>c.localAddress), ['10.0.0.8','2401::2',undefined])
})

test('同一网卡缓存 60 秒，短时间重复刷新复用结果，地址变化时重新查', async t => {
  const calls = fake(t, ...[1, 2, 3, 4].map(n => ({ body: '1.1.1.' + n })))
  let now = 0
  t.mock.method(Date, 'now', () => now)
  const iface = { id: 'ttl', addresses: ['10.0.0.2'] }
  const first = await getEgress(iface)
  now = 4999
  assert.equal(await getEgress(iface, { refresh: true }), first)
  now = 59000
  assert.equal(await getEgress(iface), first)
  assert.equal((await getEgress(iface, { refresh: true })).ipv4, '1.1.1.2')
  now += 60000
  assert.equal((await getEgress(iface)).ipv4, '1.1.1.3')
  iface.addresses = ['10.0.0.3']
  assert.equal((await getEgress(iface)).ipv4, '1.1.1.4')
  assert.equal(calls.length, 4)
})
