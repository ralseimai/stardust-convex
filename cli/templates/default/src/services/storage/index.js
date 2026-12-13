// src/services/storage/index.js
// One file storage interface. One env flag picks the provider.
// VITE_STORAGE_PROVIDER=firebase (default) | convex
//
//   upload(file, path, onProgress, { contentType }) -> { url, path, storageId }
//   getUrl(path)   -> string | null
//   delete(path)   -> boolean
//   getBytes(path) -> Blob
//
// The Convex provider needs a token. src/composables/useAuth.js sets it with
// setStorageAuth(), so no page has to do that.

import firebase from './firebase'
import convex from './convex'

const requested = String(import.meta.env.VITE_STORAGE_PROVIDER || 'firebase')
  .trim()
  .toLowerCase()

const storage = requested === 'convex' ? convex : firebase

/** Set the token source. The Firebase provider has no auth and ignores this. */
export function setStorageAuth(getToken) {
  storage.setAuth?.(getToken)
}

export default storage
