// src/services/convex-db.js
// A small replacement for the Firestore calls the app already makes.
//
// The app was written against the Firestore client API. This module keeps the
// same names and the same shapes (collection, doc, addDoc, getDocs, where and
// so on) but stores the data in Convex through api.documents.*.
//
// Notes:
// - Keys are uuid strings, so old routes like /release/<id> keep working.
// - Firestore timestamps become plain numbers in Convex. On read, a number in
//   the range 2001..2096 goes back to a Timestamp object, so .toDate() works.
// - A query runs on the server. Results are sorted and limited there.

import { convex, getAuthState, initAuth, requireConvex } from './convex-client'
import { api } from '../../convex/_generated/api'

// A saved session must be loaded before the first query, or the call runs
// without a token and a document looks missing. Await this once.
let authReady = null
function waitForAuth() {
  if (!authReady) {
    authReady = (async () => {
      try {
        await initAuth()
      } catch {
        // Not fatal: public reads (invite codes) still work.
        return
      }

      // A fresh page load can send its first query before the saved token
      // reaches the backend. Ask a cheap signed-in query until it answers, so
      // a document is never reported missing because the call was anonymous.
      for (let attempt = 0; attempt < 20; attempt++) {
        if (!getAuthState().isAuthenticated) return
        try {
          const me = await convex.query(api.users.currentUser)
          if (me) return
        } catch {
          // Try again below.
        }
        await new Promise((resolve) => setTimeout(resolve, 150))
      }
    })()
  }
  return authReady
}

// ---- Timestamp -----------------------------------------------------------

export class Timestamp {
  constructor(seconds, nanoseconds) {
    this.seconds = seconds
    this.nanoseconds = nanoseconds
  }

  static now() {
    return Timestamp.fromMillis(Date.now())
  }

  static fromMillis(ms) {
    const seconds = Math.floor(ms / 1000)
    return new Timestamp(seconds, Math.round((ms - seconds * 1000) * 1e6))
  }

  static fromDate(date) {
    return Timestamp.fromMillis(date.getTime())
  }

  toMillis() {
    return this.seconds * 1000 + Math.round(this.nanoseconds / 1e6)
  }

  toDate() {
    return new Date(this.toMillis())
  }

  isEqual(other) {
    return (
      other instanceof Timestamp &&
      other.seconds === this.seconds &&
      other.nanoseconds === this.nanoseconds
    )
  }

  valueOf() {
    return this.toMillis()
  }

  toString() {
    return `Timestamp(seconds=${this.seconds}, nanoseconds=${this.nanoseconds})`
  }
}

// ---- Field markers -------------------------------------------------------

export function serverTimestamp() {
  return { __type: 'serverTimestamp' }
}

export function arrayUnion(...values) {
  return { __type: 'arrayUnion', values }
}

export function arrayRemove(...values) {
  return { __type: 'arrayRemove', values }
}

export function deleteField() {
  return { __type: 'deleteField' }
}

// ---- Value conversion ----------------------------------------------------

const TIMESTAMP_MIN = 1e12 // 2001-09-09
const TIMESTAMP_MAX = 4e12 // 2096-10-02

function toWire(value) {
  if (value === undefined) return undefined
  if (value === null) return null
  if (value instanceof Timestamp) return value.toMillis()
  if (value instanceof Date) return value.getTime()
  if (Array.isArray(value)) {
    return value.map((item) => toWire(item)).filter((item) => item !== undefined)
  }
  if (typeof value === 'object') {
    if (value.__type === 'serverTimestamp') return Date.now()
    if (value.__type === 'deleteField') return undefined
    const out = {}
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue
      const converted = toWire(item)
      if (converted !== undefined) out[key] = converted
    }
    return out
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return null
  return value
}

function fromWire(value) {
  if (typeof value === 'number') {
    if (value >= TIMESTAMP_MIN && value <= TIMESTAMP_MAX) {
      return Timestamp.fromMillis(value)
    }
    return value
  }
  if (Array.isArray(value)) return value.map((item) => fromWire(item))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [key, item] of Object.entries(value)) out[key] = fromWire(item)
    return out
  }
  return value
}

