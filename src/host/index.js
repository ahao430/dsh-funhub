/**
 * FunHub Host 半片：/funhub/* 接口、本地数据存储、外部内容源代理与隔离脚本运行时。
 * Host / Client 通过 DSH webServer 同源 HTTP 通信；所有出站请求都经过
 * fetcher.js 的统一安全通道（URL 校验、SSRF 防护、超时与大小上限）。
 */
import { Store } from './store.js'
import { route } from './api.js'

export const name = 'funhub'

function json(res, status, body) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

/**
 * 鉴权分两种形态，取决于运行中的 DSH：
 *
 * - 0.2：webServer 不替插件路由鉴权，插件自己调 `connection.requestRejection`
 *   过一遍 Host/Origin 与登录凭证检查；拿不到鉴权服务时一律拒绝。
 * - 0.3：这份责任收回到 webServer —— 路由声明 `auth`，webServer 完成准入后把已准入的
 *   Peer 作为第三个参数交给 handler，`connection.requestRejection` 随之移除。
 *   此时拿到 Peer 即视为已准入，拿不到 Peer 仍然拒绝。
 */
function requestRejection(ctx, req, peer) {
  const connection = ctx.get('connection')
  if (typeof connection?.requestRejection === 'function') return connection.requestRejection({ headers: req.headers })
  return peer ? 0 : 403
}

export const inject = ['webServer', 'connection']

export function apply(ctx) {
  const store = new Store()
  const logger = ctx.logger

  // 第三方脚本（洛雪音源 / venera 漫画源）的异步回调可能产生 unhandled rejection，
  // Node 默认行为是崩掉整个宿主进程——这里兜底为记录日志，保护 DSH 宿主与其余插件。
  const onUnhandledRejection = (reason) => {
    logger.warn(`[funhub] 未处理的 Promise rejection（已兜底）: ${reason?.message || reason}`)
  }
  const onUncaughtException = (err) => {
    logger.warn(`[funhub] 未捕获异常（已兜底）: ${err?.message || err}`)
  }
  process.on('unhandledRejection', onUnhandledRejection)
  process.on('uncaughtException', onUncaughtException)
  ctx.effect(() => () => {
    process.off('unhandledRejection', onUnhandledRejection)
    process.off('uncaughtException', onUncaughtException)
  }, 'funhub: process rejection guards')

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'prefix',
      path: '/funhub',
      auth: 'required', // DSH 0.3+ 由 webServer 统一准入；0.2 忽略该字段，走下面的兜底检查
      handler: async (req, res, peer) => {
        try {
          const rejection = requestRejection(ctx, req, peer)
          if (rejection) {
            json(res, rejection, { error: '未授权' })
            return
          }
          await route(ctx, store, req, res)
        } catch (err) {
          logger.warn(`[funhub] 请求处理失败 ${req.url}: ${err.message}`)
          if (!res.headersSent) json(res, err.status || 500, { error: err.message || '服务内部错误' })
          else res.end()
        }
      },
    }, 'funhub: /funhub routes'),
  )

  logger.info('[funhub] 娱乐工作台已启动：/funhub/* API 就绪')
}
