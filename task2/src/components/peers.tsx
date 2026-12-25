import { useState } from 'react'
import { ArrowDown, ArrowLeft, ArrowUp, ArrowDownWideNarrow, Check, ChevronRight, ListFilter, ListTree } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { AddressIcon, SearchBox } from './shared'
import { type Connection, type Peer, addressType, endpoint, number, shortIP, size, time, volume } from '@/lib/traffic'

type Props = {
  peers: Peer[]
  current?: Peer
  select: (ip: string) => void
  openPackets: (ip: string, pair?: Connection) => void
}

function Detail({ peer, openPackets }: { peer: Peer; openPackets: Props['openPackets'] }) {
  return <div className="details">
    <div className="identity">
      <div className="avatar"><AddressIcon ip={peer.ip} size={24}/></div>
      <div><h3>{peer.ip}</h3><span>{addressType(peer.ip)} · {peer.ip.includes(':') ? 'IPv6' : 'IPv4'}</span></div>
    </div>
    <section className="dns-names">
      <h3>DNS 解析来源</h3>
      {peer.names?.length ? peer.names.map(n =>
        <div key={n.name + '/' + n.server}>
          <b>{n.name}</b>
          <span>{n.server} · {time(n.time)}</span>
        </div>) : <p>暂无有效期内的明文 DNS 匹配</p>}
    </section>
    <section className="connections">
      <h3>近期连接</h3>
      {peer.connections?.length ? <>
        <div><span>协议</span><span>本机端口</span><span>对端端口</span><span>流量</span></div>
        <div className="pair-list">
          {peer.connections.map(c =>
            <button key={[c.protocol,c.local,c.localPort,c.peerPort].join('/')}
              title={endpoint(c.local, c.localPort) + ' ↔ ' + endpoint(peer.ip, c.peerPort) + ' · ' + number(c.packets) + ' 个包'}
              onClick={() => openPackets(peer.ip, c)}>
              <span>{c.protocol}</span><span>{c.localPort}</span><b>{c.peerPort}</b><span>{size(c.bytes)}</span>
            </button>)}
        </div>
      </> : <p>暂无可识别的 TCP / UDP 端口</p>}
    </section>
    <dl>
      <div><dt>总流量</dt><dd>{size(volume(peer))}</dd></div>
      <div><dt><ArrowUp size={14} className="up"/>上传</dt><dd>{size(peer.up)}</dd></div>
      <div><dt><ArrowDown size={14} className="down"/>下载</dt><dd>{size(peer.down)}</dd></div>
      <div><dt>数据包</dt><dd>{number(peer.packets)}</dd></div>
      <div><dt>最近通信</dt><dd>{time(peer.last)}</dd></div>
    </dl>
    <h3>协议分布</h3>
    {Object.entries(peer.protocols).sort((a,b) => volume(b[1]) - volume(a[1])).map(([name, flow]) => (
      <div className="protocol" key={name}>
        <div>{name}<span>{size(volume(flow))}</span></div>
        <div className="meter">
          <i className="up" style={{width: 100 * flow.up / volume(peer) + '%'}} />
          <i className="down" style={{width: 100 * flow.down / volume(peer) + '%'}} />
        </div>
      </div>
    ))}
    <Button variant="outline" className="w-full" onClick={() => openPackets(peer.ip)}>查看近期数据包<ChevronRight/></Button>
  </div>
}

const sorts = ['总流量', '最近通信', '数据包', '上传流量', '下载流量']
export function Peers({ peers, current, select, openPackets }: Props) {
  const [query, search] = useState('')
  const [order, sort] = useState(0)
  const value = (p: Peer) => [volume(p), p.last, p.packets, p.up, p.down][order]
  const term = query.trim().toLowerCase()
  const rows = peers.filter(p => p.ip.includes(term) ||
    p.names?.some(n => n.name.includes(term) || n.server.includes(term)) ||
    p.connections?.some(c => String(c.peerPort) === term || String(c.localPort) === term || endpoint(p.ip,c.peerPort) === term)
  ).sort((a,b) => value(b) - value(a))
  return <Card className="panel peers" id="peers">
    {current ? <>
      <div className="panel-title">
        <h2><Button variant="ghost" size="icon-sm" aria-label="返回节点列表" onClick={() => select('')}><ArrowLeft/></Button>节点详情</h2>
      </div>
      <Detail peer={current} openPackets={openPackets}/>
    </> : <>
      <div className="panel-title">
        <h2><ListTree size={19}/>通信节点<Badge variant="secondary">{peers.length}</Badge></h2>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" aria-label="节点排序">{sorts[order]}<ArrowDownWideNarrow/></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {sorts.map((name,i) => <DropdownMenuItem onSelect={() => sort(i)} key={name}>{name}{i===order && <Check className="ml-auto"/>}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <SearchBox value={query} onChange={search}/>
      <div className="rows">
        {rows.map(p => {
          const w = Math.max(3, 100 * volume(p) / Math.max(1, volume(peers[0])))
          const port = p.connections?.[0]?.peerPort
          return <button className="peer-row" key={p.ip} onClick={() => select(p.ip)} title={endpoint(p.ip,port)}>
            <span className="avatar"><AddressIcon ip={p.ip}/></span>
            <span className="row-inner">
              <span className="row-meta">
                <b>{port != null && p.ip.includes(':') ? '[' + shortIP(p.ip) + ']' : shortIP(p.ip)}
                  {port != null && <em title="最近一次通信的对端端口">:{port}</em>}</b>
                <span>{order === 1 ? time(p.last) : order === 2 ? number(p.packets) : size(value(p))}</span>
              </span>
              {p.names?.[0] && <span className="row-domain">{p.names[0].name}</span>}
              <span className="meter">
                <i className="up" style={{width: w * p.up / volume(p) + '%'}}/>
                <i className="down" style={{width: w * p.down / volume(p) + '%'}}/>
              </span>
            </span>
            <ChevronRight size={14}/>
          </button>
        })}
        {!rows.length && <div className="no-rows"><ListFilter size={24}/>{query ? '未找到匹配的节点' : '暂无通信节点'}</div>}
      </div>
    </>}
  </Card>
}
