// Loaded inside the DSH host. The host retains its grant and handles sign-out.
// Do not pass ctx, account state, profile details or the native response to a phone.
const source = 'DSH 登录账户'

// Keep the provider's decimal precision instead of turning fractions of a cent
// into a displayed zero. A credit wallet can also have a negative balance.
export function money(currency, amount) {
  const unit = currency === 'CNY' ? '¥' : currency === 'USD' ? '$' : null
  if (!unit || typeof amount !== 'string' || amount.length > 32 ||
      !/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d{1,2})?$/i.test(amount)) return null
  return unit + amount
}

export async function readDshWallet(ctx, { enabled = false, version = '0.0.0', signal } = {}) {
  const unavailable = note => ({ source, items: [], note })
  if (enabled !== true) return unavailable('未授权读取 DSH 登录账户余额')
  const failure = 'DSH 登录账户余额暂不可用'
  if (signal?.aborted) return unavailable(failure)
  try {
    const account = ctx?.deepseekAccount
    if (typeof account?.getBalance !== 'function') return unavailable('当前 DSH 未提供账户查询')
    const balance = await account.getBalance({
      version, locale: 'zh-CN', timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60
    })
    if (signal?.aborted) return unavailable(failure)
    if (balance === null) return unavailable('请在 DSH 桌面端确认登录状态')
    if (balance?.status !== 'ready') return unavailable(failure)
    const items = []
    for (const [label, rows] of [['充值余额', balance.value], ['赠金余额', balance.bonusWallets]]) {
      if (!Array.isArray(rows)) continue
      for (const row of rows.slice(0, 2)) {
        const value = money(row?.currency, row?.balance)
        if (value) items.push({ label, value })
      }
    }
    return items.length ? { source, items } : unavailable(failure)
  } catch {
    return unavailable(failure)
  }
}
