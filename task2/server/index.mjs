import { createServer } from 'node:http'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { extname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { listInterfaces } from './capture.mjs'
import { Session } from './session.mjs'
import { getEgress } from './egress.mjs'

const dev = process.argv.includes('--dev')
const dist = fileURLToPath(new URL('../dist/', import.meta.url))
const port = Number(process.env.PORT || 4316)
const clients = new Set()
let vite, release, ticker, closing = false

if (!dev && !existsSync(resolve(dist, 'index.html'))) {
  console.error('请先执行 npm run build，或用 npm run dev 启动开发服务。')
  process.exit(1)
}

function broadcast() {
  if (!clients.size) return
  const message = 'data: ' + JSON.stringify(session.snapshot()) + '\n\n'
  for (const res of clients) {
    if (!res.writableNeedDrain && !res.destroyed) res.write(message)
  }
}

const session = new Session(await listInterfaces(), port, broadcast)
const contentTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
}
function serve(path, res) {
  const file = resolve(dist, path === '/' ? 'index.html' : '.' + path)
  const type = contentTypes[extname(file)]
  if (!file.startsWith(dist) || !type || !existsSync(file) || !statSync(file).isFile()) {
    return res.writeHead(404).end()
  }
  res.writeHead(200, { 'Content-Type': type })
  createReadStream(file).on('error', () => res.destroy()).pipe(res)
}

const server = createServer(async (req, res) => {
  const host = req.headers.host
  const origin = 'http://' + host
  const path = req.url.split('?')[0]
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  if (closing || !['127.0.0.1:' + port, 'localhost:' + port].includes(host)) return res.writeHead(403).end()
  if (!path.startsWith('/api/')) {
    if (vite) return vite.middlewares(req, res)
    return serve(path, res)
  }

  res.setHeader('Cache-Control', 'no-store')
  if ((req.headers.origin && req.headers.origin !== origin) ||
      (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) {
    return res.writeHead(403).end()
  }
  if (req.method === 'GET' && path === '/api/stream') {
    clearTimeout(release)
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' })
    res.write('retry: 1800\n\n')
    clients.add(res)
    res.on('close', () => {
      clients.delete(res)
      if (!clients.size && !closing) {
        clearInterval(ticker)
        release = setTimeout(() => session.command('disconnect'), 3000)
      }
    })
    if (clients.size === 1) ticker = setInterval(broadcast, 1000)
    await session.command('connect')
    broadcast()
    return
  }
  if (req.method === 'GET' && path === '/api/packets') {
    return res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify(session.traffic.recent()))
  }
  if (req.method === 'GET' && path === '/api/dns') {
    return res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify(session.traffic.dns.recent()))
  }
  if (req.method === 'POST' && ['/api/control', '/api/egress'].includes(path) && req.headers.origin === origin &&
      req.headers['content-type'] === 'application/json' && clients.size) {
    try {
      let body = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        body += chunk
        if (body.length > 1024) return res.writeHead(413).end()
      }
      const { action, id } = JSON.parse(body)
      if (path === '/api/egress') {
        if (!clients.size || !session.iface || id !== session.iface.id) return res.writeHead(409).end()
        res.setHeader('Content-Type', 'application/json')
        try {
          const result = await getEgress(session.iface, { refresh: action === 'refresh' })
          if (session.iface.id !== id) return res.writeHead(409).end()
          return res.end(JSON.stringify(result))
        } catch (err) {
          return res.writeHead(502).end(JSON.stringify({ error: err.message }))
        }
      }
      if (!['pause','start','switch','reset'].includes(action) || !clients.size) return res.writeHead(400).end()
      await session.command(action, id)
      return res.writeHead(204).end()
    } catch { return res.writeHead(400).end() }
  }
  res.writeHead(404).end()
})

if (dev) {
  const { createServer: createVite } = await import('vite')
  vite = await createVite({ server: { middlewareMode: true, hmr: { server }, cors: false }, appType: 'spa' })
}
server.listen(port, '127.0.0.1', () => console.log('NetScope  http://127.0.0.1:' + port))

async function close() {
  if (closing) return
  closing = true
  clearInterval(ticker)
  clearTimeout(release)
  server.close()
  for (const res of clients) res.end()
  await session.command('disconnect')
  await vite?.close()
  server.closeAllConnections()
}
process.on('SIGINT', close)
process.on('SIGTERM', close)
process.on('SIGHUP', close)
