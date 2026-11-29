#!/usr/bin/env node
/**
 * Bikefix Public Storefront MCP Server (stdio bridge)
 * ---------------------------------------------------
 * Exposes Bikefix's read-only, ECDSA-verified Public Storefront MCP server
 * over standard MCP stdio (newline-delimited JSON-RPC 2.0) for local AI hosts
 * such as Antigravity, Claude Desktop, Cursor, or Gemini CLI.
 *
 * Environment variables:
 *   BIKEFIX_MCP_URL  Target Streamable HTTP MCP endpoint
 *                    (default: https://bikefix.co.uk/mcp)
 *                    For local emulator testing:
 *                    http://127.0.0.1:5001/bikefix-248611/europe-west2/mcpPublic
 */
import readline from 'node:readline'

const TARGET_URL = (process.env.BIKEFIX_MCP_URL || 'https://bikefix.co.uk/mcp').trim()

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity
})

let chain = Promise.resolve()

async function forwardLine(line) {
  const trimmed = String(line || '').trim()
  if (!trimmed) return

  let parsed
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error: invalid JSON' }
      }) + '\n'
    )
    return
  }

  const isNotification = !Array.isArray(parsed) && parsed && parsed.id === undefined

  try {
    const res = await fetch(TARGET_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify(parsed)
    })

    if (res.status === 202 || isNotification) {
      return
    }

    const text = await res.text()
    if (!res.ok) {
      process.stdout.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: parsed?.id ?? null,
          error: {
            code: -32000,
            message: `Upstream MCP HTTP error ${res.status}: ${text.slice(0, 200)}`
          }
        }) + '\n'
      )
      return
    }

    if (text.trim()) {
      process.stdout.write(text.trim() + '\n')
    }
  } catch (err) {
    if (isNotification) return
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: parsed?.id ?? null,
        error: {
          code: -32001,
          message: `Failed to reach Bikefix MCP server at ${TARGET_URL}: ${err.message}`
        }
      }) + '\n'
    )
  }
}

rl.on('line', (line) => {
  chain = chain.then(() => forwardLine(line))
})
