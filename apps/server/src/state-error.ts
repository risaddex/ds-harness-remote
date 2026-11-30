import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { StateFileProblem } from './store.js'

const problemText: Record<StateFileProblem, string> = {
  'empty': 'is empty (likely truncated by a crash or VM stop during a write)',
  'invalid-json': 'is not valid JSON',
  'invalid-schema': 'is not a Remote Server state file (unexpected structure)',
}

/** One operator-facing line. Names the setting, never the path or file contents. */
export function stateFileErrorMessage(problem: StateFileProblem): string {
  return `Remote Server state file (DSH_SERVER_DATA_FILE) ${problemText[problem]}. `
    + 'The Server will not replace it. Restore it from a backup, or move it aside to start with an empty store '
    + '(every device must sign in again), then restart. Answering 503 STATE_UNREADABLE until then.'
}

/**
 * Stand-in listener for an unreadable state file. Staying up, instead of exiting,
 * keeps a restart policy from looping while every request, health check and
 * WebSocket upgrade fails closed with a stable code.
 */
export function createStateErrorServer(problem: StateFileProblem): Server {
  return createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (_req, res) => {
    res.writeHead(503, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Retry-After': '60',
    })
    res.end(JSON.stringify({
      status: 'error',
      error: { code: 'STATE_UNREADABLE', message: problem, requestId: randomUUID(), retryable: false },
    }))
  })
}
