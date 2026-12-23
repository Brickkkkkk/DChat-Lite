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
        width: size, height: size, viewBox: '98 129 1050 1050', fill: 'currentColor',
        'aria-hidden': true
      }, h('path', { fillRule: 'evenodd', d: 'M412 758C297 760 217 689 252 568C294 395 459 238 659 238C851 238 1001 395 1035 566Q1059 671 983 724C983 759 1025 806 991 821C964 834 906 795 865 771Q841 758 814 758H785C768 908 682 1042 561 1045Q505 1043 468 1067C418 1095 377 1030 444 996Q476 979 529 979C630 979 690 874 697 758H649C632 850 556 965 445 965C378 961 353 976 312 1007C265 1049 209 983 274 937Q323 893 424 894C493 895 543 821 560 758H502C483 823 438 878 351 873C309 869 290 874 259 896C215 927 172 873 224 833C259 802 301 799 342 803Q388 809 412 758ZM753 540C755 453 677 443 674 537C670 623 749 634 753 540ZM912 523C915 432 843 434 837 521C833 611 906 619 912 523Z' }))
    }
    function Panel() {
      const [status, setStatus] = React.useState('starting')
      const [attempt, setAttempt] = React.useState(0)
      React.useEffect(() => {
        const abort = new AbortController()
        setStatus('starting')
        const timeout = setTimeout(() => { abort.abort(); setStatus('failed') }, 24000)
        const headers = { 'X-DChat-Lite': 'open' }
        if (window.location.protocol === 'dsh-app:' && window.location.host === 'app') {
          headers['X-DChat-Desktop'] = 'dsh-app://app'
        }
        fetch('/api/dchat-lite/start', {
          method: 'POST', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store',
          headers, signal: abort.signal
        }).then(res => {
          if (!abort.signal.aborted) setStatus(res.status === 204 ? 'ready' : res.status === 403 ? 'local' : 'failed')
        }).catch(() => {
          if (!abort.signal.aborted) setStatus('failed')
        }).finally(() => clearTimeout(timeout))
        return () => { clearTimeout(timeout); abort.abort() }
      }, [attempt])
      const notice = status === 'local' ? '请在本机桌面版 DSH 中打开。'
        : status === 'failed' ? '本地服务启动失败。请检查插件版本和系统权限，再点重试。'
        : '正在打开 DeepChat…'
      return h('section', {
        'aria-label': 'DeepChat', style: {
          height: '100%', width: '100%', minHeight: 0, display: 'flex', flexDirection: 'column',
          background: 'var(--dsw-alias-bg-base, Canvas)', color: 'var(--dsw-alias-label-primary, CanvasText)'
        }
      }, h(status === 'ready' ? 'footer' : 'header', { style: {
        display: 'flex', padding: '6px 16px', gap: 16, alignItems: 'center', fontSize: 12,
        justifyContent: 'flex-end', order: status === 'ready' ? 1 : 0,
        color: 'var(--dsw-alias-label-secondary, inherit)'
      } }, status !== 'ready' && h('strong', { style: { marginRight: 'auto' } }, 'DeepChat'),
      status !== 'starting' && h('button', { type: 'button', style: button, onClick: () => setAttempt(n => n + 1) },
        status === 'ready' ? '重新连接' : '重试'),
      status !== 'local' && link()),
      status === 'ready'
        ? h('iframe', {
          title: 'DeepChat · 消息与好友', src: url, referrerPolicy: 'no-referrer',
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
            name: 'sidebar.panellist', id, order: 26, label: () => 'DeepChat'
          }, Icon))
        ]
        ctx.on('dispose', () => {
          for (const dispose of disposers) if (typeof dispose === 'function') dispose()
        })
      }
    }
  }
})
