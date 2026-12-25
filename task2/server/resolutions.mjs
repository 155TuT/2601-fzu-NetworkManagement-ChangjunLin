// Keep a DNS association only when we saw both sides of the same exchange.
// A DNS server can return several addresses and one address can host many names.
const windowMs = 15000
const cap = 200
const key = (pkt, dns) => JSON.stringify([pkt.local, pkt.localPort, pkt.protocol,
  dns.server, dns.id, dns.name, dns.type])

function remember(map, id, item, max) {
  map.delete(id)
  map.set(id, item)
  if (map.size > max) map.delete(map.keys().next().value)
}

export class Resolutions {
  #queries = new Map()
  #addresses = new Map()
  #records = new Map()

  observe(pkt, seq) {
    const { dns, time, protocol } = pkt
    const id = key(pkt, dns)
    const base = { seq, protocol, time, server: dns.server, name: dns.name, type: dns.type }
    if (!dns.response) {
      remember(this.#queries, id, base, 1024)
      remember(this.#records, seq, { ...base, state: 'query', answers: [] }, cap)
      return
    }
    const request = this.#queries.get(id)
    const matched = !!request && request.time <= time && time - request.time <= windowMs
    if (matched) {
      this.#queries.delete(id)
      this.#records.delete(request.seq)
    }
    remember(this.#records, seq, {
      ...base, state: matched ? 'matched' : 'response', answers: dns.answers,
    }, cap)
    if (!matched) return
    for (const { ip, ttl } of dns.answers) {
      if (!(ttl > 0)) continue
      const entries = this.forIP(ip, time).filter(r => r.name !== dns.name || r.server !== dns.server)
      const entry = { name: dns.name, server: dns.server, time, expires: time + ttl * 1000 }
      remember(this.#addresses, ip, [entry, ...entries.slice(0, 7)], 2048)
    }
  }

  forIP(ip, time) {
    return this.#addresses.get(ip)?.filter(e => e.time <= time && e.expires > time) ?? []
  }

  recent() {
    return Array.from(this.#records.values()).reverse()
  }
}
