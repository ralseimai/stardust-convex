// convex/actions.js
// Ports of the Firebase Cloud Functions that the app calls by name.
//
// The client shim (src/services/convex-functions.js) maps
//   httpsCallable(functions, name) -> convex.action(api.actions[name], payload)
// and wraps the result as { data: result }. Each action below takes the same
// payload keys that the old callable took, and returns the same shape, so the
// app code does not change.
//
// This file uses the Convex V8 runtime (no "use node"): encryption, hashing and
// image parsing run on Web APIs (crypto.subtle, fetch). The file therefore also
// holds the small internal queries and mutations the actions use.
//
// Environment variables (Convex dashboard -> Settings -> Environment Variables):
//   ENCRYPTION_KEY  Secret used to derive the AES-256 key for delivery target
//                   credentials. Set the same value before and after a move, or
//                   stored credentials can no longer be decrypted.
//   (No Firebase project, service account or bucket is needed.)
//
// Known limits, compared with the Firebase versions:
//   * FTP, SFTP, S3, Azure connection tests and deliveries need raw sockets or
//     vendor SDKs. They return a clear "not available" error here. Use the API
//     and storage paths, or host those senders outside Convex.
//   * Fingerprint and analytics lookups are scoped to the signed-in user,
//     because the app stores each user's documents in the `documents` table.

import { action, internalMutation, internalQuery } from './_generated/server'
import { ConvexError, v } from 'convex/values'
import { getAuthUserId } from '@convex-dev/auth/server'
import { internal } from './_generated/api'

const MAX_FILE_BYTES = 500 * 1024 * 1024
const MAX_IMAGE_BYTES = 50 * 1024 * 1024

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

async function requireUserId(ctx) {
  const userId = await getAuthUserId(ctx)
  if (!userId) throw new ConvexError('Not signed in')
  return String(userId)
}

function hex(buffer) {
  const bytes = new Uint8Array(buffer)
  let out = ''
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0')
  return out
}

