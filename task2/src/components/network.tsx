import { useState } from 'react'
import { Globe, LoaderCircle, RefreshCw, SearchX } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { SearchBox } from './shared'
import { shortIP, time, useRecords, type Adapter, type DnsRecord, type Snapshot } from '@/lib/traffic'

type Egress = { checkedAt: number; ipv4?: string; ipv6?: string; errors?: Record<string, string>; systemRoute?: string[] }

export function useEgress(iface?: Adapter) {
  const [value, setValue] = useState<Egress>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function lookup() {
    if (!iface || busy) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/egress', {
        method: 'POST', headers: { 'Content-Type':'application/json' },
        body: JSON.stringify({ id: iface.id, action: value ? 'refresh' : 'lookup' }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error)
      setValue(result)
    } catch (e) {
      setError(e instanceof Error && !(e instanceof SyntaxError) ? e.message : '查询失败，请检查本地服务。')
    } finally { setBusy(false) }
  }
  return { value, busy, error, lookup, iface }
}

export function EgressControl({ state }: { state: ReturnType<typeof useEgress> }) {
  const { value, busy, error, lookup, iface } = state
  const ip = value?.ipv4 || value?.ipv6
  const system = value?.systemRoute?.includes(value.ipv4 ? 'ipv4' : 'ipv6')
  const loopback = iface?.addresses.every(ip => ip.startsWith('127.') || ip === '::1')
  return <Dialog>
    <DialogTrigger asChild>
      <Button size="sm" className="egress" variant="ghost" aria-label="公网 IP 信息" disabled={!iface}>
        <Globe/>{ip ? (system ? '系统出口 ' : '公网 ') + shortIP(ip) : '公网 IP'}
      </Button>
    </DialogTrigger>
    <DialogContent className="sm:max-w-[440px]">
      <DialogHeader>
        <DialogTitle>公网出口 IP</DialogTitle>
        <DialogDescription>{loopback ? '回环网卡不连接公网。' :
          '先通过所选网卡查询，连接超时或不可达时改用系统默认路由。ipify 会看到请求的出口 IP，不会收到抓包记录。'}</DialogDescription>
      </DialogHeader>
      <dl className="ip-info">
        <div><dt>{iface?.name}</dt><dd>{iface?.addresses.map(a => <span key={a}>{a}</span>)}</dd></div>
        <div><dt>网卡 DNS</dt><dd>{iface?.dns?.length ? iface.dns.map(a => <span key={a}>{a}</span>) : '未获取'}</dd></div>
        {value && <>
          {(['ipv4','ipv6'] as const).map(key => <div key={key}>
            <dt>公网 IPv{key[3]}</dt>
            <dd><span>{value[key] ?? value.errors?.[key] ?? '无可用地址'}</span>
              {value[key] && <small>{value.systemRoute?.includes(key) ? '系统默认路由' : iface?.name}</small>}</dd>
          </div>)}
          <div><dt>查询时间</dt><dd>{time(value.checkedAt)}</dd></div>
        </>}
      </dl>
      {error && <div className="warning" role="alert">{error}</div>}
      {!loopback && <Button disabled={busy} onClick={lookup}>
        {busy ? <LoaderCircle className="animate-spin"/> : value ? <RefreshCw/> : <Globe/>}
        {busy ? '查询中' : value ? '刷新公网 IP' : '通过 ipify 查询'}
      </Button>}
    </DialogContent>
  </Dialog>
}

export function DnsRecords({ data }: { data: Snapshot }) {
  const { items, failed } = useRecords<DnsRecord>('/api/dns', data)
  const [query, search] = useState('')
  const term = query.trim().toLowerCase()
  const rows = items.filter(r => r.name.includes(term) || r.server.includes(term) ||
    r.answers.some(a => a.ip.includes(term)))
  return <Card className="panel packet-view dns-view">
    <div className="panel-title">
      <h2>DNS 解析<Badge variant="secondary">{rows.length}</Badge></h2>
      <div className="configured">网卡 DNS <strong>{data.iface?.dns?.join(' · ') || '未获取'}</strong></div>
      <SearchBox value={query} onChange={search} hint="搜索域名、IP 或解析器"/>
    </div>
    <div className="table-scroll">
      <table>
        <thead><tr>{['时间','查询域名','类型','DNS 服务器','协议','应答地址 / TTL','状态'].map(c => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>
          {rows.map(r => <tr key={r.seq}>
            <td>{time(r.time)}</td>
            <td className="domain">{r.name}</td><td>{r.type}</td>
            <td>{r.server}</td><td>{r.protocol}</td>
            <td>{r.answers.length ? r.answers.map(a => <div key={a.ip}>{a.ip} <small>{a.ttl} s</small></div>) : '—'}</td>
            <td><span className={'dns-state ' + r.state}>{{matched:'已配对',query:'仅查询',response:'仅应答'}[r.state]}</span></td>
          </tr>)}
        </tbody>
      </table>
      {failed ? <div role="alert" className="warning">无法获取 DNS 记录，请检查本地服务。</div> :
        !rows.length && <div className="no-rows"><SearchX size={24}/>
          {term ? '未找到匹配记录' : '尚未观察到明文 DNS。缓存命中或加密解析可能不会产生可见记录。'}
        </div>}
    </div>
  </Card>
}
