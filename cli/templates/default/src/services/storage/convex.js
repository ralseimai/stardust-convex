// src/services/storage/convex.js
// Convex provider. It calls the Convex HTTP API, so it needs no extra package.
//
// Setup: set VITE_CONVEX_URL, then deploy convex/schema.js, convex/files.js and
// convex/auth.config.js. The token comes from src/composables/useAuth.js.
//
// Flow: generateUploadUrl -> POST the file to that URL (XMLHttpRequest, so
// progress works) -> recordFile.

const UPLOAD_TIMEOUT_MS = 2 * 60 * 1000 // Convex upload POST limit

let getToken = null

export function setAuth(fn) {
  getToken = fn
}

function apiUrl(kind) {
  const url = import.meta.env.VITE_CONVEX_URL
  if (!url) throw new Error('VITE_CONVEX_URL is not set')
  return `${url.replace(/\/+$/, '')}/api/${kind}`
}

async function call(kind, path, args) {
  const headers = { 'Content-Type': 'application/json' }
  const token = getToken ? await getToken() : null
  if (token) headers.Authorization = `Bearer ${token}`

  const response = await fetch(apiUrl(kind), {
    method: 'POST',
    headers,
    body: JSON.stringify({ path, args, format: 'json' })
  })

  const body = await response.json().catch(() => null)
  if (!response.ok || body?.status === 'error') {
    // A production deployment hides a normal error message. ConvexError text is
    // in errorData, so read that first.
    const reason =
      (typeof body?.errorData === 'string' && body.errorData) ||
      body?.errorMessage ||
      body?.message ||
      `HTTP ${response.status}`
    throw new Error(`Convex ${path} failed: ${reason}`)
  }
  return body.value
}

function postFile(uploadUrl, file, contentType, onProgress) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', uploadUrl)
    request.timeout = UPLOAD_TIMEOUT_MS
    request.setRequestHeader('Content-Type', contentType)

    request.upload.onprogress = (event) => {
      if (onProgress && event.lengthComputable) {
        onProgress((event.loaded / event.total) * 100)
      }
    }

    request.onload = () => {
      if (request.status < 200 || request.status >= 300) {
        return reject(new Error(`Upload failed with status ${request.status}`))
      }
      let storageId = null
      try {
        storageId = JSON.parse(request.responseText).storageId
      } catch {
        // Fall through to the error below.
      }
      if (!storageId) return reject(new Error('Upload did not return a storage id'))
      resolve(storageId)
    }

    request.onerror = () => reject(new Error('Upload failed: network error'))
    request.ontimeout = () => reject(new Error('Upload timed out'))
    request.send(file)
  })
}

async function upload(file, path, onProgress = null, options = {}) {
  const contentType = options.contentType || file.type || 'application/octet-stream'

  const uploadUrl = await call('mutation', 'files:generateUploadUrl', { path })
  const storageId = await postFile(uploadUrl, file, contentType, onProgress)
  const result = await call('mutation', 'files:recordFile', { path, storageId })

  // recordFile returns null when the server drops a file that is too large.
  if (!result) throw new Error('File is too large')

  return { url: result.url, path, storageId }
}

async function getUrl(path) {
  return call('query', 'files:getUrl', { path })
}

async function remove(path) {
  await call('mutation', 'files:deleteFile', { path })
  return true
}

async function getBytes(path) {
  const url = await getUrl(path)
  if (!url) throw new Error(`No file found at path: ${path}`)

  const response = await fetch(url)
  if (!response.ok) throw new Error(`Could not download file: HTTP ${response.status}`)
  return response.blob()
}

export default { upload, getUrl, delete: remove, getBytes, setAuth }
