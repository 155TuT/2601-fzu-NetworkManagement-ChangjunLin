import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { Maximize, Minimize, Minus, Monitor, Plus, Scan, Share2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { AddressIcon, ProtocolSelect, Tip } from './shared'
import { type Peer, shortIP, size } from '@/lib/traffic'

// The largest flows are distributed around the hub instead of clustering
// together. Coordinates are normalized to the space left after label margins.
const wide = [
  [-.83, -.54], [.83, .48], [.43, -.94], [-.38, .98],
  [-.99, .11], [.99, -.19], [-.46, -.98], [.41, .88],
  [.06, -.76], [-.72, .66], [.79, -.83], [.01, .91],
]
const medium = [
  [-.88, -.52], [.86, .48], [.46, -.91], [-.48, .88],
  [-.98, .21], [.99, -.29], [-.34, -.97], [.22, .93],
]
const narrow = [
  [-.83, -.95], [.84, .96], [.81, -.93], [-.80, .92],
  [-1, -.07], [1, -.08],
]

type GraphProps = {
  peers: Peer[]
  address: string
  egress: ReactNode
  current: string
  select: (ip: string) => void
  now: number
  running: boolean
  filter: string
  change: (v: string) => void
  protocols: string[]
}
const initial = { zoom: 1, x: 0, y: 0 }

function Link({ x, y, peer, now, running, focus, index }: {
  x: number; y: number; peer: Peer; now: number; running: boolean; focus: string; index: number
}) {
  const len = Math.hypot(x, y) || 1
  const bend = Math.min(len * .09, 30)
  return <g className={'link' + (focus === peer.ip ? ' highlighted' : '') + (focus && focus !== peer.ip ? ' faded' : '')}>
    {(['up','down'] as const).map(dir => {
      if (!peer[dir]) return null
      const up = dir === 'up'
      const delta = bend * (up ? 1 : -1)
      const arc = ' Q' + (x/2 - y/len*delta) + ',' + (y/2 + x/len*delta) + ' '
      const end = x + ',' + y
      const d = up ? 'M0,0' + arc + end : 'M' + end + arc + '0,0'
      const last = (up ? peer.lastUp : peer.lastDown) ?? 0
      const active = now - last < 3500
      return <g className={dir + (active ? ' active' : '')} key={dir}>
        <path d={d} className="wire" strokeWidth={.8 + Math.min(Math.log10(peer[dir]) / 6, 1.4)} />
        {active && running && <path d={d} pathLength="100" className="pulse" style={{
          animationDelay: -(index * .43 + (up ? .5 : 0)) + 's',
          animationDuration: (1.3 + (index % 4) * .21) + 's',
        }} />}
      </g>
    })}
  </g>
}

function PeerTip({ peer }: { peer: Peer }) {
  const latest = peer.connections?.[0]
  return <div className="node-tip">
    {peer.ip}
    {latest && <div>{latest.protocol} · 本机 {latest.localPort} ↔ 对端 {latest.peerPort}</div>}
    {peer.names?.[0] && <div>{peer.names[0].name} · DNS {peer.names[0].server}</div>}
    <div>↑ {size(peer.up)}　↓ {size(peer.down)}</div>
  </div>
}

export function Topology({ peers, address, egress, current, select, now, running, filter, change, protocols }: GraphProps) {
  const stage = useRef<HTMLDivElement>(null)
  const [{ width, height }, resize] = useState({ width: 0, height: 0 })
  const [view, move] = useState(initial)
  const [full, fullscreen] = useState(false)
  const [hover, setHover] = useState('')
  const drag = useRef<{x: number; y: number; id: number} | null>(null)
  const lastOrder = useRef<string[]>([])
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => resize(entry.contentRect))
    observer.observe(stage.current!)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    if (!full) return
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') { fullscreen(false); move(initial) }
    }
    document.addEventListener('keydown', escape)
    document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', escape); document.body.style.overflow = '' }
  }, [full])

  const compact = width < 510
  const layout = compact ? narrow : width < 745 || height < 420 ? medium : wide
  // Promote recently active peers while retaining volume order in both groups.
  const live = (p: Peer) => now - p.last < 15000
  const top = peers.filter(live).concat(peers.filter(p => !live(p))).slice(0, layout.length)
  const pin = peers.find(p => p.ip === current)
  if (pin && !top.includes(pin)) top[top.length-1] = pin
  const byIP = new Map(top.map(p => [p.ip, p]))
  // Preserve the positions of peers that stay in the top set across updates.
  const previous = lastOrder.current.slice(0, top.length)
  const added = top.filter(p => !previous.includes(p.ip))
  const nodes = top.map((_, i) => {
    const p = byIP.get(previous[i]) ?? added.shift()!
    const coords = top.length === 1 ? [.78,-.55] : layout[i]
    return {
      p, x: coords[0] * (width/2 - (compact ? 52 : 72)),
      y: coords[1] * (height/2 - (compact ? 60 : 65)),
    }
  })
  useLayoutEffect(() => { lastOrder.current = nodes.map(n => n.p.ip) })

  function zoom(amount: number) {
    move(v => {
      const z = Math.min(2.5, Math.max(.5, Math.round((v.zoom + amount) * 10) / 10))
      return { zoom: z, x: v.x * z / v.zoom, y: v.y * z / v.zoom }
    })
  }
  function pan(e: PointerEvent) {
    const a = drag.current
    if (!a || e.pointerId !== a.id) return
    const bound = (v: number, length: number) => Math.max(-length/2, Math.min(length/2, v))
    move({ ...view, x: bound(e.clientX - a.x, width*view.zoom), y: bound(e.clientY - a.y, height*view.zoom) })
  }
  const focus = byIP.has(hover) ? hover : current
  return <Card className={'topology panel' + (full ? ' expanded' : '')}>
    <div className="panel-title">
      <h2><Share2 size={18}/>网络拓扑</h2>
      {egress}
      <div className="actions">
        <ProtocolSelect value={filter} onChange={change} options={protocols}/>
        <Tip label={full ? '退出全屏' : '全屏展示'}>
          <Button variant="outline" size="icon-sm" aria-label={full ? '退出全屏' : '全屏展示'}
            onClick={() => { fullscreen(!full); move(initial) }}>
            {full ? <Minimize/> : <Maximize/>}
          </Button>
        </Tip>
      </div>
    </div>
    <div className="plot">
      <div ref={stage} className="stage" onDoubleClick={() => move(initial)}
        onPointerDown={e => {
          if (e.button !== 0 || (e.target as Element).closest('button')) return
          drag.current = { x: e.clientX - view.x, y: e.clientY - view.y, id: e.pointerId }
          e.currentTarget.setPointerCapture(e.pointerId)
        }} onPointerMove={pan} onLostPointerCapture={() => { drag.current = null }}>
        <div className="world" style={{ transform: 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.zoom + ')' }}>
          <div className="orbits"><i/><i/><i/></div>
          <svg className="links" overflow="visible" aria-hidden="true">
            {nodes.map(({p,x,y},i) => <Link key={p.ip} x={x} y={y} peer={p} index={i} now={now} running={running} focus={focus} />)}
          </svg>
          {nodes.map(({p,x,y}) => (
            <Tip key={p.ip} label={<PeerTip peer={p}/>}>
              <button className={'peer' + (now - p.last < 3500 ? ' live' : '') +
                  (focus === p.ip ? ' picked' : '') + (focus && focus !== p.ip ? ' faded' : '')}
                aria-label={'查看节点 ' + p.ip} aria-pressed={current === p.ip}
                style={{ left: x, top: y }}
                onClick={() => { select(current === p.ip ? '' : p.ip); if (full) { fullscreen(false); move(initial) } }}
                onMouseEnter={() => setHover(p.ip)} onMouseLeave={() => setHover('')}
                onFocus={() => setHover(p.ip)} onBlur={() => setHover('')}>
                <span className="icon-ring"><AddressIcon ip={p.ip} size={21}/></span>
                <span className="peer-label">{shortIP(p.ip)}</span>
              </button>
            </Tip>
          ))}
          <div className={'hub' + (running ? ' running' : '')}>
            <span className="hub-icon"><Monitor strokeWidth={1.9}/></span>
            <div className="hub-label">本机<span>{shortIP(address)}</span></div>
          </div>
        </div>
      </div>
      <div className="legend">
        <span className="up"><i/>上传</span><span className="down"><i/>下载</span>
        <Tip label="优先显示近 15 秒内有通信的高流量节点，可从列表选择其他节点">
          <span className="node-count">{peers.length ? '显示 ' + nodes.length + ' / ' + peers.length + ' 个节点' : running ? '等待匹配的流量' : ''}</span>
        </Tip>
      </div>
      <div className="zoom-tools">
        <Button aria-label="缩小" variant="ghost" size="icon-sm" onClick={() => zoom(-.2)} disabled={view.zoom <= .5}><Minus/></Button>
        <button onClick={() => move(initial)} aria-label="还原缩放">{Math.round(view.zoom * 100)}%</button>
        <Button aria-label="放大" variant="ghost" size="icon-sm" onClick={() => zoom(.2)} disabled={view.zoom >= 2.5}><Plus/></Button>
        <span/>
        <Tip label="重置视图"><Button variant="ghost" size="icon-sm" aria-label="重置视图" onClick={() => move(initial)}><Scan/></Button></Tip>
      </div>
    </div>
  </Card>
}
