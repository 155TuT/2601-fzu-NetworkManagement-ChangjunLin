import { decodeDns } from './dns.mjs'

// dumpcap -F pcap writes classic pcap. Only retain incomplete records between reads.
const protocols = new Map([
  [1, 'ICMP'], [2, 'IGMP'], [6, 'TCP'], [17, 'UDP'], [47, 'GRE'], [50, 'ESP'],
  [51, 'AH'], [58, 'ICMPv6'], [132, 'SCTP'],
])
const offsets = new Map([
  [0, 4], [108, 4], // Npcap loopback, BSD loopback
  [1, 14], [101, 0], [228, 0], [229, 0], // Ethernet, raw IP
  [113, 16], [276, 20], // Linux cooked capture
])

function address(data, offset, version) {
  if (version === 4) return data.subarray(offset, offset + 4).join('.')
  const words = []
  for (let i = 0; i < 16; i += 2) words.push(data.readUInt16BE(offset + i).toString(16))
  // Use the same compressed notation as the local interface list.
  return new URL('http://[' + words.join(':') + ']').hostname.slice(1, -1)
}

function dnsMessage(data, pos, tcp) {
  if (!tcp) {
    if (pos + 8 > data.length) return
    const size = data.readUInt16BE(pos + 4)
    if (size >= 20 && pos + size <= data.length) return data.subarray(pos + 8, pos + size)
    return
  }
  if (pos + 20 > data.length) return
  const header = (data[pos + 12] >> 4) * 4
  if (header < 20 || pos + header + 2 > data.length) return
  pos += header
  // Only decode the first complete length-prefixed message, never join segments.
  const size = data.readUInt16BE(pos)
  if (pos + 2 + size <= data.length) return data.subarray(pos + 2, pos + 2 + size)
}

function packet(data, link, locals, bytes, time) {
  let offset = offsets.get(link)
  if (link === 1) {
    while (offset <= data.length) {
      const type = data.readUInt16BE(offset - 2)
      if (type === 0x0800 || type === 0x86dd) break
      if (type !== 0x8100 && type !== 0x88a8) return
      offset += 4
    }
  }
  const version = data[offset] >> 4
  if (version !== 4 && version !== 6) return
  const ipv4 = version === 4
  let cursor = offset + (ipv4 ? 20 : 40)
  if (cursor > data.length) return
  const src = address(data, offset + (ipv4 ? 12 : 8), version)
  const dst = address(data, offset + (ipv4 ? 16 : 24), version)
  const up = locals.has(src)
  if (!up && !locals.has(dst)) return
  let proto = data[offset + (ipv4 ? 9 : 6)]
  // Respect the IP length even if an Ethernet frame has padding.
  const length = ipv4 ? data.readUInt16BE(offset + 2) : 40 + data.readUInt16BE(offset + 4)
  data = data.subarray(0, offset + length)
  let fragmented = false, initial = true
  if (ipv4) {
    const flags = data.length >= cursor ? data.readUInt16BE(offset + 6) : 0
    const header = (data[offset] & 15) * 4
    initial = !(flags & 0x1fff) && header >= 20
    fragmented = !!(flags & 0x2000)
    cursor = offset + header
  } else {
    // A non-initial fragment does not start with the next header.
    while (initial && [0, 43, 44, 60].includes(proto) && cursor + 8 <= data.length) {
      if (proto === 44) {
        const flags = data.readUInt16BE(cursor + 2)
        initial = !(flags & 0xfff8)
        fragmented = !!(flags & 1)
      }
      const size = proto === 44 ? 8 : (data[cursor + 1] + 1) * 8
      proto = data[cursor]
      cursor += size
    }
  }
  const event = {
    peer: up ? dst : src, local: up ? src : dst, direction: up ? 'up' : 'down',
    protocol: protocols.get(proto) ?? 'IP-' + proto, bytes, time,
  }
  if (!initial || (proto !== 6 && proto !== 17) || cursor + 4 > data.length) return event
  event.localPort = data.readUInt16BE(cursor + (up ? 0 : 2))
  event.peerPort = data.readUInt16BE(cursor + (up ? 2 : 0))
  if (event.peerPort === 53 && !fragmented && !locals.has(event.peer)) {
    const message = dnsMessage(data, cursor, proto === 6)
    const dns = message && decodeDns(message, !up, event.peer, address)
    if (dns) event.dns = dns
  }
  return event
}

export function pcapReader(addresses, onPacket, onReady) {
  const locals = new Set(addresses)
  let rest = Buffer.alloc(0)
  let link, read, divisor
  return chunk => {
    const buf = rest.length ? Buffer.concat([rest, chunk]) : chunk
    let pos = 0
    if (link === undefined && buf.length >= 24) {
      const magic = buf.readUInt32LE()
      const little = magic === 0xa1b2c3d4 || magic === 0xa1b23c4d
      if (!little && magic !== 0xd4c3b2a1 && magic !== 0x4d3cb2a1) throw new Error('无法识别抓包格式')
      read = little ? (b, n) => b.readUInt32LE(n) : (b, n) => b.readUInt32BE(n)
      divisor = read(buf, 0) === 0xa1b23c4d ? 1e6 : 1e3
      link = read(buf, 20) & 0xffff
      if (!offsets.has(link)) throw new Error('暂不支持该网卡的链路类型 ' + link)
      pos = 24
      onReady?.()
    }
    while (link !== undefined && pos + 16 <= buf.length) {
      const len = read(buf, pos + 8)
      if (len > 262144) throw new Error('无效的抓包记录长度')
      if (pos + 16 + len > buf.length) break
      const time = read(buf, pos) * 1000 + Math.floor(read(buf, pos + 4) / divisor)
      // Throughput counts the original frame size, not the captured prefix.
      const event = packet(buf.subarray(pos + 16, pos + 16 + len), link, locals, read(buf, pos + 12), time)
      if (event) onPacket(event)
      pos += 16 + len
    }
    // Avoid retaining a large completed read behind a small remainder.
    rest = Buffer.from(buf.subarray(pos))
  }
}
