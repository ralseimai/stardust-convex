// convex/users.js
// Profile rows for Convex Auth accounts. The auth components keep the
// credentials and the username (the email address). This file keeps the app
// profile: name, organization, role, plan.
//
// The client calls completeProfile() right after a successful sign-up. It
// fills the email from the username component and gives the first account the
// admin role.

import { internalMutation, mutation, query } from './_generated/server'
import { v } from 'convex/values'
import { components } from './_generated/api'
import { getAuthUserId } from '@convex-dev/auth/server'

async function requireUserId(ctx) {
  const userId = await getAuthUserId(ctx)
  if (!userId) throw new Error('Not signed in')
  return userId
}

async function usernameOf(ctx, userId) {
  try {
    return await ctx.runQuery(components.authUsername.public.getUsername, { userId })
  } catch {
    return null
  }
}

// Called by Convex Auth when a new account is created. The username is stored
// by the method in the same mutation, so it is not visible here yet.
export const createUser = internalMutation({
  args: {
    method: v.object({
      name: v.literal('usernamePassword'),
      profile: v.object({})
    })
  },
  returns: v.id('users'),
  handler: async (ctx) => {
    const now = Date.now()
    return await ctx.db.insert('users', {
      plan: 'free',
      createdAt: now,
      updatedAt: now
    })
  }
})

export const completeProfile = mutation({
  args: {
    displayName: v.optional(v.string()),
    organizationName: v.optional(v.string())
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx)
    const user = await ctx.db.get(userId)
    if (!user) throw new Error('Profile not found')

    const username = user.email ? null : await usernameOf(ctx, userId)
    const allUsers = await ctx.db.query('users').collect()
    const patch = {
      email: user.email || username || undefined,
      displayName: args.displayName || user.displayName || username || undefined,
      organizationName: args.organizationName || user.organizationName || username || undefined,
      role: user.role || (allUsers.length <= 1 ? 'admin' : 'member'),
      updatedAt: Date.now()
    }

    for (const key of Object.keys(patch)) {
      if (patch[key] === undefined) delete patch[key]
    }

    await ctx.db.patch(userId, patch)
    return await ctx.db.get(userId)
  }
})

export const currentUser = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx)
    if (!userId) return null

    const user = await ctx.db.get(userId)
    if (!user) return null

    const email = user.email || (await usernameOf(ctx, userId)) || null
    return { ...user, id: user._id, email }
  }
})

export const updateProfile = mutation({
  args: {
    displayName: v.optional(v.string()),
    organizationName: v.optional(v.string())
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx)
    const patch = { updatedAt: Date.now() }
    if (args.displayName !== undefined) patch.displayName = args.displayName
    if (args.organizationName !== undefined) patch.organizationName = args.organizationName

    await ctx.db.patch(userId, patch)
    return await ctx.db.get(userId)
  }
})
