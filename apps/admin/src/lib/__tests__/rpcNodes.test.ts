import { describe, expect, it } from 'vitest'
import { isRpcNodeChainId, isRpcNodeUrl, parseRpcNodeRow, parseRpcNodes, rpcNodeUrlLooksKeyed, validateRpcNodeInput, validateRpcNodePatch } from '../rpcNodes'

describe('rpc node URL validation', () => {
  it('accepts https URLs', () => {
    expect(isRpcNodeUrl('https://bsc-dataseed.bnbchain.org')).toBe(true)
    expect(isRpcNodeUrl('https://example.com/rpc/v1?apiKey=abc')).toBe(true)
  })

  it('rejects non-URLs, non-https and overlong URLs', () => {
    expect(isRpcNodeUrl('not a url')).toBe(false)
    expect(isRpcNodeUrl('http://example.com/rpc')).toBe(false)
    expect(isRpcNodeUrl('ftp://example.com/rpc')).toBe(false)
    expect(isRpcNodeUrl(`https://example.com/${'x'.repeat(600)}`)).toBe(false)
    expect(isRpcNodeUrl('')).toBe(false)
    expect(isRpcNodeUrl(null)).toBe(false)
  })

  it('accepts http only for a local node', () => {
    expect(isRpcNodeUrl('http://localhost:8545')).toBe(true)
    expect(isRpcNodeUrl('http://127.0.0.1:8545')).toBe(true)
    expect(isRpcNodeUrl('http://192.168.1.10:8545')).toBe(true)
    expect(isRpcNodeUrl('http://10.0.0.5:8545')).toBe(true)
    expect(isRpcNodeUrl('http://8.8.8.8:8545')).toBe(false)
  })

  it('flags keyed URLs', () => {
    expect(rpcNodeUrlLooksKeyed('https://example.com/rpc?apiKey=abc')).toBe(true)
    expect(rpcNodeUrlLooksKeyed('https://example.com/rpc?api_key=abc')).toBe(true)
    expect(rpcNodeUrlLooksKeyed('https://bsc-dataseed.bnbchain.org')).toBe(false)
  })
})

describe('rpc node chain ids', () => {
  it('accepts registry slugs', () => {
    expect(isRpcNodeChainId('bnb')).toBe(true)
    expect(isRpcNodeChainId('arc-mainnet')).toBe(true)
  })

  it('rejects blanks, uppercase and spaces', () => {
    expect(isRpcNodeChainId('')).toBe(false)
    expect(isRpcNodeChainId('BNB')).toBe(false)
    expect(isRpcNodeChainId('bnb chain')).toBe(false)
    expect(isRpcNodeChainId(null)).toBe(false)
  })
})

describe('validateRpcNodeInput', () => {
  it('normalises a valid node', () => {
    const { node, errors } = validateRpcNodeInput({ chainId: 'bnb', url: '  https://example.com/rpc  ', label: '  Ankr  ' })
    expect(errors).toEqual([])
    expect(node).toEqual({ chainId: 'bnb', url: 'https://example.com/rpc', label: 'Ankr' })
  })

  it('allows a missing label', () => {
    const { node, errors } = validateRpcNodeInput({ chainId: 'bnb', url: 'https://example.com/rpc' })
    expect(errors).toEqual([])
    expect(node?.label).toBeNull()
  })

  it('rejects a bad chain and a bad URL together', () => {
    const { node, errors } = validateRpcNodeInput({ chainId: 'BNB', url: 'http://example.com' })
    expect(node).toBeNull()
    expect(errors.length).toBe(2)
  })

  it('rejects an overlong label', () => {
    const { node } = validateRpcNodeInput({ chainId: 'bnb', url: 'https://example.com/rpc', label: 'x'.repeat(101) })
    expect(node).toBeNull()
  })
})

describe('validateRpcNodePatch', () => {
  it('accepts a partial update', () => {
    const { patch, errors } = validateRpcNodePatch({ enabled: false })
    expect(errors).toEqual([])
    expect(patch).toEqual({ enabled: false })
  })

  it('accepts a move', () => {
    const { patch, errors } = validateRpcNodePatch({ move: 'up' })
    expect(errors).toEqual([])
    expect(patch).toEqual({ move: 'up' })
  })

  it('rejects move combined with sortOrder and an empty update', () => {
    expect(validateRpcNodePatch({ move: 'up', sortOrder: 2 }).patch).toBeNull()
    expect(validateRpcNodePatch({}).patch).toBeNull()
    expect(validateRpcNodePatch({ move: 'sideways' }).patch).toBeNull()
  })
})

describe('parseRpcNodeRow / parseRpcNodes', () => {
  it('parses a D1 row (snake_case)', () => {
    const row = parseRpcNodeRow({ id: 1, chain_id: 'bnb', url: 'https://example.com/rpc', label: 'Ankr', enabled: 1, sort_order: 0, created_at: '2026-11-30' })
    expect(row).toEqual({ id: 1, chainId: 'bnb', url: 'https://example.com/rpc', label: 'Ankr', enabled: true, sortOrder: 0, createdAt: '2026-11-30' })
  })

  it('parses a sync entry (camelCase) and drops bad rows', () => {
    const rows = parseRpcNodes([
      { id: 1, chainId: 'bnb', url: 'https://example.com/rpc', label: null, enabled: true, sortOrder: 0, createdAt: null },
      { id: 2, chainId: 'bnb', url: 'https://example.com/rpc2', label: null, enabled: false, sortOrder: 1, createdAt: null },
      { id: 3, chainId: 'BNB', url: 'https://example.com/rpc3', enabled: true },
      { id: 4, chainId: 'bnb', url: 'not a url', enabled: true },
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0].id).toBe(1)
  })

  it('returns [] for a non-array', () => {
    expect(parseRpcNodes(null)).toEqual([])
    expect(parseRpcNodes({})).toEqual([])
  })
})
