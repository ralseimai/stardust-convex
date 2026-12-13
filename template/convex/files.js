// convex/files.js
// Server side of the Convex storage provider.
// Every call needs a signed-in user. The path scopes copy template/storage.rules.
//
// Expected errors use ConvexError, because a production deployment hides the
// message of a plain Error from the client.

import { mutation, query } from './_generated/server'
import { ConvexError, v } from 'convex/values'
import { getAuthUserId } from '@convex-dev/auth/server'

const IMAGE_LIMIT = 10 * 1024 * 1024
const FILE_LIMIT = 500 * 1024 * 1024

// The owner id is the users table id, the same value the document store uses.
// It is not always equal to the identity subject, so ask Convex Auth.
async function requireUserId(ctx) {
  const userId = await getAuthUserId(ctx)
  if (!userId) throw new ConvexError('Not signed in')
  return String(userId)
}

// Paths are "{scope}/{owner}/...". Batches and temp are open to signed-in users.
function assertAllowed(path, userId) {
  if (!path || path.startsWith('/') || path.includes('..')) {
    throw new ConvexError('Invalid path')
  }

  const [scope, owner] = path.split('/')
  // batches, temp and test hold shared work: batch imports, pending uploads
  // and the diagnostics page. They need a session only.
  if (scope === 'batches' || scope === 'temp' || scope === 'test') return

  if (!['releases', 'users', 'imports'].includes(scope) || owner !== userId) {
    throw new ConvexError('Not allowed to use this path')
  }
}

async function findByPath(ctx, path) {
  return await ctx.db
    .query('storageFiles')
    .withIndex('by_path', (q) => q.eq('path', path))
    .first()
}

export const generateUploadUrl = mutation({
  args: { path: v.string() },
  handler: async (ctx, args) => {
    assertAllowed(args.path, await requireUserId(ctx))
    return await ctx.storage.generateUploadUrl()
  }
})

export const recordFile = mutation({
  args: { path: v.string(), storageId: v.id('_storage') },
  handler: async (ctx, args) => {
    assertAllowed(args.path, await requireUserId(ctx))

    const file = await ctx.db.system.get(args.storageId)
    if (!file) throw new ConvexError('Uploaded file was not found')

    // Convex cannot stop an upload before it ends, so check the size after it.
    // A failed mutation rolls back a delete, so return null instead of throwing.
    const limit = String(file.contentType || '').startsWith('image/') ? IMAGE_LIMIT : FILE_LIMIT
    if (file.size > limit) {
      await ctx.storage.delete(args.storageId)
      return null
    }

    const previous = await findByPath(ctx, args.path)
    if (previous) {
      await ctx.db.patch(previous._id, { storageId: args.storageId })
      if (previous.storageId !== args.storageId) {
        await ctx.storage.delete(previous.storageId)
      }
    } else {
      await ctx.db.insert('storageFiles', { path: args.path, storageId: args.storageId })
    }

    return { url: await ctx.storage.getUrl(args.storageId) }
  }
})

export const getUrl = query({
  args: { path: v.string() },
  handler: async (ctx, args) => {
    assertAllowed(args.path, await requireUserId(ctx))

    const record = await findByPath(ctx, args.path)
    return record ? await ctx.storage.getUrl(record.storageId) : null
  }
})

export const deleteFile = mutation({
  args: { path: v.string() },
  handler: async (ctx, args) => {
    assertAllowed(args.path, await requireUserId(ctx))

    const record = await findByPath(ctx, args.path)
    if (!record) return false

    await ctx.storage.delete(record.storageId)
    await ctx.db.delete(record._id)
    return true
  }
})
