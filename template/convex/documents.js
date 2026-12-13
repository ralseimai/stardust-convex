// convex/documents.js
// A small document store. The app used Firestore documents. Each row here is
// one document: `collection` is the Firestore collection name, `key` is the id
// the app uses in URLs, `owner` is the signed-in user, and `data` is the
// document body.
//
// Reads and writes need a session, except for `inviteCodes`. The sign-up page
// checks an invite code before it signs in, so that collection stays readable.

import { internalMutation, mutation, query } from './_generated/server'
import { ConvexError, v } from 'convex/values'
import { getAuthUserId } from '@convex-dev/auth/server'

const PUBLIC_READ = ['inviteCodes']

const filterValidator = v.object({
  field: v.string(),
  op: v.string(),
  value: v.any()
})

const opValidator = v.object({
  type: v.string(),
  collection: v.optional(v.string()),
  key: v.string(),
  data: v.optional(v.any()),
  patch: v.optional(v.any())
})

// One-time bootstrap: put the first invite code in place while none exists.
// Run it once from a terminal: npx convex run documents:seedInviteCode '{"code":"YOURCODE"}'
export const seedInviteCode = mutation({
  args: { code: v.string() },
  handler: async (ctx, args) => {
    const code = args.code.trim().toUpperCase()
    if (!code) throw new ConvexError('Code is empty')

    const existing = await ctx.db
      .query('documents')
      .withIndex('by_collection', (q) => q.eq('collection', 'inviteCodes'))
      .first()
    if (existing) throw new ConvexError('Invite codes already exist')

    const userId = await getAuthUserId(ctx)
    const now = Date.now()
    await ctx.db.insert('documents', {
      collection: 'inviteCodes',
      key: code,
      owner: userId ? String(userId) : 'system',
      data: { code, createdAt: now },
      createdAt: now,
      updatedAt: now
    })
    return { code }
  }
})

// Convex rejects undefined values. Drop them from every object and array.
function clean(value) {
  if (value === undefined) return undefined
  if (value === null) return null
  if (Array.isArray(value)) {
    return value.map(clean).filter((item) => item !== undefined)
  }
  if (typeof value === 'object' && !(value instanceof Date)) {
    const out = {}
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue
      const next = clean(item)
      if (next !== undefined) out[key] = next
    }
    return out
  }
  return value
}

function readPath(data, path) {
  return path
    .split('.')
    .reduce((acc, part) => (acc === null || acc === undefined ? undefined : acc[part]), data)
}

function sameValue(a, b) {
  if (a === b) return true
  if (a === null || a === undefined || b === null || b === undefined) return false
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => sameValue(item, b[index]))
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const aKeys = Object.keys(a)
    const bKeys = Object.keys(b)
    return aKeys.length === bKeys.length && aKeys.every((key) => sameValue(a[key], b[key]))
  }
  return false
}

function matches(data, f) {
  const value = readPath(data, f.field)

  switch (f.op) {
    case '==':
      return sameValue(value, f.value)
    case '!=':
      return !sameValue(value, f.value)
    case '<':
      return value !== undefined && value !== null && value < f.value
    case '<=':
      return value !== undefined && value !== null && value <= f.value
    case '>':
      return value !== undefined && value !== null && value > f.value
    case '>=':
      return value !== undefined && value !== null && value >= f.value
    case 'array-contains':
      return Array.isArray(value) && value.some((item) => sameValue(item, f.value))
    case 'in':
      return Array.isArray(f.value) && f.value.some((item) => sameValue(value, item))
    case 'not-in':
      return Array.isArray(f.value) && !f.value.some((item) => sameValue(value, item))
    default:
      throw new ConvexError(`Unsupported filter op: ${f.op}`)
  }
}

function compare(a, b) {
  if (sameValue(a, b)) return 0
  if (a === undefined || a === null) return 1
  if (b === undefined || b === null) return -1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  const left = String(a)
  const right = String(b)
  if (left === right) return 0
  return left < right ? -1 : 1
}

async function requireUserId(ctx) {
  const userId = await getAuthUserId(ctx)
  if (!userId) throw new ConvexError('Not signed in')
  return String(userId)
}

async function findOwnRow(ctx, key, owner) {
  const row = await ctx.db
    .query('documents')
    .withIndex('by_key', (q) => q.eq('key', key))
    .first()

  if (!row) return null
  if (String(row.owner) !== owner) return null
  return row
}

