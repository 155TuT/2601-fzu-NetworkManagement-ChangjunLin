import type { ReactElement, ReactNode } from 'react'
import { Globe, Network, Radio, Search, X } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { addressType } from '@/lib/traffic'

export function Tip({ label, children }: { label: ReactNode; children: ReactElement }) {
  return <Tooltip>
    <TooltipTrigger asChild>{children}</TooltipTrigger>
    <TooltipContent sideOffset={6}>{label}</TooltipContent>
  </Tooltip>
}

export function AddressIcon({ ip, size = 18 }: { ip: string; size?: number }) {
  const type = addressType(ip)
  const Icon = type === '外部' ? Globe : type === '本地' ? Network : Radio
  return <Icon size={size} strokeWidth={1.75} />
}

export function SearchBox({ value, onChange, hint = '搜索 IP、端口或域名' }: { value: string; onChange: (v: string) => void; hint?: string }) {
  return <div className="search-box">
    <Search size={15} />
    <Input placeholder={hint} aria-label={hint} value={value}
      onChange={event => onChange(event.target.value)} />
    {value && <button aria-label="清除搜索" onClick={() => onChange('')}><X size={14}/></button>}
  </div>
}

export function ProtocolSelect({ value, onChange, options }: {
  value: string; onChange: (v: string) => void; options: string[]
}) {
  return <Select value={value} onValueChange={onChange}>
    <SelectTrigger size="sm" aria-label="筛选协议"><SelectValue /></SelectTrigger>
    <SelectContent position="popper" align="end">
      <SelectItem value="all">全部协议</SelectItem>
      {options.map(p => <SelectItem key={p} value={p}>{p}</SelectItem>)}
    </SelectContent>
  </Select>
}