function bytesToBase64(bytes) {
  const view = new Uint8Array(bytes)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < view.length; i += chunk) {
    binary += String.fromCharCode.apply(null, view.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function base64ToBytes(text) {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function toMillis(value) {
  if (!value) return 0
  if (typeof value === 'number') return value
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  if (typeof value.toMillis === 'function') return value.toMillis()
  if (typeof value.toDate === 'function') return value.toDate().getTime()
  if (typeof value.seconds === 'number') return value.seconds * 1000
  return 0
}

function assertHttpUrl(url) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
    throw new ConvexError('A valid http(s) URL is required')
  }
}

// Convex V8 has a recent fetch. Race with a timer so a hung server cannot
// hold the action open.
async function fetchWithTimeout(url, options = {}, ms = 30000) {
  let timer
  try {
    return await Promise.race([
      fetch(url, options),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Request timed out')), ms)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function fetchBytes(url, limit) {
  assertHttpUrl(url)
  const response = await fetchWithTimeout(url, { redirect: 'follow' })
  if (!response.ok) throw new ConvexError(`Could not download the file (${response.status})`)

  const declared = Number(response.headers.get('content-length') || 0)
  if (declared && limit && declared > limit) throw new ConvexError('File is too large')

  const buffer = await response.arrayBuffer()
  if (limit && buffer.byteLength > limit) throw new ConvexError('File is too large')

  return { bytes: new Uint8Array(buffer), contentType: response.headers.get('content-type') || '' }
}

// MD5 is not in Web Crypto, so keep a small implementation for fingerprints.
function md5(bytes) {
  const K = new Int32Array([
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
    0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
    0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
    0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
    0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
    0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
    0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391
  ])
  const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21]

  const length = bytes.length
  const withPadding = ((length + 8) >> 6) + 1
  const words = new Int32Array(withPadding * 16)
  for (let i = 0; i < length; i++) words[i >> 2] |= bytes[i] << ((i % 4) * 8)
  words[length >> 2] |= 0x80 << ((length % 4) * 8)
  words[withPadding * 16 - 2] = (length * 8) | 0
  words[withPadding * 16 - 1] = Math.floor((length * 8) / 0x100000000)

  let a0 = 0x67452301
  let b0 = 0xefcdab89
  let c0 = 0x98badcfe
  let d0 = 0x10325476

  for (let i = 0; i < words.length; i += 16) {
    let A = a0
    let B = b0
    let C = c0
    let D = d0
    for (let j = 0; j < 64; j++) {
      let F
      let g
      if (j < 16) {
        F = (B & C) | (~B & D)
        g = j
      } else if (j < 32) {
        F = (D & B) | (~D & C)
        g = (5 * j + 1) % 16
      } else if (j < 48) {
        F = B ^ C ^ D
        g = (3 * j + 5) % 16
      } else {
        F = C ^ (B | ~D)
        g = (7 * j) % 16
      }
      const tmp = D
      D = C
      C = B
      const sum = (A + F + K[j] + words[i + g]) | 0
      const rotate = S[(j >> 4) * 4 + (j % 4)]
      B = (B + ((sum << rotate) | (sum >>> (32 - rotate)))) | 0
      A = tmp
    }
    a0 = (a0 + A) | 0
    b0 = (b0 + B) | 0
    c0 = (c0 + C) | 0
    d0 = (d0 + D) | 0
  }

  const result = new Uint8Array(16)
  const state = [a0, b0, c0, d0]
  for (let i = 0; i < 4; i++) {
    result[i * 4] = state[i] & 0xff
    result[i * 4 + 1] = (state[i] >> 8) & 0xff
    result[i * 4 + 2] = (state[i] >> 16) & 0xff
    result[i * 4 + 3] = (state[i] >> 24) & 0xff
  }
  return hex(result)
}

async function sha(algorithm, bytes) {
  const digest = await crypto.subtle.digest(algorithm, bytes)
  return hex(digest)
}

function calculateStringSimilarity(str1, str2) {
  if (!str1 || !str2) return 0
  const len = Math.min(str1.length, str2.length)
  let matches = 0
  for (let i = 0; i < len; i++) if (str1[i] === str2[i]) matches++
  return Math.round((matches / len) * 100)
}

// ---------------------------------------------------------------------------
// Document helpers (the app stores each collection in the `documents` table)
// ---------------------------------------------------------------------------

export const listOwned = internalQuery({
  args: { collection: v.string(), owner: v.string() },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query('documents')
      .withIndex('by_collection_owner', (q) => q.eq('collection', args.collection).eq('owner', args.owner))
      .collect()
    return rows.map((row) => ({ key: row.key, data: row.data }))
  }
})

export const getOwned = internalQuery({
  args: { collection: v.string(), owner: v.string(), key: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query('documents')
      .withIndex('by_key', (q) => q.eq('key', args.key))
      .first()
    if (!row || row.collection !== args.collection || row.owner !== args.owner) return null
    return { key: row.key, data: row.data }
  }
})

// Convex rejects undefined inside v.any(), and the ports often build objects
// with optional fields, so drop those keys first.
function clean(value) {
  if (value === undefined) return undefined
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(clean).filter((item) => item !== undefined)
  const result = {}
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue
    const cleaned = clean(item)
    if (cleaned !== undefined) result[key] = cleaned
  }
  return result
}

export const putOwned = internalMutation({
  args: { collection: v.string(), owner: v.string(), key: v.string(), data: v.any() },
  handler: async (ctx, args) => {
    const data = clean(args.data)
    const existing = await ctx.db
      .query('documents')
      .withIndex('by_key', (q) => q.eq('key', args.key))
      .first()
    const now = Date.now()
    if (existing) {
      if (existing.owner !== args.owner || existing.collection !== args.collection) {
        throw new ConvexError('Document belongs to another user')
      }
      await ctx.db.patch(existing._id, { data, updatedAt: now })
    } else {
      await ctx.db.insert('documents', {
        collection: args.collection,
        key: args.key,
        owner: args.owner,
        data,
        createdAt: now,
        updatedAt: now
      })
    }
    return args.key
  }
})

// ---------------------------------------------------------------------------
// Encryption (delivery target credentials)
// ---------------------------------------------------------------------------

// Wire format: salt(64) | iv(16) | auth tag(16) | ciphertext, then base64.
// AES-256-GCM with a key derived by PBKDF2-SHA256 (100000 rounds).
// The order matches the old Firebase function, so stored credentials keep
// working after the move. Web Crypto returns ciphertext|tag, so split it.
function packEncrypted(salt, iv, sealed) {
  const tag = sealed.slice(sealed.length - 16)
  const cipher = sealed.slice(0, sealed.length - 16)
  const combined = new Uint8Array(64 + 16 + 16 + cipher.length)
  combined.set(salt, 0)
  combined.set(iv, 64)
  combined.set(tag, 80)
  combined.set(cipher, 96)
  return bytesToBase64(combined)
}

function unpackEncrypted(text) {
  const combined = base64ToBytes(text)
  const salt = combined.slice(0, 64)
  const iv = combined.slice(64, 80)
  const tag = combined.slice(80, 96)
  const cipher = combined.slice(96)
  const sealed = new Uint8Array(cipher.length + 16)
  sealed.set(cipher, 0)
  sealed.set(tag, cipher.length)
  return { salt, iv, sealed }
}
async function deriveKey(salt) {
  const secret = process.env.ENCRYPTION_KEY
  if (!secret) {
    throw new ConvexError('ENCRYPTION_KEY is not set on the Convex deployment')
  }
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    'PBKDF2',
    false,
    ['deriveBits']
  )
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
    material,
    256
  )
  return await crypto.subtle.importKey('raw', bits, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

export const encryptSensitiveData = action({
  args: { text: v.string() },
  handler: async (ctx, args) => {
    await requireUserId(ctx)
    if (!args.text) throw new ConvexError('No text provided to encrypt')

    const salt = crypto.getRandomValues(new Uint8Array(64))
    const iv = crypto.getRandomValues(new Uint8Array(16))
    const key = await deriveKey(salt)
    const sealed = new Uint8Array(
      await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(args.text))
    )

    return { encrypted: packEncrypted(salt, iv, sealed) }
  }
})

