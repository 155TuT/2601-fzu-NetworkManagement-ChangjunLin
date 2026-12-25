import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Activity, AlertCircle, Cable, Layers, LoaderCircle, Moon, Pause, Play, RotateCcw, Server, Sun, Wifi } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Tip } from '@/components/shared'
import { Metrics } from '@/components/metrics'
import { Packets } from '@/components/packets'
import { DnsRecords, EgressControl, useEgress } from '@/components/network'
import { Topology } from '@/components/topology'
import { Peers } from '@/components/peers'
import { duration, protocolNames, useTraffic, volume, type Capture, type Connection } from '@/lib/traffic'
import '@fontsource-variable/inter'
import './index.css'
import './responsive.css'
import './network.css'

function Controls({ capture }: { capture: Capture }) {
  const { data, offline, busy, command } = capture
  const [dark, toggle] = useState(document.documentElement.classList.contains('dark'))
  const [confirm, show] = useState('')
  const state = offline ? 'offline' : data.status
  const active = state === 'running' || state === 'starting'
  const label = { running: '采集中', paused: '已暂停', starting: '启动中', idle: '连接中', offline: '已断开', error: '启动失败' }[state]
  const Icon = /Wi-Fi|WLAN|无线/i.test(data.iface?.name ?? '') ? Wifi : Cable
  const themeName = dark ? '浅色模式' : '深色模式'
  function change(id: string) {
    if (data.packets) show(id)
    else void command('switch', id)
  }
  return <div className="controls">
    <div className={'status ' + state} role="status"><i/>{label}<span>{duration(data.elapsed)}</span></div>
    <Select value={data.iface?.id ?? ''} onValueChange={change} disabled={busy || !data.iface}>
      <SelectTrigger className="device" aria-label="选择网卡"><Icon/><SelectValue placeholder="网卡"/></SelectTrigger>
      <SelectContent position="popper" align="end">
        {data.interfaces.map(a => <SelectItem key={a.id} value={a.id} textValue={a.name}>
          <span>{a.name}</span><span className="ip-option">{a.addresses[0]}</span>
        </SelectItem>)}
      </SelectContent>
    </Select>
    <Button className="primary" disabled={busy || !data.iface} onClick={() => command(active ? 'pause' : 'start')}>
      {state === 'starting' ? <LoaderCircle className="animate-spin"/> : active ? <Pause fill="currentColor"/> : <Play fill="currentColor"/>}
      {state === 'starting' ? '取消启动' : active ? '暂停采集' : state === 'paused' ? '继续采集' : '开始采集'}
    </Button>
    <Tip label="清空统计"><Button size="icon" variant="outline" aria-label="清空统计"
      disabled={busy || !data.packets} onClick={() => show('reset')}><RotateCcw/></Button></Tip>
    <Tip label={themeName}><Button size="icon" variant="ghost" aria-label={themeName} onClick={() => {
      document.documentElement.classList.toggle('dark', !dark)
      localStorage.setItem('theme', dark ? 'light' : 'dark')
      toggle(!dark)
    }}>{dark ? <Sun/> : <Moon/>}</Button></Tip>
    <Dialog open={!!confirm} onOpenChange={v => { if (!v) show('') }}>
      <DialogContent className="sm:max-w-[410px]">
        <DialogHeader>
          <DialogTitle>{confirm === 'reset' ? '清空统计？' : '切换采集网卡？'}</DialogTitle>
          <DialogDescription>{confirm === 'reset'
            ? '将清空本次流量统计、通信节点和数据包记录，采集状态不变。'
            : '切换到 ' + data.interfaces.find(i => i.id === confirm)?.name + ' 后，将清空当前网卡的统计和数据包记录。'}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => show('')}>取消</Button>
          <Button onClick={() => { void (confirm === 'reset' ? command('reset') : command('switch', confirm)); show('') }}>
            {confirm === 'reset' ? '确认清空' : '切换网卡'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
}

function App() {
  const capture = useTraffic()
  // A reset or adapter switch also expires any pinned IP and search filters.
  return <Dashboard key={capture.data.generation} capture={capture}/>
}

function Dashboard({ capture }: { capture: Capture }) {
  const { data, error, offline } = capture
  const [tab, setTab] = useState('live')
  const [ip, setIP] = useState('')
  const [search, setSearch] = useState('')
  const [pair, setPair] = useState<Connection>()
  const egress = useEgress(data.iface)
  const [filter, setFilter] = useState('all')
  const protocols = protocolNames(data.peers)
  const protocol = protocols.includes(filter) ? filter : 'all'
  const peers = data.peers.filter(p => protocol === 'all' || p.protocols[protocol])
    .map(p => protocol === 'all' ? p : {
      ip: p.ip, names: p.names, connections: p.connections?.filter(c => c.protocol === protocol),
      ...p.protocols[protocol], protocols: { [protocol]: p.protocols[protocol] },
    })
    .sort((a,b) => volume(b)-volume(a) || a.ip.localeCompare(b.ip))
  const current = peers.find(p => p.ip === ip)
  function select(address: string) {
    setIP(address)
    if (address && window.innerWidth <= 940) {
      requestAnimationFrame(() => document.getElementById('peers')?.scrollIntoView({behavior: 'smooth'}))
    }
  }

  return <TooltipProvider delayDuration={350}>
    <Tabs value={tab} onValueChange={v => { setTab(v); setSearch(''); setPair(undefined) }} className="app">
      <header className="masthead">
        <div className="wrap toolbar">
          <h1><img alt="" src="/netscope.svg"/>NetScope</h1>
          <TabsList variant="line" aria-label="页面">
            <TabsTrigger value="live"><Activity/>实时监控</TabsTrigger>
            <TabsTrigger value="packets"><Layers/>数据包</TabsTrigger>
            <TabsTrigger value="dns"><Server/>DNS</TabsTrigger>
          </TabsList>
          <Controls capture={capture}/>
        </div>
      </header>
      <main className="wrap">
        {error && <div className="warning" role="alert"><AlertCircle size={17}/>{error}</div>}
        {data.status === 'starting' && !error && <div className="warning"><LoaderCircle className="animate-spin" size={16}/>正在打开网卡，若系统请求抓包授权，请在本机确认。</div>}
        <Metrics data={data}/>
        <TabsContent value="live" className="monitor">
          <Topology peers={peers} address={data.iface?.addresses[0] ?? ''}
            egress={<EgressControl state={egress}/>}
            current={current?.ip ?? ''} select={select} now={data.now} running={!offline && data.status === 'running'}
            protocols={protocols} filter={protocol} change={v => { setFilter(v); setIP('') }}/>
          <Peers peers={peers} current={current} select={select}
            openPackets={(address, pair) => { setPair(pair); setSearch(address); setTab('packets'); window.scrollTo(0,0) }}/>
        </TabsContent>
        <TabsContent value="packets" className="packets-content">
          <Packets data={data} address={search} initialPair={pair} initialProtocol={pair?.protocol ?? (search ? protocol : 'all')}/>
        </TabsContent>
        <TabsContent value="dns" className="packets-content"><DnsRecords data={data}/></TabsContent>
      </main>
    </Tabs>
  </TooltipProvider>
}

createRoot(document.getElementById('root')!).render(<App/>)
