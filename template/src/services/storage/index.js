// src/services/storage/index.js
// One file storage interface. The provider is Convex.
//
//   upload(file, path, onProgress, { contentType }) -> { url, path, storageId }
//   getUrl(path)   -> string | null
//   delete(path)   -> boolean
//   getBytes(path) -> Blob
//
// The provider needs a token. src/composables/useAuth.js sets it with
// setStorageAuth(), so no page has to do that.

import convex from './convex'

const storage = convex

/** Set the token source. */
export function setStorageAuth(getToken) {
	storage.setAuth?.(getToken)
}

export default storage
