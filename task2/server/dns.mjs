const types = new Map([
  [1, 'A'], [2, 'NS'], [5, 'CNAME'], [6, 'SOA'], [12, 'PTR'], [15, 'MX'], [16, 'TXT'],
  [28, 'AAAA'], [33, 'SRV'], [43, 'DS'], [48, 'DNSKEY'], [64, 'SVCB'], [65, 'HTTPS'], [255, 'ANY'],
])

// Only standard, single-question Internet DNS. Malformed names, incomplete
// messages and unrelated answer records must not create address associations.
export function decodeDns(data, response, server, address) {
  if (data.length < 12 || data.readUInt16BE(4) !== 1) return
  const flags = data.readUInt16BE(2)
  const count = data.readUInt16BE(6)
  if (!!(flags & 0x8000) !== response || (flags & 0x7a00) || count > 128 || (!response && count)) return

  const boundaries = new Set()
  function readName(pos) {
    const labels = []
    let end, jumps = 0, size = 1
    while (pos < data.length) {
      const len = data[pos]
      if (len === 0) return { name: labels.join('.').toLowerCase(), end: end ?? pos + 1 }
      if (len >= 0xc0) {
        if (pos + 2 > data.length) return
        const target = data.readUInt16BE(pos) & 0x3fff
        if (target >= pos || !boundaries.has(target) || ++jumps > 16) return
        end ??= pos + 2
        boundaries.add(pos)
        pos = target
        continue
      }
      size += len + 1
      if (len > 63 || size > 255 || pos + len + 1 > data.length) return
      const label = data.toString('latin1', pos + 1, pos + len + 1)
      if (!/^[a-zA-Z0-9_-]+$/.test(label)) return
      boundaries.add(pos)
      labels.push(label)
      pos += len + 1
    }
  }

  const question = readName(12)
  if (!question?.name || question.end + 4 > data.length || data.readUInt16BE(question.end + 2) !== 1) return
  const type = data.readUInt16BE(question.end)
  const dns = {
    id: data.readUInt16BE(0), name: question.name, type: types.get(type) ?? 'TYPE' + type,
    response, answers: [], server,
  }
  if (!response || (flags & 15) || ![1, 28, 255].includes(type)) return dns

  const aliases = new Map(), records = []
  let pos = question.end + 4
  for (let i = 0; i < count; i++) {
    const owner = readName(pos)
    if (!owner || owner.end + 10 > data.length) return
    const kind = data.readUInt16BE(owner.end)
    const klass = data.readUInt16BE(owner.end + 2)
    const ttl = data.readUInt32BE(owner.end + 4)
    const size = data.readUInt16BE(owner.end + 8)
    const start = owner.end + 10
    pos = start + size
    if (pos > data.length) return
    if (klass !== 1) continue
    if (kind === 5) {
      const target = readName(start)
      if (!target?.name || target.end !== pos || aliases.has(owner.name)) return
      aliases.set(owner.name, { name: target.name, ttl })
    } else if ((type === kind || type === 255) && ((kind === 1 && size === 4) || (kind === 28 && size === 16))) {
      records.push({ owner: owner.name, ip: address(data, start, kind === 1 ? 4 : 6), ttl })
    }
  }

  // Follow only the question's own CNAME chain, independent of wire order.
  let name = dns.name, lifetime = Infinity
  for (let depth = 0; aliases.has(name); depth++) {
    const alias = aliases.get(name)
    if (depth >= 16 || !alias.ttl || alias.ttl > 0x7fffffff) return dns
    name = alias.name
    lifetime = Math.min(lifetime, alias.ttl)
  }
  const answers = new Map()
  for (const { owner, ip, ttl } of records) {
    if (owner === name && ttl && ttl <= 0x7fffffff) {
      answers.set(ip, Math.min(ttl, lifetime, answers.get(ip) ?? Infinity))
    }
  }
  dns.answers = Array.from(answers, ([ip, ttl]) => ({ ip, ttl }))
  return dns
}