export const decryptSensitiveData = action({
  args: { encrypted: v.string() },
  handler: async (ctx, args) => {
    await requireUserId(ctx)
    if (!args.encrypted) throw new ConvexError('No encrypted data provided')

    try {
      const { salt, iv, sealed } = unpackEncrypted(args.encrypted)
      const key = await deriveKey(salt)
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, sealed)
      return { decrypted: new TextDecoder().decode(plain) }
    } catch (error) {
      if (error instanceof ConvexError) throw error
      throw new ConvexError('Failed to decrypt data')
    }
  }
})

// ---------------------------------------------------------------------------
// Downloads and hashes
// ---------------------------------------------------------------------------

export const downloadExternalImage = action({
  args: { imageUrl: v.string(), fileName: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireUserId(ctx)
    const { bytes, contentType } = await fetchBytes(args.imageUrl, MAX_IMAGE_BYTES)
    return {
      base64: bytesToBase64(bytes),
      contentType: contentType || 'image/jpeg',
      size: bytes.length,
      fileName: args.fileName || 'image.jpg'
    }
  }
})

export const calculateFileMD5 = action({
  args: { url: v.string() },
  handler: async (ctx, args) => {
    await requireUserId(ctx)
    const { bytes } = await fetchBytes(args.url, MAX_FILE_BYTES)
    return { url: args.url, md5: md5(bytes), size: bytes.length }
  }
})

export const calculateFileFingerprint = action({
  args: {
    url: v.string(),
    fileName: v.optional(v.string()),
    fileSize: v.optional(v.number()),
    fileType: v.optional(v.string())
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx)
    const { bytes, contentType } = await fetchBytes(args.url, MAX_FILE_BYTES)

    const fingerprint = {
      url: args.url,
      fileName: args.fileName || 'unknown',
      fileSize: args.fileSize || bytes.length,
      fileType: args.fileType || contentType,
      actualSize: bytes.length,
      hashes: {
        md5: md5(bytes),
        sha256: await sha('SHA-256', bytes),
        sha1: await sha('SHA-1', bytes)
      },
      timestamp: new Date().toISOString()
    }

    await ctx.runMutation(internal.actions.putOwned, {
      collection: 'fingerprints',
      owner: userId,
      key: fingerprint.hashes.sha256,
      data: { ...fingerprint, userId }
    })

    return fingerprint
  }
})

export const checkDuplicates = action({
  args: {
    md5: v.optional(v.string()),
    sha256: v.optional(v.string()),
    sha1: v.optional(v.string()),
    threshold: v.optional(v.number())
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx)
    const duplicates = []

    if (args.sha256) {
      const exact = await ctx.runQuery(internal.actions.getOwned, {
        collection: 'fingerprints',
        owner: userId,
        key: args.sha256
      })
      if (exact) {
        duplicates.push({ type: 'exact', matchType: 'sha256', similarity: 100, fingerprint: exact.data })
      }
    }

    if (duplicates.length === 0 && (args.md5 || args.sha1)) {
      const rows = await ctx.runQuery(internal.actions.listOwned, {
        collection: 'fingerprints',
        owner: userId
      })
      const matchType = args.md5 ? 'md5' : 'sha1'
      const wanted = args.md5 || args.sha1
      for (const row of rows) {
        if (duplicates.length >= 5) break
        const hashes = row.data?.hashes || {}
        if (hashes[matchType] === wanted) {
          duplicates.push({ type: 'exact', matchType, similarity: 100, fingerprint: row.data })
        }
      }
    }

    return {
      hasDuplicates: duplicates.length > 0,
      duplicates,
      checkedHashes: { md5: args.md5, sha256: args.sha256, sha1: args.sha1 }
    }
  }
})

export const calculateAudioFingerprint = action({
  args: { url: v.string(), trackId: v.optional(v.string()), releaseId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx)
    const { bytes } = await fetchBytes(args.url, MAX_FILE_BYTES)

    const chunkHashes = []
    const chunkSize = Math.floor(bytes.length / 32) || bytes.length
    for (let i = 0; i < 32 && chunkSize > 0; i++) {
      const start = i * chunkSize
      const end = Math.min(start + chunkSize, bytes.length)
      if (start >= end) break
      chunkHashes.push(md5(bytes.slice(start, end)).substring(0, 8))
    }

    const audioFingerprint = {
      fileSize: bytes.length,
      md5: md5(bytes),
      sha256: await sha('SHA-256', bytes),
      chunkHashes,
      composite: chunkHashes.join('')
    }

    await ctx.runMutation(internal.actions.putOwned, {
      collection: 'audioFingerprints',
      owner: userId,
      key: audioFingerprint.sha256,
      data: {
        type: 'audio',
        url: args.url,
        trackId: args.trackId,
        releaseId: args.releaseId,
        fingerprint: audioFingerprint,
        userId
      }
    })

    // Compare with this user's other audio fingerprints.
    const rows = await ctx.runQuery(internal.actions.listOwned, {
      collection: 'audioFingerprints',
      owner: userId
    })
    const similar = []
    for (const row of rows) {
      if (row.key === audioFingerprint.sha256) continue
      const composite = row.data?.fingerprint?.composite
      if (!composite) continue
      const similarity = calculateStringSimilarity(audioFingerprint.composite, composite)
      if (similarity > 80) {
        similar.push({
          id: row.key,
          similarity,
          trackId: row.data.trackId,
          releaseId: row.data.releaseId,
          url: row.data.url
        })
      }
    }
    similar.sort((a, b) => b.similarity - a.similarity)

    return { fingerprint: audioFingerprint, similar, fingerprintId: audioFingerprint.sha256 }
  }
})

