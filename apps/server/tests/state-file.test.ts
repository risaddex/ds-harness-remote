import { afterEach, beforeEach, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { WebSocket } from 'ws'
import { generateKeyPair } from '../../../packages/crypto/src/index.js'
import { Store, StateFileError } from '../src/store.js'
import { createStateErrorServer } from '../src/state-error.js'
import { runScenarios } from '../../../scripts/test-scenarios.mjs'

const account = 'owner@example.com', password = 'test-only-password'
let dir: string, file: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'state-file-')); file = join(dir, 'state.json') })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('refuses an unusable state file with a typed problem and never overwrites it', async () => {
  const valid = () => { const path = join(dir, 'valid.json'); new Store(path, account, password); return JSON.parse(readFileSync(path, 'utf8')) }
  await runScenarios([
    { name: 'empty', problem: 'empty', content: () => '' },
    { name: 'whitespace', problem: 'empty', content: () => ' \n' },
    { name: 'truncated-json', problem: 'invalid-json', content: () => JSON.stringify(valid()).slice(0, 20) },
    { name: 'wrong-version', problem: 'invalid-schema', content: () => JSON.stringify({ ...valid(), version: 2 }) },
    { name: 'not-an-object', problem: 'invalid-schema', content: () => '[]' },
  ].map(({ name, problem, content }) => ({
    name, run: () => {
      const path = join(dir, `${name}.json`), text = content()
      writeFileSync(path, text)
      try { new Store(path, account, password); expect.unreachable() }
      catch (error) { expect(error).toBeInstanceOf(StateFileError); expect(error).toMatchObject({ problem }) }
      expect(readFileSync(path, 'utf8')).toBe(text)
      expect(existsSync(path + '.tmp')).toBe(false)
    },
  })))
})

it('creates a missing state file and replaces it without leaving a temporary file', () => {
  const store = new Store(file, account, password)
  store.register({ deviceId: randomUUID(), name: 'test', identityKey: generateKeyPair().publicKey, role: 'client', platform: 'linux', clientVersion: '0.6.9' })
  expect(existsSync(file + '.tmp')).toBe(false)
  expect(new Store(file, account, password).list()).toHaveLength(1)
})

it('serves 503 STATE_UNREADABLE for health, API and WebSocket instead of exiting', async () => {
  const server = createStateErrorServer('empty')
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const base = `127.0.0.1:${(server.address() as { port: number }).port}`
  try {
    for (const path of ['/healthz', '/api/v1/auth/me']) {
      const response = await fetch(`http://${base}${path}`)
      expect(response.status).toBe(503)
      expect((await response.json()).error).toMatchObject({ code: 'STATE_UNREADABLE', message: 'empty', retryable: false })
    }
    const socket = new WebSocket(`ws://${base}/ws/v1/control`)
    const upgrade = await new Promise<number | 'open'>(done => {
      socket.on('open', () => done('open'))
      socket.on('unexpected-response', (_req, res) => done(res.statusCode ?? 0))
      socket.on('error', () => {})
    })
    expect(upgrade).toBe(503)
    socket.terminate()
  } finally {
    server.closeAllConnections()
    await new Promise(done => server.close(done))
  }
})
