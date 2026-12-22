window.__ModuleLoader__.load({
  id: 'dsh-plugin-dchat-lite',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const id = 'dchat-lite'
    const url = 'http://127.0.0.1:17643/'
    const link = () => h('a', {
      href: url, target: '_blank', rel: 'noopener noreferrer',
      style: { color: 'inherit', textDecoration: 'underline', textUnderlineOffset: 3 }
    }, '在浏览器打开')
    const button = { background: 'none', color: 'inherit', font: 'inherit', border: 0, padding: 0, cursor: 'pointer' }
    function Icon({ size = 18 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true
      }, h('path', { d: 'M8 3.5h8a5 5 0 0 1 5 5v6a5 5 0 0 1-5 5h-5.5L4 22l.7-3.8A5 5 0 0 1 3 14.5v-6a5 5 0 0 1 5-5Z' }),
      h('circle', { cx: 9.2, cy: 11.5, r: .7 }), h('circle', { cx: 14.8, cy: 11.5, r: .7 }))
    }
    function Panel() {
      const [status, setStatus] = React.useState('starting')
      const [attempt, setAttempt] = React.useState(0)
      React.useEffect(() => {
        const abort = new AbortController()
        setStatus('starting')
        const timeout = setTimeout(() => { abort.abort(); setStatus('failed') }, 24000)
        fetch('/api/dchat-lite/start', {
          method: 'POST', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store',
          headers: { 'X-DChat-Lite': 'open' }, signal: abort.signal
        }).then(res => {
          if (!abort.signal.aborted) setStatus(res.status === 204 ? 'ready' : res.status === 403 ? 'local' : 'failed')
        }).catch(() => {
          if (!abort.signal.aborted) setStatus('failed')
        }).finally(() => clearTimeout(timeout))
        return () => { clearTimeout(timeout); abort.abort() }
      }, [attempt])
      const notice = status === 'local' ? '请在本机桌面版 DSH 中打开。'
        : status === 'failed' ? '本地服务启动失败。请检查插件版本和系统权限，再点重试。'
        : '正在打开双人私聊…'
      return h('section', {
        'aria-label': 'DChat Lite', style: {
          height: '100%', width: '100%', minHeight: 0, display: 'flex', flexDirection: 'column',
          background: 'var(--dsw-alias-bg-base, Canvas)', color: 'var(--dsw-alias-label-primary, CanvasText)'
        }
      }, h('header', { style: {
        display: 'flex', padding: '10px 16px', gap: 16, alignItems: 'center', fontSize: 12,
        borderBottom: '1px solid var(--dsw-alias-border-l1, #8883)'
      } }, h('strong', { style: { marginRight: 'auto' } }, 'DChat Lite'),
      status !== 'starting' && h('button', { type: 'button', style: button, onClick: () => setAttempt(n => n + 1) },
        status === 'ready' ? '重新连接' : '重试'),
      status !== 'local' && link()),
      status === 'ready'
        ? h('iframe', {
          title: '双人私聊', src: url, referrerPolicy: 'no-referrer',
          allow: 'clipboard-write', sandbox: 'allow-scripts allow-same-origin allow-forms',
          style: { flex: '1 1 auto', width: '100%', border: 0, minHeight: 0 }
        })
        : h('p', { role: 'status', style: { margin: 'auto', padding: 20, fontSize: 14 } }, notice))
    }
    return {
      [Symbol.toStringTag]: 'Module',
      name: 'dsh-plugin-dchat-lite-client',
      inject: ['slots'],
      apply(ctx) {
        const disposers = [
          ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: id }, Panel)),
          ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
            name: 'sidebar.panellist', id, order: 26, label: () => 'DChat Lite'
          }, Icon))
        ]
        ctx.on('dispose', () => {
          for (const dispose of disposers) if (typeof dispose === 'function') dispose()
        })
      }
    }
  }
})