export const calculateBatchFingerprints = action({
  args: {
    files: v.array(v.object({ url: v.string(), name: v.optional(v.string()), type: v.optional(v.string()) })),
    releaseId: v.optional(v.string())
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx)
    const results = []
    const errors = []

    const batchSize = 5
    for (let i = 0; i < args.files.length; i += batchSize) {
      const batch = args.files.slice(i, i + batchSize)
      const settled = await Promise.allSettled(
        batch.map(async (file) => {
          const { bytes } = await fetchBytes(file.url, MAX_FILE_BYTES)
          return {
            success: true,
            file: file.name,
            fingerprint: {
              fileName: file.name,
              fileType: file.type,
              fileSize: bytes.length,
              hashes: { md5: md5(bytes), sha256: await sha('SHA-256', bytes) }
            }
          }
        })
      )

      settled.forEach((result, index) => {
        if (result.status === 'fulfilled') results.push(result.value)
        else errors.push({ success: false, file: batch[index].name, error: String(result.reason?.message || result.reason) })
      })
    }

    const duplicatesInBatch = []
    for (let i = 0; i < results.length; i++) {
      for (let j = i + 1; j < results.length; j++) {
        if (results[i].fingerprint.hashes.md5 === results[j].fingerprint.hashes.md5) {
          duplicatesInBatch.push({ file1: results[i].file, file2: results[j].file, type: 'exact' })
        }
      }
    }

    if (args.releaseId) {
      for (const result of results) {
        await ctx.runMutation(internal.actions.putOwned, {
          collection: 'fingerprints',
          owner: userId,
          key: result.fingerprint.hashes.sha256,
          data: { ...result.fingerprint, releaseId: args.releaseId, userId }
        })
      }
    }

    return {
      success: true,
      processed: results.length,
      failed: errors.length,
      results,
      errors,
      duplicatesInBatch
    }
  }
})

export const getFingerprintStats = action({
  args: { releaseId: v.string() },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx)
    const fingerprints = await ctx.runQuery(internal.actions.listOwned, {
      collection: 'fingerprints',
      owner: userId
    })
    const audioFingerprints = await ctx.runQuery(internal.actions.listOwned, {
      collection: 'audioFingerprints',
      owner: userId
    })

    const forRelease = fingerprints.filter((row) => row.data?.releaseId === args.releaseId)
    const audioForRelease = audioFingerprints.filter((row) => row.data?.releaseId === args.releaseId)

    const stats = {
      totalFiles: forRelease.length + audioForRelease.length,
      totalSize: 0,
      fileTypes: {},
      duplicates: [],
      audioTracks: audioForRelease.length
    }

    const hashes = new Map()
    for (const row of forRelease) {
      const data = row.data || {}
      stats.totalSize += data.fileSize || 0
      const type = data.fileType || 'unknown'
      stats.fileTypes[type] = (stats.fileTypes[type] || 0) + 1

      const md5Hash = data.hashes?.md5
      if (md5Hash) {
        const existing = hashes.get(md5Hash)
        if (existing) {
          stats.duplicates.push({ file1: existing.fileName, file2: data.fileName, hash: md5Hash })
        } else {
          hashes.set(md5Hash, data)
        }
      }
    }

    return stats
  }
})

// ---------------------------------------------------------------------------
// Image and audio metadata
// ---------------------------------------------------------------------------

function readUint32(bytes, offset, littleEndian = false) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return view.getUint32(offset, littleEndian)
}

function readUint16(bytes, offset, littleEndian = false) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return view.getUint16(offset, littleEndian)
}

