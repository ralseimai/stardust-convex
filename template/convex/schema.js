// convex/schema.js

import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'

export default defineSchema({
  // Profile row for each account. Convex Auth creates the row and keeps the
  // username (the email address) in its own component.
  users: defineTable({
    email: v.optional(v.string()),
    displayName: v.optional(v.string()),
    organizationName: v.optional(v.string()),
    photoURL: v.optional(v.string()),
    role: v.optional(v.string()),
    plan: v.optional(v.string()),
    inviteCode: v.optional(v.string()),
    createdAt: v.optional(v.number()),
    updatedAt: v.optional(v.number())
  }).index('email', ['email']),

  // The app used Firestore documents. Each row here is one such document.
  // `key` is the id the app uses in URLs. `owner` is the signed-in user.
  documents: defineTable({
    collection: v.string(),
    key: v.string(),
    owner: v.string(),
    data: v.any(),
    createdAt: v.number(),
    updatedAt: v.number()
  })
    .index('by_collection_owner', ['collection', 'owner'])
    .index('by_collection', ['collection'])
    .index('by_key', ['key']),

  // The app names files by path. Convex names them by storage id.
  // This table maps one to the other.
  storageFiles: defineTable({
    path: v.string(),
    storageId: v.id('_storage')
  }).index('by_path', ['path'])
})
