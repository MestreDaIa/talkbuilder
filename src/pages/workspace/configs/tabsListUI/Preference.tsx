import { useEffect, useState } from 'react'
import { AlertCircle, Globe, LucideBell, Mail, MessageSquare } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../../../components/ui/card'
import { Label } from '../../../../components/ui/label'
import { Switch } from '../../../../components/ui/switch'
import { getSupabase } from '../../../../lib/supabaseClient'
import { useAuth } from '../../../../context/AuthContext'
import { useToast } from '../../../../hooks/use-toast'

type NotificationKey = 'email' | 'push' | 'system' | 'product' | 'marketing'
const items: { key: NotificationKey; icon: React.ElementType; title: string; description: string }[] = [
  { key: 'email', icon: Mail, title: 'Notificações por Email', description: 'Receba notificações no seu email' },
  { key: 'push', icon: LucideBell, title: 'Notificações Push', description: 'Receba notificações no seu navegador' },
  { key: 'system', icon: AlertCircle, title: 'Alerta de Sistema', description: 'Erros, limites de usos e alertas criticos' },
  { key: 'product', icon: MessageSquare, title: 'Atualizações de Produto', description: 'Novos recursos e melhorias' },
  { key: 'marketing', icon: Globe, title: 'Email Marketing', description: 'Promoções e ofertas especiais' },
]
const DEFAULTS: Record<NotificationKey, boolean> = { email: true, push: true, system: true, product: false, marketing: false }

export default function Preference() {
  const { currentWorkspace, user } = useAuth()
  const { toast } = useToast()
  const [prefs, setPrefs] = useState(DEFAULTS)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState<NotificationKey | null>(null)

  useEffect(() => {
    if (!user) { setLoading(false); return }
    let cancelled = false
    getSupabase().rpc('get_notification_preferences', { p_workspace_id: currentWorkspace?.id ?? null })
      .then(({ data, error }) => {
        if (cancelled) return
        if (!error && data) setPrefs({ ...DEFAULTS, ...data })
        setLoading(false)
      })
    return () => { cancelled = true }
  }, [user?.id, currentWorkspace?.id])

  async function toggle(key: NotificationKey) {
    const next = { ...prefs, [key]: !prefs[key] }
    setPrefs(next); setSaving(key)
    const { data, error } = await getSupabase().rpc('save_notification_preferences',
      { p_workspace_id: currentWorkspace?.id ?? null, p_notifications: next })
    setSaving(null)
    if (error) {
      setPrefs(prefs)
      toast({ title: 'Não foi possível salvar a preferência', description: error.message, variant: 'destructive' })
      return
    }
    if (data) setPrefs({ ...DEFAULTS, ...data })
  }

  return (
    <Card className="p-4 flex flex-col">
      <CardHeader>
        <CardTitle className="text-2xl">Preferências de Notificações</CardTitle>
        <CardDescription>Escolha como você quer ser notificado{currentWorkspace?.name ? ` em ${currentWorkspace.name}` : ''}. Salva automaticamente.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {items.map(({ key, icon: Icon, title, description }) => (
          <div key={key} className="bg-gray-600/20 flex justify-between items-center gap-4 p-4 rounded-lg">
            <div className="flex gap-3 items-center min-w-0 flex-1">
              <div className="flex-shrink-0 w-10 h-10 rounded-lg bg-gray-600/60 text-white flex items-center justify-center"><Icon className="w-5 h-5" /></div>
              <div className="flex flex-col min-w-0 text-left">
                <Label htmlFor={`notif-${key}`} className="cursor-pointer truncate">{title}</Label>
                <CardDescription className="truncate">{description}</CardDescription>
              </div>
            </div>
            <Switch id={`notif-${key}`} checked={prefs[key]} disabled={loading || saving === key}
              onCheckedChange={() => toggle(key)} className="flex-shrink-0" />
          </div>
        ))}
      </CardContent>
    </Card>
  )
}