// Reads the size of a JPEG, PNG, GIF or WebP image from its header.
function readImageHeader(bytes) {
  // PNG
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return {
      format: 'png',
      width: readUint32(bytes, 16),
      height: readUint32(bytes, 20),
      channels: bytes[25] === 6 ? 4 : bytes[25] === 4 ? 2 : 3,
      hasAlpha: bytes[25] === 4 || bytes[25] === 6,
      bitsPerSample: bytes[24] || 8
    }
  }

  // GIF
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return {
      format: 'gif',
      width: readUint16(bytes, 6, true),
      height: readUint16(bytes, 8, true),
      channels: 3,
      hasAlpha: true,
      bitsPerSample: 8
    }
  }

  // WebP
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15])
    if (chunk === 'VP8 ') {
      return {
        format: 'webp',
        width: readUint16(bytes, 26, true) & 0x3fff,
        height: readUint16(bytes, 28, true) & 0x3fff,
        channels: 4,
        hasAlpha: false,
        bitsPerSample: 8
      }
    }
    if (chunk === 'VP8L') {
      const b0 = bytes[21]
      const b1 = bytes[22]
      const b2 = bytes[23]
      const b3 = bytes[24]
      return {
        format: 'webp',
        width: 1 + (((b1 & 0x3f) << 8) | b0),
        height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)),
        channels: 4,
        hasAlpha: true,
        bitsPerSample: 8
      }
    }
    if (chunk === 'VP8X') {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16))
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16))
      return {
        format: 'webp',
        width,
        height,
        channels: 4,
        hasAlpha: (bytes[20] & 0x10) !== 0,
        bitsPerSample: 8
      }
    }
  }

  // JPEG: walk the markers until a start-of-frame marker.
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset++
        continue
      }
      const marker = bytes[offset + 1]
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2
        continue
      }
      const length = readUint16(bytes, offset + 2)
      const isFrame =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      if (isFrame) {
        return {
          format: 'jpeg',
          width: readUint16(bytes, offset + 7),
          height: readUint16(bytes, offset + 5),
          channels: bytes[offset + 9] || 3,
          hasAlpha: false,
          bitsPerSample: bytes[offset + 4] || 8,
          progressive: marker === 0xc2 || marker === 0xc6 || marker === 0xca || marker === 0xce
        }
      }
      offset += 2 + length
    }
  }

  return null
}

function calculateAspectRatio(width, height) {
  const gcd = (a, b) => (b === 0 ? a : gcd(b, a % b))
  const divisor = gcd(width, height) || 1
  return `${width / divisor}:${height / divisor}`
}

export const extractImageMetadata = action({
  args: {
    url: v.string(),
    fileName: v.optional(v.string()),
    fileSize: v.optional(v.number())
  },
  handler: async (ctx, args) => {
    await requireUserId(ctx)
    const { bytes, contentType } = await fetchBytes(args.url, MAX_IMAGE_BYTES)
    const header = readImageHeader(bytes)

    if (!header) {
      throw new ConvexError('Could not read the image format')
    }

    const width = header.width || 0
    const height = header.height || 0
    const megapixels = width && height ? Number(((width * height) / 1000000).toFixed(2)) : 0

    // Color statistics need a full pixel decode, which this runtime does not do.
    // The app treats these as optional and falls back to its own values.
    return {
      dimensions: {
        width,
        height,
        megapixels,
        aspectRatio: width && height ? calculateAspectRatio(width, height) : null,
        orientation: 1
      },
      format: {
        format: header.format,
        mimeType: header.format === 'jpeg' ? 'image/jpeg' : `image/${header.format}`,
        space: 'srgb',
        channels: header.channels || 3,
        hasAlpha: header.hasAlpha || false,
        hasProfile: false,
        isProgressive: header.progressive || false,
        fileSize: args.fileSize || bytes.length
      },
      technical: {
        density: 72,
        depth: header.bitsPerSample === 16 ? 'ushort' : 'uchar',
        compression: null,
        chromaSubsampling: null,
        interlace: header.progressive || false,
        palette: false,
        quality: null
      },
      colorStats: {
        channels: [],
        isMonochrome: null,
        hasTransparency: header.hasAlpha || false,
        computed: false
      },
      exif: {
        make: null,
        model: null,
        software: null,
        dateTime: null,
        copyright: null,
        artist: null
      },
      quality: {
        isHighResolution: width >= 3000 && height >= 3000,
        isSquare: width === height,
        meetsRequirements: {
          coverArt: width >= 3000 && height >= 3000,
          thumbnail: width >= 200 && height >= 200
        }
      },
      contentType,
      extractedAt: Date.now()
    }
  }
})

