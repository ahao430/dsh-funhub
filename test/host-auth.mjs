// 宿主鉴权双形态：0.2（connection.requestRejection）与 0.3（webServer 准入 + Peer）。
// 0.3 上 connection.requestRejection 已被移除，旧代码会让每个 /funhub 请求都吃 403「未授权」。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../src/host/index.js'

const home = mkdtempSync(join(tmpdir(), 'funhub-auth-'))
process.env.DSH_HOME = home

function mount(connection) {
  const registered = []
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
    webServer: { register: (route) => { registered.push(route) } },
    get: (name) => (name === 'connection' ? connection : undefined),
  }
  apply(ctx)
  const route = registered.find((r) => r.kind === 'prefix' && r.path === '/funhub')
  assert.ok(route, 'webServer 未注册 /funhub 路由')
  return route
}

function makeRes() {
  const res = {
    statusCode: 0, headers: {}, chunks: [], headersSent: false,
    setHeader(k, v) { this.headers[k] = v },
    end(body) { this.done = true; if (body != null) this.chunks.push(body) },
    write(chunk) { this.chunks.push(chunk) },
  }
  res.json = () => JSON.parse(Buffer.concat(res.chunks.map((c) => (Buffer.isBuffer(c) ? c : Buffer.from(c)))).toString() || '{}')
  return res
}

const req = () => ({ url: '/funhub/api/state', method: 'GET', headers: {} })

/* DSH 0.3：connection 还在，但只有 admit()/authentication，没有 requestRejection */
{
  const route = mount({ admit: () => ({ rejection: 401 }) })
  assert.equal(route.auth, 'required', '0.3 上应把准入交给 webServer')

  const ok = makeRes()
  await route.handler(req(), ok, { id: 'peer-test', signal: new AbortController().signal })
  assert.equal(ok.statusCode, 200, '带 Peer 的请求应放行')
  assert.ok(ok.json().ok)

  const denied = makeRes()
  await route.handler(req(), denied, undefined)
  assert.equal(denied.statusCode, 403, '没有 Peer 的请求应拒绝')
  assert.equal(denied.json().error, '未授权')
  console.log('✓ DSH 0.3：带 Peer 放行 200，无 Peer 403')
}

/* DSH 0.2：仍按 requestRejection 的返回值决定 */
{
  const route = mount({ requestRejection: () => 403 })
  const denied = makeRes()
  await route.handler(req(), denied)
  assert.equal(denied.statusCode, 403)
  assert.equal(denied.json().error, '未授权')
  console.log('✓ DSH 0.2：requestRejection 拒绝时 403')
}

rmSync(home, { recursive: true, force: true })
console.log('\n全部通过')
