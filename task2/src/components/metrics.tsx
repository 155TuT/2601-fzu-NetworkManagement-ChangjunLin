import { ArrowDown, ArrowUp, Box, Layers3 } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { Tip } from './shared'
import { bytes, number, size, volume, type Snapshot } from '@/lib/traffic'

function Sparkline({ values, id }: { values: number[]; id: string }) {
  // The per-second series can span several orders of magnitude.
  const max = Math.max(1, ...values)
  const pts = values.map((n, i) => [i * 120 / (values.length - 1), 39 - Math.sqrt(n / max) * 35])
  if (pts.length < 2) return null
  let path = 'M0,' + pts[0][1]
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i-1], [x, y] = pts[i]
    const middle = (x0+x) / 2
    path += ' C' + middle + ',' + y0 + ' ' + middle + ',' + y + ' ' + x + ',' + y
  }
  return <svg viewBox="0 0 122 46" className="spark" preserveAspectRatio="none" aria-hidden>
    <defs><linearGradient x1="0" x2="0" y1="0" y2="1" id={id}>
      <stop stopColor="currentColor" stopOpacity=".26" />
      <stop offset="1" stopColor="currentColor" stopOpacity=".01" />
    </linearGradient></defs>
    <path d={path + ' V46H0Z'} fill={'url(#'+id+')'} />
    <path d={path} stroke="currentColor" fill="none" strokeWidth="1.8" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
  </svg>
}

export function Metrics({ data }: { data: Snapshot }) {
  // End each graph on the last complete second, not the current partial bin.
  const series = data.history.slice(-31, -1)
  const last = series.at(-1)
  const [up, u] = bytes(last?.up ?? 0)
  const [down, d] = bytes(last?.down ?? 0)
  const [sum, s] = bytes(volume(data))
  const cards = [
    { title: '上传速率', Icon: ArrowUp, value: up, unit: u+'/s', tint: 'up',
      points: series.map(h => h.up), tip: '累计上传 ' + size(data.up) },
    { title: '下载速率', Icon: ArrowDown, value: down, unit: d+'/s', tint: 'down',
      points: series.map(h => h.down), tip: '累计下载 ' + size(data.down) },
    { title: '总流量', Icon: Layers3, value: sum, unit: s, tint: 'sum',
      points: series.map(volume), tip: '上传与下载合计，曲线显示最近 30 秒每秒流量' },
    { title: '数据包', Icon: Box, value: number(data.packets), unit: '个', tint: 'packets',
      points: series.map(h => h.packets), tip: '本次采集的总包数，曲线显示最近 30 秒每秒包数' },
  ]
  return <section className="metrics" aria-label="实时统计">
    {cards.map(({title, Icon, value, unit, points, tint, tip}) =>
      <Tip key={tint} label={tip}>
        <Card className={'metric ' + tint}>
          <div className="metric-title"><Icon strokeWidth={2.1} size={17}/>{title}</div>
          <div className="metric-row">
            <strong>{value}<span>{unit}</span></strong>
            <Sparkline values={points} id={tint}/>
          </div>
        </Card>
      </Tip>
    )}
  </section>
}