export const list = query({
  args: {
    collection: v.string(),
    filters: v.optional(v.array(filterValidator)),
    orderBy: v.optional(v.string()),
    direction: v.optional(v.string()),
    limit: v.optional(v.number())
  },
  handler: async (ctx, args) => {
    const isPublic = PUBLIC_READ.includes(args.collection)
    const userId = await getAuthUserId(ctx)

    if (!userId && !isPublic) throw new ConvexError('Not signed in')

    const rows = isPublic
      ? await ctx.db
          .query('documents')
          .withIndex('by_collection', (q) => q.eq('collection', args.collection))
          .collect()
      : await ctx.db
          .query('documents')
          .withIndex('by_collection_owner', (q) =>
            q.eq('collection', args.collection).eq('owner', String(userId))
          )
          .collect()

    let result = rows.filter((row) => (args.filters || []).every((f) => matches(row.data, f)))

    if (args.orderBy) {
      const direction = args.direction === 'desc' ? -1 : 1
      result = [...result].sort(
        (a, b) => compare(readPath(a.data, args.orderBy), readPath(b.data, args.orderBy)) * direction
      )
    }

    if (args.limit) result = result.slice(0, args.limit)

    return result.map((row) => ({ key: row.key, data: row.data }))
  }
})

export const get = query({
  args: { key: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query('documents')
      .withIndex('by_key', (q) => q.eq('key', args.key))
      .first()

    if (!row) return null

    if (!PUBLIC_READ.includes(row.collection)) {
      const userId = await getAuthUserId(ctx)
      if (!userId) throw new ConvexError('Not signed in')
      if (String(row.owner) !== String(userId)) return null
    }

    return { key: row.key, data: row.data }
  }
})

export const create = mutation({
  args: { collection: v.string(), key: v.string(), data: v.any() },
  handler: async (ctx, args) => {
    const owner = await requireUserId(ctx)
    const now = Date.now()

    await ctx.db.insert('documents', {
      collection: args.collection,
      key: args.key,
      owner,
      data: clean(args.data) || {},
      createdAt: now,
      updatedAt: now
    })

    return { key: args.key }
  }
})

export const replace = mutation({
  args: { key: v.string(), data: v.any() },
  handler: async (ctx, args) => {
    const owner = await requireUserId(ctx)
    const row = await findOwnRow(ctx, args.key, owner)
    if (!row) throw new ConvexError('Document not found')

    await ctx.db.patch(row._id, { data: clean(args.data) || {}, updatedAt: Date.now() })
    return { key: row.key }
  }
})

// Firestore lets a patch use a dotted field path, like 'assets.coverImage'.
// Apply those keys at their depth, and the rest at the top level.
function applyPatch(target, patch) {
  const out = { ...(target || {}) }
  for (const [key, value] of Object.entries(patch || {})) {
    if (!key.includes('.')) {
      out[key] = value
      continue
    }
    const parts = key.split('.')
    let node = out
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i]
      node[part] = node[part] && typeof node[part] === 'object' ? { ...node[part] } : {}
      node = node[part]
    }
    node[parts[parts.length - 1]] = value
  }
  return out
}

export const update = mutation({
  args: { key: v.string(), patch: v.any() },
  handler: async (ctx, args) => {
    const owner = await requireUserId(ctx)
    const row = await findOwnRow(ctx, args.key, owner)
    if (!row) throw new ConvexError('Document not found')

    const data = applyPatch(row.data, clean(args.patch) || {})
    await ctx.db.patch(row._id, { data, updatedAt: Date.now() })
    return { key: row.key }
  }
})

export const remove = mutation({
  args: { key: v.string() },
  handler: async (ctx, args) => {
    const owner = await requireUserId(ctx)
    const row = await findOwnRow(ctx, args.key, owner)
    if (!row) return false

    await ctx.db.delete(row._id)
    return true
  }
})

export const batch = mutation({
  args: { ops: v.array(opValidator) },
  handler: async (ctx, args) => {
    const owner = await requireUserId(ctx)
    const now = Date.now()

    for (const op of args.ops) {
      if (op.type === 'set') {
        if (!op.collection) throw new ConvexError('set needs a collection')
        await ctx.db.insert('documents', {
          collection: op.collection,
          key: op.key,
          owner,
          data: clean(op.data) || {},
          createdAt: now,
          updatedAt: now
        })
      } else if (op.type === 'update') {
        const row = await findOwnRow(ctx, op.key, owner)
        if (row) {
          const data = { ...(row.data || {}), ...(clean(op.patch) || {}) }
          await ctx.db.patch(row._id, { data, updatedAt: now })
        }
      } else if (op.type === 'delete') {
        const row = await findOwnRow(ctx, op.key, owner)
        if (row) await ctx.db.delete(row._id)
      } else {
        throw new ConvexError(`Unsupported batch op: ${op.type}`)
      }
    }

    return true
  }
})
