import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Session } from './session.mjs'

const lan = { id: 'lan', name: '以太网', addresses: ['192.0.2.1'] }
const wifi = { id: 'wifi', name: 'WLAN', addresses: ['192.0.2.2'], preferred: true }

function setup(t, interfaces = [lan, wifi]) {
  let now = 100000
  t.mock.method(Date, 'now', () => now)
  const jobs = [], states = []
  const session = new Session(interfaces, 4316, () => states.push(session.status), (iface, push, fail, options) => {
    const job = {
      iface, fail, ready: options.onReady, port: options.excludePort,
      stop: t.mock.fn(async () => {}),
      packet: () => push({
        local: iface.addresses[0], peer: '192.0.2.3', direction: 'down',
        bytes: 100, protocol: 'TCP', time: now,
      }),
    }
    jobs.push(job)
    return job
  })
  return { session, jobs, states, advance: ms => { now += ms } }
}

test('多个标签页同时连接和启动只创建一个采集进程，网卡就绪后才计时', async t => {
  const { session, jobs, states, advance } = setup(t)
  assert.equal(session.status, 'idle')
  await Promise.all(['connect', 'start', 'connect'].map(action => session.command(action)))
  assert.equal(jobs[0].iface, wifi)
  assert.equal(jobs[0].port, 4316)
  advance(700)
  assert.equal(session.snapshot().elapsed, 0)
  jobs[0].ready()
  await session.command('connect')
  await session.command('start')
  advance(1000)
  assert.deepEqual(states, ['starting', 'running'])
  assert.equal(jobs.length, 1)
  assert.equal(session.snapshot().elapsed, 1000)
})

test('暂停冻结时钟与流量，重连不解除暂停，继续时累计，重置不重启采集', async t => {
  const { session, jobs, advance } = setup(t)
  await session.command('connect')
  jobs[0].ready()
  jobs[0].packet()
  advance(500)
  await session.command('pause')
  const paused = session.snapshot()
  assert.equal(paused.status, 'paused')
  assert.equal(jobs[0].stop.mock.callCount(), 1)
  advance(5000)
  await session.command('connect')
  assert.deepEqual(session.snapshot(), paused)
  await session.command('start')
  jobs[1].ready()
  advance(250)
  jobs[1].packet()
  assert.equal(session.snapshot().elapsed, 750)
  assert.equal(session.snapshot().down, 200)
  await session.command('reset')
  assert.equal(session.snapshot().generation, paused.generation + 1)
  assert.equal(session.snapshot().elapsed, 0)
  assert.deepEqual(session.traffic.recent(), [])
  jobs[1].packet()
  assert.equal(session.snapshot().down, 100)
  assert.equal(jobs.length, 2)
  assert.equal(jobs[1].stop.mock.callCount(), 0)
})

test('无效网卡不破坏队列，运行时切换重新采集，暂停时切换保持暂停', async t => {
  const { session, jobs, advance } = setup(t)
  await session.command('start')
  jobs[0].ready()
  jobs[0].packet()
  advance(700)
  await assert.rejects(session.command('switch', 'missing'), /未找到网卡/)
  assert.equal(session.status, 'running')
  assert.equal(jobs[0].stop.mock.callCount(), 0)
  await session.command('switch', 'lan')
  assert.equal(jobs[0].stop.mock.callCount(), 1)
  assert.equal(jobs[1].iface, lan)
  jobs[1].ready()
  assert.equal(session.snapshot().elapsed, 0)
  assert.equal(session.snapshot().packets, 0)
  assert.equal(session.snapshot().generation, 1)
  jobs[1].packet()
  await session.command('pause')
  await session.command('switch', 'wifi')
  assert.equal(session.status, 'paused')
  assert.equal(session.iface, wifi)
  assert.equal(session.snapshot().packets, 0)
  assert.equal(jobs.length, 2)
})

test('启动期间断开后等待旧进程彻底停止才重连，重复断开不重复释放', async t => {
  const { session, jobs } = setup(t)
  await session.command('connect')
  const stopping = Promise.withResolvers()
  const stopped = Promise.withResolvers()
  jobs[0].stop.mock.mockImplementation(() => {
    stopping.resolve()
    return stopped.promise
  })
  const disconnect = session.command('disconnect')
  const reconnect = session.command('connect')
  await stopping.promise
  assert.equal(jobs.length, 1)
  stopped.resolve()
  await Promise.all([disconnect, reconnect])
  assert.equal(jobs.length, 2)
  jobs[1].ready()
  await session.command('disconnect')
  await session.command('disconnect')
  assert.equal(jobs[1].stop.mock.callCount(), 1)
  assert.equal(session.status, 'idle')
})

test('采集错误冻结计时并显示原因，主动重试恢复采集', async t => {
  const { session, jobs, advance } = setup(t)
  await session.command('connect')
  jobs[0].ready()
  advance(800)
  jobs[0].fail(new Error('设备已断开'))
  advance(4000)
  assert.equal(session.snapshot().elapsed, 800)
  assert.equal(session.status, 'error')
  assert.equal(session.error, '设备已断开')
  await session.command('start')
  jobs[1].ready()
  assert.equal(session.error, '')
  assert.equal(session.status, 'running')
  advance(100)
  assert.equal(session.snapshot().elapsed, 900)
})

test('错误返回后立即重试也必须等旧进程关闭', async t => {
  const { session, jobs } = setup(t)
  await session.command('connect')
  const closed = Promise.withResolvers()
  jobs[0].stop.mock.mockImplementation(() => closed.promise)
  // 与真实采集进程一样，先发出停止请求，再通知错误，稍后才收到 close。
  jobs[0].stop()
  jobs[0].fail(new Error('抓包启动超时'))
  const retry = session.command('start')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(jobs.length, 1)
  closed.resolve()
  await retry
  assert.equal(jobs.length, 2)
  jobs[1].ready()
  assert.equal(session.status, 'running')
})

test('缺少网卡和同步启动失败均能返回可显示的错误', async t => {
  const { session, jobs } = setup(t, [])
  await session.command('connect')
  assert.match(session.error, /没有可用的网卡/)
  assert.equal(jobs.length, 0)
  const missing = new Session([lan], 4316, () => {}, () => { throw new Error('找不到抓包程序') })
  await missing.command('connect')
  assert.equal(missing.status, 'error')
  assert.equal(missing.error, '找不到抓包程序')
})