// Apply arrayUnion and deleteField markers on an update, using the current doc.
function resolveFieldMarkers(current, patch) {
  const out = {}
  for (const [key, value] of Object.entries(patch)) {
    if (value && value.__type === 'arrayUnion') {
      const existing = Array.isArray(current?.[key]) ? current[key] : []
      const additions = value.values.map((item) => toWire(item))
      const merged = [...existing]
      for (const item of additions) {
        if (!merged.some((entry) => JSON.stringify(entry) === JSON.stringify(item))) {
          merged.push(item)
        }
      }
      out[key] = merged
    } else if (value && value.__type === 'arrayRemove') {
      const existing = Array.isArray(current?.[key]) ? current[key] : []
      const removals = value.values.map((item) => JSON.stringify(toWire(item)))
      out[key] = existing.filter((entry) => !removals.includes(JSON.stringify(entry)))
    } else if (value && value.__type === 'deleteField') {
      // Nothing to send: the field is left out of the next full write. For a
      // merge we must remove it explicitly, so send null.
      out[key] = null
    } else {
      out[key] = value
    }
  }
  return out
}

// ---- References ----------------------------------------------------------

function makeKey() {
  const cryptoApi = globalThis.crypto
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID().replace(/-/g, '')
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`
}

export const db = { __kind: 'convex-db' }

export function collection(nameOrDb, maybeName) {
  const name = typeof nameOrDb === 'string' ? nameOrDb : maybeName
  if (!name) throw new Error('collection() needs a collection name')
  return { __kind: 'collection', name }
}

function isCollection(value) {
  return Boolean(value && value.__kind === 'collection')
}

export function doc(nameOrDb, ...rest) {
  // doc(collectionRef), doc(collectionRef, key), doc(db, name), doc(db, name, key)
  if (isCollection(nameOrDb)) {
    return {
      __kind: 'doc',
      name: nameOrDb.name,
      key: rest[0] || makeKey()
    }
  }

  const name = typeof nameOrDb === 'string' ? nameOrDb : rest[0]
  const key = typeof nameOrDb === 'string' ? rest[0] : rest[1]
  if (!name) throw new Error('doc() needs a collection name')
  return { __kind: 'doc', name, key: key || makeKey() }
}

export function where(field, op, value) {
  return { __kind: 'where', field, op, value: toWire(value) }
}

export function orderBy(field, direction = 'asc') {
  return { __kind: 'orderBy', field, direction }
}

export function limit(count) {
  return { __kind: 'limit', count }
}

export function query(ref, ...constraints) {
  const target = ref?.__kind === 'query' ? ref.ref : ref
  const filters = []
  let orderField = null
  let direction = 'asc'
  let max = null

  for (const item of constraints) {
    if (!item) continue
    if (item.__kind === 'where') filters.push({ field: item.field, op: item.op, value: item.value })
    if (item.__kind === 'orderBy') {
      orderField = item.field
      direction = item.direction
    }
    if (item.__kind === 'limit') max = item.count
  }

  return { __kind: 'query', ref: target, filters, orderBy: orderField, direction, limit: max }
}

// ---- Snapshots -----------------------------------------------------------

function documentSnapshot(id, data) {
  const exists = data !== undefined && data !== null
  return {
    id,
    ref: null,
    exists: () => exists,
    data: () => (exists ? fromWire(data) : undefined),
    get: (field) => (exists && data ? fromWire(data)[field] : undefined)
  }
}

function querySnapshot(rows) {
  const docs = (rows || []).map((row) => documentSnapshot(row.key, row.data))
  return {
    docs,
    size: docs.length,
    empty: docs.length === 0,
    forEach: (cb) => docs.forEach(cb)
  }
}

// Convex rejects undefined values in arguments, so only send what is set.
function queryArgs(target) {
  const args = {}

  if (target?.__kind === 'query') {
    args.collection = target.ref?.name || target.ref
    if (target.filters?.length) args.filters = target.filters
    if (target.orderBy) args.orderBy = target.orderBy
    if (target.direction) args.direction = target.direction
    if (target.limit) args.limit = target.limit
    return args
  }

  args.collection = target?.name || target
  return args
}

function errorMessage(error) {
  return error?.data || error?.message || 'The Convex call failed.'
}

// ---- Reads ---------------------------------------------------------------

export async function getDoc(ref) {
  requireConvex()
  await waitForAuth()
  if (ref?.__kind !== 'doc') throw new Error('getDoc() needs a document reference')
  try {
    const row = await convex.query(api.documents.get, { key: ref.key })
    return documentSnapshot(ref.key, row?.data)
  } catch (error) {
    throw new Error(errorMessage(error))
  }
}

export async function getDocs(target) {
  requireConvex()
  await waitForAuth()
  try {
    const rows = await convex.query(api.documents.list, queryArgs(target))
    return querySnapshot(rows)
  } catch (error) {
    throw new Error(errorMessage(error))
  }
}

// ---- Writes --------------------------------------------------------------

async function readRaw(ref) {
  const row = await convex.query(api.documents.get, { key: ref.key })
  return row ? row.data : null
}

export async function addDoc(ref, data) {
  requireConvex()
  await waitForAuth()
  // Firestore accepts a collection here and makes the id itself.
  const target = isCollection(ref) ? { __kind: 'doc', name: ref.name, key: makeKey() } : ref
  if (target?.__kind !== 'doc') throw new Error('addDoc() needs a collection or a document reference')
  try {
    await convex.mutation(api.documents.create, {
      collection: target.name,
      key: target.key,
      data: toWire(data) || {}
    })
    return { id: target.key, path: `${target.name}/${target.key}` }
  } catch (error) {
    throw new Error(errorMessage(error))
  }
}

export async function setDoc(ref, data, options = {}) {
  requireConvex()
  await waitForAuth()
  if (ref?.__kind !== 'doc') throw new Error('setDoc() needs a document reference')

  try {
    const current = await readRaw(ref)
    const wire = toWire(data) || {}

    if (options.merge) {
      const patch = toWire(resolveFieldMarkers(current, data))
      if (current) {
        await convex.mutation(api.documents.update, { key: ref.key, patch })
      } else {
        await convex.mutation(api.documents.create, {
          collection: ref.name,
          key: ref.key,
          data: patch
        })
      }
    } else if (current) {
      await convex.mutation(api.documents.replace, { key: ref.key, data: wire })
    } else {
      await convex.mutation(api.documents.create, {
        collection: ref.name,
        key: ref.key,
        data: wire
      })
    }
    return { id: ref.key }
  } catch (error) {
    throw new Error(errorMessage(error))
  }
}

export async function updateDoc(ref, patch) {
  requireConvex()
  await waitForAuth()
  if (ref?.__kind !== 'doc') throw new Error('updateDoc() needs a document reference')
  try {
    const current = await readRaw(ref)
    const resolved = resolveFieldMarkers(current || {}, patch)
    await convex.mutation(api.documents.update, {
      key: ref.key,
      patch: toWire(resolved)
    })
    return { id: ref.key }
  } catch (error) {
    throw new Error(errorMessage(error))
  }
}

export async function deleteDoc(ref) {
  requireConvex()
  await waitForAuth()
  if (ref?.__kind !== 'doc') throw new Error('deleteDoc() needs a document reference')
  try {
    await convex.mutation(api.documents.remove, { key: ref.key })
    return true
  } catch (error) {
    throw new Error(errorMessage(error))
  }
}

// ---- Live updates --------------------------------------------------------

export function onSnapshot(target, onNext, onError) {
  try {
    requireConvex()
  } catch (error) {
    onError?.(error)
    return () => {}
  }

  if (target?.__kind === 'doc') {
    return convex.onUpdate(
      api.documents.get,
      { key: target.key },
      (row) => onNext(documentSnapshot(target.key, row?.data)),
      (error) => onError?.(new Error(errorMessage(error)))
    )
  }

  return convex.onUpdate(
    api.documents.list,
    queryArgs(target),
    (rows) => onNext(querySnapshot(rows)),
    (error) => onError?.(new Error(errorMessage(error)))
  )
}

// ---- Batches -------------------------------------------------------------

export function writeBatch() {
  const ops = []

  return {
    set(ref, data, options = {}) {
      ops.push({
        type: 'set',
        collection: ref.name,
        key: ref.key,
        data: toWire(data) || {},
        merge: Boolean(options.merge)
      })
    },
    update(ref, patch) {
      ops.push({ type: 'update', collection: ref.name, key: ref.key, patch: toWire(patch) })
    },
    delete(ref) {
      ops.push({ type: 'delete', collection: ref.name, key: ref.key })
    },
    async commit() {
      requireConvex()
      await waitForAuth()
      try {
        await convex.mutation(api.documents.batch, { ops })
      } catch (error) {
        throw new Error(errorMessage(error))
      }
    }
  }
}
