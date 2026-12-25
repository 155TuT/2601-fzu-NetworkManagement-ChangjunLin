import https from 'node:https'
import { BlockList, isIP } from 'node:net'

const hosts = { 4: 'api.ipify.org', 6: 'api6.ipify.org' }
const cache = new Map()

// Private and carrier-grade NAT addresses are valid sources for an IPv4
// probe, but cannot be the public address returned by the service.
const nonPublic = new BlockList()
const nat = new BlockList()
for (const [base, bits] of [
  ['10.0.0.0', 8], ['100.64.0.0', 10], ['172.16.0.0', 12], ['192.168.0.0', 16],
]) nat.addSubnet(base, bits)
for (const [base, bits] of [
  ['0.0.0.0', 8], ['127.0.0.0', 8], ['169.254.0.0', 16], ['192.0.0.0', 24],
  ['192.0.2.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 3],
]) nonPublic.addSubnet(base, bits)
nonPublic.addSubnet('2001:db8::', 32, 'ipv6')
nonPublic.addSubnet('3fff::', 20, 'ipv6')

function isPublic(ip, family) {
  if (isIP(ip) !== family || ip.includes('%')) return false
  if (family === 4) return !nonPublic.check(ip) && !nat.check(ip)
  return /^[23]/.test(ip) && !nonPublic.check(ip, 'ipv6')
}

function probe(family, localAddress) {
  return new Promise((resolve, reject) => {
    // One direct socket per probe. No redirects, credentials, or supplied URLs.
    const options = { localAddress, family, agent: false, signal: AbortSignal.timeout(5000) }
    https.get('https://' + hosts[family] + '/', options, res => {
      res.on('error', reject)
      const invalid = () => {
        reject(new Error('invalid response'))
        res.destroy()
      }
      if (res.statusCode !== 200) return invalid()
      let text = ''
      res.on('data', chunk => {
        if (text.length + chunk.length > 64) return invalid()
        text += chunk.toString('utf8')
      })
      res.on('end', () => {
        const ip = text.trim()
        if (!isPublic(ip, family)) return invalid()
        resolve(ip)
      })
    }).on('error', reject)
  })
}

async function query(sources) {
  const result = {}, errors = {}
  const fallback = []
  await Promise.all(sources.map(async ([family, address]) => {
    const key = 'ipv' + family
    try {
      result[key] = await probe(family, address)
    } catch (err) {
      // Policy routing can make the interface-bound socket unreachable even
      // when the host has internet access. Never retry invalid server replies.
      if (err.name === 'AbortError' ||
          ['EADDRNOTAVAIL','ENETUNREACH','EHOSTUNREACH','ETIMEDOUT','ECONNRESET'].includes(err.code)) {
        try {
          result[key] = await probe(family)
          fallback.push(key)
          return
        } catch (retryError) { err = retryError }
      }
      errors[key] = err.name === 'AbortError' ? 'IPv' + family + ' 查询超时' : 'IPv' + family + ' 出口查询失败'
    }
  }))
  if (!result.ipv4 && !result.ipv6) {
    throw new Error(Object.values(errors).join('，') + '。请检查所选网卡是否能连接 ipify。')
  }
  if (Object.keys(errors).length) result.errors = errors
  if (fallback.length) result.systemRoute = fallback
  return { ...result, checkedAt: Date.now() }
}

export async function getEgress(iface, { refresh = false } = {}) {
  const addresses = iface?.addresses ?? []
  const v4 = addresses.find(ip => isIP(ip) === 4 && !nonPublic.check(ip))
  const v6 = addresses.find(ip => isPublic(ip, 6))
  const sources = [[4, v4], [6, v6]].filter(([, ip]) => ip)
  if (!sources.length) throw new Error('此网卡没有可用于查询公网出口的地址。')

  const key = JSON.stringify([iface.id, v4, v6])
  const previous = cache.get(key)
  if (previous) {
    const ttl = refresh || previous.failed ? 5000 : 60000
    if (previous.completed === undefined || Date.now() - previous.completed < ttl) return previous.task
  }
  const entry = { task: query(sources) }
  cache.set(key, entry)
  try {
    return await entry.task
  } catch (err) {
    entry.failed = true
    throw err
  } finally {
    entry.completed = Date.now()
  }
}
