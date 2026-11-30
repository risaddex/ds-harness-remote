import type { Server } from 'node:http'
import { resolve } from 'node:path'
import {
  createRemoteServer,
  parseHelloTimeout,
  parseHeartbeatInterval,
  parseHeartbeatDisconnect,
  parseForceTerminateGrace,
  parseMaxFramesPerSec,
} from './server.js'
import { parseLogLevel } from './logger.js'
import { parseIceConfig } from './ice.js'
import { StateFileError } from './store.js'
import { createStateErrorServer, stateFileErrorMessage } from './state-error.js'

const port = Number(process.env.DSH_SERVER_PORT ?? '8080')
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid DSH_SERVER_PORT.')
const host = process.env.DSH_SERVER_HOST ?? '127.0.0.1'

const heartbeatIntervalMs = parseHeartbeatInterval(process.env.DSH_SERVER_HEARTBEAT_INTERVAL_MS)
const heartbeatDisconnectMs = parseHeartbeatDisconnect(process.env.DSH_SERVER_HEARTBEAT_DISCONNECT_MS, heartbeatIntervalMs)
const helloTimeoutMs = parseHelloTimeout(process.env.DSH_SERVER_HELLO_TIMEOUT_MS)
const forceTerminateGraceMs = parseForceTerminateGrace(process.env.DSH_SERVER_FORCE_TERMINATE_GRACE_MS)
const maxFramesPerSec = parseMaxFramesPerSec(process.env.DSH_SERVER_MAX_FRAMES_PER_SEC)
const logLevel = parseLogLevel(process.env.DSH_SERVER_LOG_LEVEL)

function start(): { server: Server; close: () => Promise<void>; onListenError: () => void; degraded: boolean } {
  try {
    const app = createRemoteServer({
      account: process.env.DSH_SERVER_ACCOUNT ?? '',
      password: process.env.DSH_SERVER_PASSWORD ?? '',
      publicUrl: process.env.DSH_SERVER_PUBLIC_URL ?? `http://localhost:${port}`,
      dataFile: resolve(process.env.DSH_SERVER_DATA_FILE ?? 'data/state.json'),
      trustedProxyIps: (process.env.DSH_SERVER_TRUSTED_PROXY_IPS ?? '').split(',').map(value => value.trim()).filter(Boolean),
      helloTimeoutMs,
      heartbeatIntervalMs,
      heartbeatDisconnectMs,
      forceTerminateGraceMs,
      maxFramesPerSec,
      logLevel,
      ice: parseIceConfig(process.env),
      attentionWebhookUrl: process.env.DSH_SERVER_ATTENTION_WEBHOOK_URL,
    })
    return { server: app.server, close: () => app.close(), onListenError: () => app.gateway.close(), degraded: false }
  } catch (error) {
    if (!(error instanceof StateFileError)) throw error
    console.error(stateFileErrorMessage(error.problem))
    const server = createStateErrorServer(error.problem)
    const close = () => new Promise<void>((done, fail) => {
      server.close(closeError => { if (closeError) fail(closeError); else done() })
      server.closeAllConnections()
    })
    return { server, close, onListenError: () => {}, degraded: true }
  }
}

const app = start()
app.server.listen(port, host, () => console.info(`Remote Server listening on port ${port}${app.degraded ? ' (state unreadable, answering 503)' : ''}`))
app.server.on('error', () => { console.error('Remote Server could not listen. Check address and port.'); process.exitCode = 1; app.onListenError() })
let stopping = false
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  if (stopping) return
  stopping = true
  void app.close().then(() => { process.exitCode = 0 }, () => { process.exitCode = 1 })
})
