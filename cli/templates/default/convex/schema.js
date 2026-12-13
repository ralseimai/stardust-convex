// convex/schema.js
// The app names files by path. Convex names them by storage id.
// This table maps one to the other.

import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'

export default defineSchema({
  storageFiles: defineTable({
    path: v.string(),
    storageId: v.id('_storage')
  }).index('by_path', ['path'])
})
