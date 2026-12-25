import { useState } from 'react'
import { ArrowDown, ArrowUp, Download, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ProtocolSelect, SearchBox } from './shared'
import { endpoint, number, time, useRecords, type Connection, type Packet, type Snapshot } from '@/lib/traffic'

function addresses(p: Packet) {
  const local = { ip:p.local, port:p.localPort }, remote = { ip:p.peer, port:p.peerPort }
  return p.direction === 'up' ? [local, remote] : [remote, local]
}
const columns = ['序号', '时间', '方向', '源 IP / 端口', '目的 IP / 端口', '协议', 'DNS 域名 / 来源', '长度 (B)']
const csvColumns = ['序号', '时间', '方向', '源 IP', '源端口', '目的 IP', '目的端口', '协议', 'DNS 域名', 'DNS 服务器', '长度 (B)']
const stamp = (p: Packet) => time(p.time) + '.' + String(p.time % 1000).padStart(3, '0')
const dir = (p: Packet) => p.direction === 'up' ? '上传' : '下载'

function download(list: Packet[]) {
  const lines = list.map(p => {
    const dns = p.dns ?? p.resolution
    return [p.seq, stamp(p), dir(p), ...addresses(p).flatMap(a => [a.ip,a.port]), p.protocol,
      dns?.name.replace(/^-/, "'-"), dns?.server, p.bytes].join(',')
  })
  const blob = new Blob(['\ufeff' + [csvColumns.join(','), ...lines].join('\r\n')], { type: 'text/csv;charset=UTF-8' })
  const a = document.createElement('a')
  a.download = 'NetScope-' + Date.now() + '.csv'
  a.href = URL.createObjectURL(blob)
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

function DnsCell({ packet }: { packet: Packet }) {
  const dns = packet.dns ?? packet.resolution
  if (!dns) return <td className="empty-dns">—</td>
  return <td className="dns-cell"><div title={dns.name}>{dns.name}</div>
    <small>{packet.dns ? (packet.dns.response ? '应答' : '查询') : '关联'} · {dns.server}</small></td>
}

export function Packets({ data, address, initialProtocol, initialPair }: {
  data: Snapshot; address: string; initialProtocol: string; initialPair?: Connection
}) {
  const {items: packets, failed} = useRecords<Packet>('/api/packets', data)
  const [pair, setPair] = useState(initialPair)
  const [query, search] = useState(address)
  const [protocol, filter] = useState(initialProtocol)
  const [page, setPage] = useState(0)

  const options = new Set(packets.map(p => p.protocol))
  if (protocol !== 'all') options.add(protocol)
  const term = query.trim().toLowerCase()
  const matches = packets.filter(p => {
    if (protocol !== 'all' && p.protocol !== protocol) return false
    if (pair && (p.local !== pair.local || p.localPort !== pair.localPort || p.peerPort !== pair.peerPort)) return false
    if (address && term === address) return p.peer === address
    const dns = p.dns ?? p.resolution
    return p.local.includes(term) || p.peer.includes(term) ||
      addresses(p).some(a => String(a.port ?? '') === term || endpoint(a.ip, a.port) === term) ||
      dns?.name.includes(term) || dns?.server.includes(term)
  })
  const pages = Math.max(1, Math.ceil(matches.length/50))
  const n = Math.min(pages-1, page)
  return <Card className="panel packet-view">
    <div className="panel-title">
      <h2>最近 500 个数据包<Badge variant="secondary">{matches.length}</Badge></h2>
      <div className="actions">
        {pair && <Button size="sm" variant="secondary" onClick={() => {setPair(undefined); setPage(0)}}>
          {pair.localPort} ↔ {pair.peerPort}<X/></Button>}
        <SearchBox value={query} onChange={q => { search(q); setPair(undefined); setPage(0) }} />
        <ProtocolSelect value={protocol} onChange={p => { filter(p); setPair(undefined); setPage(0) }} options={[...options].sort()}/>
        <Button variant="outline" size="sm" disabled={!matches.length} onClick={() => download(matches)}><Download/>导出 CSV</Button>
      </div>
    </div>
    <div className="table-scroll">
      <table>
        <thead><tr>{columns.map(label => <th key={label}>{label}</th>)}</tr></thead>
        <tbody>
          {matches.slice(n*50, (n+1)*50).map(p => <tr key={p.seq}>
            <td>{number(p.seq)}</td><td>{stamp(p)}</td>
            <td><span className={p.direction}>{p.direction === 'up' ? <ArrowUp/> : <ArrowDown/>}{dir(p)}</span></td>
            {addresses(p).map(({ip, port},i) => <td key={i}>
              {ip.includes(':') && port != null ? '[' + ip + ']' : ip}{port != null && <em>:{port}</em>}
            </td>)}
            <td>{p.protocol}</td><DnsCell packet={p}/><td>{number(p.bytes)}</td>
          </tr>)}
        </tbody>
      </table>
      {failed ? <div role="alert">未能获取最新数据包，正在重试…</div> : !matches.length &&
        <div className="no-rows">最近 500 个数据包中暂无匹配记录</div>}
    </div>
    <div className="pages">
      <Button size="sm" variant="outline" disabled={!n} onClick={() => setPage(n-1)}>上一页</Button>
      {n+1} / {pages}
      <Button size="sm" variant="outline" disabled={n+1===pages} onClick={() => setPage(n+1)}>下一页</Button>
    </div>
  </Card>
}
