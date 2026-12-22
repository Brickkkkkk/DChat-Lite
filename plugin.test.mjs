import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { readFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { test } from 'node:test'
import vm from 'node:vm'

test('DeepChat uses the existing DChat Lite host identifiers for upgrades', () => {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
  const json = path => JSON.parse(read(path))
  const pkg = json('package.json')
  assert.equal(pkg.name, 'dsh-plugin-dchat-lite')
  assert.equal(pkg.homepage, 'https://github.com/Brickkkkkk/DeepChat#readme')
  for (const language of ['en', 'zh']) {
    assert.match(json(`locale/${language}.json`).meta.title, /^DeepChat\b/)
  }
  for (const [host, manifest] of [['codex', '.codex-plugin'], ['workbuddy', '.codebuddy-plugin']]) {
    const base = `plugins/${host}/plugins/dchat-lite`
    const plugin = json(`${base}/${manifest}/plugin.json`)
    assert.equal(plugin.version, pkg.version)
    assert.equal(plugin.name, 'dchat-lite')
    assert.match(plugin.description, /DeepChat/)
    const skill = read(`${base}/skills/dchat-lite/SKILL.md`)
    assert.match(skill, /^description: .*DeepChat.*DChat Lite/m)
    assert.match(skill, /\bdchat_open\b/)
  }
})

test('DSH sidebar and private panel are registered without loading a conversation', () => {
  const slots = new Map()
  let shutdown
  const loader = { load(spec) {
    assert.equal(spec.id, 'dsh-plugin-dchat-lite')
    const client = spec.factory(module => {
      assert.equal(module, 'react')
      return {}
    })
    client.apply({
      slots: {
        inject: (_, run) => run(),
        register(spec, view) {
          slots.set(spec.name, { spec, view })
          return () => slots.delete(spec.name)
        }
      },
      on(event, dispose) {
        assert.equal(event, 'dispose')
        shutdown = dispose
      }
    })
  } }
  vm.runInNewContext(readFileSync(new URL('client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: loader }
  })
  assert.equal(slots.get('sidebar.panellist').spec.id, slots.get('main').spec.key)
  assert.equal(slots.get('sidebar.panellist').spec.label(), 'DeepChat')
  shutdown()
  assert.equal(slots.size, 0)
})

test('only the authenticated loopback route can request a fixed binary start', async () => {
  let route
  const commands = []
  const original = childProcess.execFile
  childProcess.execFile = (file, args, options, done) => {
    commands.push({ file, args, options })
    queueMicrotask(() => done(null, ''))
  }
  syncBuiltinESMExports()
  try {
    const { apply } = await import('./index.js')
    apply({ webServer: { register: spec => { route = spec } } })
    assert.equal(route.auth, 'required')
    assert.equal(route.kind, 'exact')
    assert.equal(commands.length, 0)
    const host = '127.0.0.1:12345'
    const headers = { host, origin: 'http://' + host, 'x-dchat-lite': 'open' }
    async function request(overrides) {
      let code
      await route.handler({
        socket: { remoteAddress: '127.0.0.1' }, method: 'POST',
        headers, url: route.path, ...overrides
      }, { writeHead(status) { code = status }, end() {} })
      return code
    }
    assert.equal(await request({ method: 'GET' }), 405)
    assert.equal(await request({ socket: { remoteAddress: '192.0.2.7' } }), 403)
    assert.equal(await request({ headers: { ...headers, origin: 'https://example.org' } }), 403)
    assert.equal(await request({ url: route.path + '?ignored=1' }), 403)
    assert.equal(commands.length, 0)
    assert.deepEqual(await Promise.all([request(), request()]), [204, 204])
    assert.equal(commands.length, 1)
    assert.match(commands[0].file, /[/\\]bin[/\\]dchat-lite(?:\.exe)?$/)
    assert.deepEqual(commands[0].args, ['start'])
    assert.equal(commands[0].options.shell, false)
  } finally {
    childProcess.execFile = original
    syncBuiltinESMExports()
  }
})