function readAudioHeader(bytes) {
  // WAV / RIFF
  if (
    String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) === 'RIFF' &&
    String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]) === 'WAVE'
  ) {
    let offset = 12
    let sampleRate = 0
    let channels = 0
    let bitsPerSample = 0
    let byteRate = 0
    let dataSize = 0
    while (offset + 8 <= bytes.length) {
      const id = String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3])
      const size = readUint32(bytes, offset + 4, true)
      if (id === 'fmt ') {
        channels = readUint16(bytes, offset + 10, true)
        sampleRate = readUint32(bytes, offset + 12, true)
        byteRate = readUint32(bytes, offset + 16, true)
        bitsPerSample = readUint16(bytes, offset + 22, true)
      } else if (id === 'data') {
        dataSize = size
        break
      }
      offset += 8 + size + (size % 2)
    }
    return {
      format: 'wav',
      container: 'WAVE',
      codec: 'PCM',
      lossless: true,
      sampleRate,
      channels,
      bitsPerSample,
      duration: byteRate ? dataSize / byteRate : 0,
      bitrate: byteRate * 8
    }
  }

  // FLAC
  if (String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) === 'fLaC') {
    const b = bytes.slice(18, 26)
    const sampleRate = (b[0] << 12) | (b[1] << 4) | (b[2] >> 4)
    const channels = ((b[2] >> 1) & 0x07) + 1
    const bitsPerSample = (((b[2] & 0x01) << 4) | (b[3] >> 4)) + 1
    const totalSamples = ((b[3] & 0x0f) * 0x100000000) + (b[4] * 0x1000000) + (b[5] * 0x10000) + (b[6] * 0x100) + b[7]
    return {
      format: 'flac',
      container: 'FLAC',
      codec: 'FLAC',
      lossless: true,
      sampleRate,
      channels,
      bitsPerSample,
      duration: sampleRate ? totalSamples / sampleRate : 0,
      bitrate: null
    }
  }

  // MP3 with an ID3v2 tag: find the first frame after the tag.
  if (String.fromCharCode(bytes[0], bytes[1], bytes[2]) === 'ID3') {
    const tagSize = ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f)
    let offset = 10 + tagSize
    while (offset + 4 < bytes.length) {
      if (bytes[offset] === 0xff && (bytes[offset + 1] & 0xe0) === 0xe0) {
        const version = (bytes[offset + 1] >> 3) & 0x03
        const bitrateIndex = (bytes[offset + 2] >> 4) & 0x0f
        const sampleRateIndex = (bytes[offset + 2] >> 2) & 0x03
        const channelMode = (bytes[offset + 3] >> 6) & 0x03
        const bitratesV1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0]
        const bitratesV2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0]
        const rates = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] }
        const bitrate = (version === 3 ? bitratesV1 : bitratesV2)[bitrateIndex] || 0
        const sampleRate = (rates[version] || rates[3])[sampleRateIndex] || 44100
        const audioBytes = Math.max(bytes.length - offset, 0)
        return {
          format: 'mp3',
          container: 'MPEG',
          codec: 'MP3',
          lossless: false,
          sampleRate,
          channels: channelMode === 3 ? 1 : 2,
          bitsPerSample: 16,
          duration: bitrate ? (audioBytes * 8) / (bitrate * 1000) : 0,
          bitrate: bitrate * 1000
        }
      }
      offset++
    }
  }

  return {
    format: 'unknown',
    container: 'unknown',
    codec: 'unknown',
    lossless: false,
    sampleRate: null,
    channels: null,
    bitsPerSample: null,
    duration: 0,
    bitrate: null
  }
}

export const extractAudioMetadata = action({
  args: {
    url: v.string(),
    fileName: v.optional(v.string()),
    fileSize: v.optional(v.number())
  },
  handler: async (ctx, args) => {
    await requireUserId(ctx)
    const { bytes, contentType } = await fetchBytes(args.url, MAX_FILE_BYTES)
    const header = readAudioHeader(bytes)
    const duration = header.duration || 0

    return {
      format: {
        container: header.container,
        codec: header.codec,
        mimeType: contentType || null,
        lossless: header.lossless,
        numberOfChannels: header.channels || 2,
        channelLayout: header.channels === 1 ? 'mono' : 'stereo',
        sampleRate: header.sampleRate,
        bitrate: header.bitrate,
        bitsPerSample: header.bitsPerSample,
        duration,
        fileSize: args.fileSize || bytes.length
      },
      tags: {
        title: null,
        artist: null,
        album: null,
        albumArtist: null,
        year: null,
        genre: null,
        track: null,
        disk: null,
        isrc: null,
        bpm: null,
        comment: null
      },
      technical: {
        encoder: null,
        encoderSettings: null,
        dataFormat: header.codec,
        trackGain: null,
        trackPeak: null
      },
      quality: {
        isHighResolution: (header.sampleRate || 0) > 44100 || (header.bitsPerSample || 0) > 16,
        isLossless: header.lossless,
        compressionRatio:
          header.bitrate && duration && args.fileSize
            ? ((header.bitrate * duration) / 8) / args.fileSize
            : null
      },
      extractedAt: Date.now()
    }
  }
})

// ---------------------------------------------------------------------------
// Delivery targets
// ---------------------------------------------------------------------------

const SENSITIVE_FIELDS = [
  'password',
  'privateKey',
  'secretKey',
  'accessKey',
  'accessKeyId',
  'accountKey',
  'apiKey',
  'authToken',
  'clientSecret',
  'secretAccessKey',
  'connectionString',
  'passphrase'
]

async function encryptField(value) {
  const salt = crypto.getRandomValues(new Uint8Array(64))
  const iv = crypto.getRandomValues(new Uint8Array(16))
  const key = await deriveKey(salt)
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(String(value)))
  )
  return packEncrypted(salt, iv, sealed)
}

async function decryptField(value) {
  const { salt, iv, sealed } = unpackEncrypted(value)
  const key = await deriveKey(salt)
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, sealed)
  return new TextDecoder().decode(plain)
}

async function encryptConfig(config) {
  const result = { ...config }
  for (const field of SENSITIVE_FIELDS) {
    const value = config?.[field]
    if (typeof value === 'string' && value.length > 0) {
      result[field] = await encryptField(value)
      result[`${field}_encrypted`] = true
    }
  }
  return result
}

async function decryptConfig(config) {
  const result = { ...config }
  for (const field of SENSITIVE_FIELDS) {
    if (typeof config?.[field] === 'string' && config[`${field}_encrypted`]) {
      try {
        result[field] = await decryptField(config[field])
        delete result[`${field}_encrypted`]
      } catch {
        result[field] = '********'
      }
    }
  }
  return result
}

export const saveDeliveryTarget = action({
  args: {
    targetId: v.optional(v.string()),
    name: v.optional(v.string()),
    protocol: v.optional(v.string()),
    type: v.optional(v.string()),
    enabled: v.optional(v.boolean()),
    connection: v.optional(v.any()),
    config: v.optional(v.any()),
    partyId: v.optional(v.string()),
    partyName: v.optional(v.string()),
    commercialModel: v.optional(v.string()),
    useType: v.optional(v.string()),
    territories: v.optional(v.any()),
    tenantId: v.optional(v.string()),
    active: v.optional(v.boolean()),
    genreMapping: v.optional(v.any())
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx)
    const { targetId, ...rest } = args

    const target = {
      ...rest,
      config: await encryptConfig(rest.config || {}),
      connection: await encryptConfig(rest.connection || {}),
      tenantId: rest.tenantId || userId,
      active: rest.enabled !== false,
      updatedAt: Date.now()
    }

    const key = targetId || (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`)

    if (targetId) {
      const existing = await ctx.runQuery(internal.actions.getOwned, {
        collection: 'deliveryTargets',
        owner: userId,
        key: targetId
      })
      if (existing) {
        await ctx.runMutation(internal.actions.putOwned, {
          collection: 'deliveryTargets',
          owner: userId,
          key: targetId,
          data: { ...(existing.data || {}), ...target }
        })
        return { success: true, id: targetId }
      }
    }

    await ctx.runMutation(internal.actions.putOwned, {
      collection: 'deliveryTargets',
      owner: userId,
      key,
      data: { ...target, createdAt: Date.now() }
    })

    return { success: true, id: key }
  }
})

export const getDeliveryTarget = action({
  args: { targetId: v.string() },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx)
    const row = await ctx.runQuery(internal.actions.getOwned, {
      collection: 'deliveryTargets',
      owner: userId,
      key: args.targetId
    })
    if (!row) throw new ConvexError('Delivery target not found')

    return {
      ...row.data,
      id: row.key,
      config: await decryptConfig(row.data?.config || {}),
      connection: await decryptConfig(row.data?.connection || {})
    }
  }
})

// ---------------------------------------------------------------------------
// Delivery analytics
// ---------------------------------------------------------------------------

function emptyAnalytics() {
  return {
    total: 0,
    completed: 0,
    failed: 0,
    queued: 0,
    processing: 0,
    cancelled: 0,
    byTarget: {},
    byProtocol: {},
    byMessageType: {},
    averageDeliveryTime: 0,
    successRate: 0
  }
}

export const getDeliveryAnalytics = action({
  args: {
    tenantId: v.optional(v.string()),
    startDate: v.optional(v.any()),
    endDate: v.optional(v.any())
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx)
    const rows = await ctx.runQuery(internal.actions.listOwned, {
      collection: 'deliveries',
      owner: userId
    })

    const start = toMillis(args.startDate) || Date.now() - 30 * 24 * 60 * 60 * 1000
    const end = toMillis(args.endDate) || Date.now()
    const tenantId = args.tenantId

    const analytics = emptyAnalytics()
    let totalDeliveryTime = 0
    let completedCount = 0

    for (const row of rows) {
      const delivery = row.data || {}
      if (tenantId && delivery.tenantId && delivery.tenantId !== tenantId) continue

      const createdAt = toMillis(delivery.createdAt)
      if (createdAt && (createdAt < start || createdAt > end)) continue

      analytics.total++
      if (analytics[delivery.status] !== undefined) analytics[delivery.status]++

      const messageSubType = delivery.messageSubType || 'Initial'
      analytics.byMessageType[messageSubType] = (analytics.byMessageType[messageSubType] || 0) + 1

      const targetName = delivery.targetName || 'Unknown'
      if (!analytics.byTarget[targetName]) analytics.byTarget[targetName] = { total: 0, completed: 0, failed: 0 }
      analytics.byTarget[targetName].total++
      if (delivery.status === 'completed') analytics.byTarget[targetName].completed++
      else if (delivery.status === 'failed') analytics.byTarget[targetName].failed++

      if (delivery.targetProtocol) {
        analytics.byProtocol[delivery.targetProtocol] = (analytics.byProtocol[delivery.targetProtocol] || 0) + 1
      }

      if (delivery.status === 'completed' && delivery.startedAt && delivery.completedAt) {
        totalDeliveryTime += toMillis(delivery.completedAt) - toMillis(delivery.startedAt)
        completedCount++
      }
    }

    if (completedCount > 0) {
      analytics.averageDeliveryTime = Math.round(totalDeliveryTime / completedCount / 1000)
    }
    if (analytics.total > 0) {
      analytics.successRate = Math.round((analytics.completed / analytics.total) * 100)
    }

    return analytics
  }
})

// ---------------------------------------------------------------------------
// Connection test
// ---------------------------------------------------------------------------

function basicAuthHeader(credentials) {
  if (!credentials?.username || !credentials?.password) return null
  return `Basic ${btoa(`${credentials.username}:${credentials.password}`)}`
}

export const testDeliveryConnection = action({
  args: {
    protocol: v.string(),
    config: v.optional(v.any()),
    testMode: v.optional(v.boolean())
  },
  handler: async (ctx, args) => {
    await requireUserId(ctx)
    const config = args.config || {}

    switch (args.protocol) {
      case 'storage': {
        const url = await ctx.storage.generateUploadUrl()
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain' },
          body: 'test'
        })
        if (!response.ok) return { success: false, message: 'Storage upload failed' }
        const { storageId } = await response.json()
        await ctx.storage.delete(storageId)
        return { success: true, message: 'Storage connection successful' }
      }

      case 'API': {
        if (!config.endpoint) return { success: false, message: 'API endpoint not configured' }
        try {
          const headers = { ...(config.headers || {}) }
          const auth = basicAuthHeader(config)
          if (auth) headers.Authorization = auth
          const response = await fetchWithTimeout(config.endpoint, {
            method: 'HEAD',
            headers
          }, 10000)
          if (response.status >= 500) {
            return { success: false, message: `API returned ${response.status}` }
          }
          return { success: true, message: 'API endpoint accessible', statusCode: response.status }
        } catch (error) {
          return { success: false, message: String(error?.message || error) }
        }
      }

      case 'S3':
      case 'FTP':
      case 'SFTP':
      case 'Azure':
        return {
          success: false,
          message: `${args.protocol} connection tests are not available on Convex yet. FTP, SFTP and Azure need raw sockets or vendor SDKs.`,
          protocol: args.protocol
        }

      default:
        return { success: false, message: `Unknown protocol: ${args.protocol}` }
    }
  }
})

// ---------------------------------------------------------------------------
// Deliveries
// ---------------------------------------------------------------------------

const UNAVAILABLE = {
  FTP: 'FTP delivery is not available on Convex yet: it needs a raw socket.',
  SFTP: 'SFTP delivery is not available on Convex yet: it needs an SSH client.',
  S3: 'S3 delivery is not available on Convex yet: it needs AWS request signing.',
  Azure: 'Azure delivery is not available on Convex yet: it needs the Azure SDK.'
}

function notAvailable(protocol) {
  throw new ConvexError(UNAVAILABLE[protocol] || `${protocol} delivery is not available on Convex yet.`)
}

export const deliverFTP = action({
  args: { target: v.any(), package: v.any() },
  handler: async (ctx) => {
    await requireUserId(ctx)
    notAvailable('FTP')
  }
})

export const deliverSFTP = action({
  args: { target: v.any(), package: v.any() },
  handler: async (ctx) => {
    await requireUserId(ctx)
    notAvailable('SFTP')
  }
})

export const deliverS3 = action({
  args: { target: v.any(), package: v.any() },
  handler: async (ctx) => {
    await requireUserId(ctx)
    notAvailable('S3')
  }
})

export const deliverAzure = action({
  args: { target: v.any(), package: v.any() },
  handler: async (ctx) => {
    await requireUserId(ctx)
    notAvailable('Azure')
  }
})

export const deliverAPI = action({
  args: { target: v.any(), package: v.any() },
  handler: async (ctx, args) => {
    await requireUserId(ctx)
    const target = args.target || {}
    const deliveryPackage = args.package || {}
    const endpoint = target.endpoint || target.connection?.endpoint
    if (!endpoint) throw new ConvexError('API endpoint is not configured')

    const form = new FormData()
    const ernFile = (deliveryPackage.files || []).find((file) => file.isERN)
    if (ernFile) {
      const content = ernFile.content
      const blob =
        content instanceof Blob
          ? content
          : new Blob([content], { type: 'text/xml' })
      form.append('ern', blob, ernFile.name || 'metadata.xml')
    }

    const metadata = {
      messageId: deliveryPackage.metadata?.messageId,
      messageType: deliveryPackage.metadata?.messageType || 'NewReleaseMessage',
      messageSubType: deliveryPackage.metadata?.messageSubType || 'Initial',
      releaseTitle: deliveryPackage.releaseTitle,
      testMode: deliveryPackage.metadata?.testMode || false,
      upc: deliveryPackage.upc
    }
    form.append('metadata', JSON.stringify(metadata))

    const headers = { ...(target.headers || target.connection?.headers || {}) }
    const authType = target.auth?.type || target.connection?.authType
    const credentials = target.auth?.credentials || target.connection?.credentials
    if (authType === 'Bearer' && credentials?.token) {
      headers.Authorization = `Bearer ${credentials.token}`
    } else if (authType === 'Basic') {
      const basic = basicAuthHeader(credentials)
      if (basic) headers.Authorization = basic
    }

    const startedAt = Date.now()
    const response = await fetchWithTimeout(endpoint, {
      method: target.method || target.connection?.method || 'POST',
      headers,
      body: form
    }, 120000)
    const duration = Date.now() - startedAt

    let body = null
    try {
      body = await response.json()
    } catch {
      body = await response.text()
    }

    if (!response.ok) {
      throw new ConvexError(`API delivery failed with status ${response.status}`)
    }

    return {
      success: true,
      protocol: 'API',
      response: body,
      statusCode: response.status,
      messageId: deliveryPackage.metadata?.messageId,
      duration
    }
  }
})
