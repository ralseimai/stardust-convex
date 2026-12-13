// src/services/storage/firebase.js
// Firebase Storage provider. This is the default.

import { storage as firebaseStorage } from '../../firebase'
import {
  ref,
  uploadBytesResumable,
  getDownloadURL,
  deleteObject,
  getBlob
} from 'firebase/storage'

async function upload(file, path, onProgress = null, options = {}) {
  const storageRef = ref(firebaseStorage, path)
  const contentType = options.contentType || file.type

  const task = contentType
    ? uploadBytesResumable(storageRef, file, { contentType })
    : uploadBytesResumable(storageRef, file)

  await new Promise((resolve, reject) => {
    task.on(
      'state_changed',
      (state) => {
        if (onProgress && state.totalBytes > 0) {
          onProgress((state.bytesTransferred / state.totalBytes) * 100)
        }
      },
      reject,
      resolve
    )
  })

  return {
    url: await getDownloadURL(storageRef),
    path,
    // The path is the stable key in Firebase. Convex returns a storage id.
    storageId: path
  }
}

async function getUrl(path) {
  return getDownloadURL(ref(firebaseStorage, path))
}

async function remove(path) {
  await deleteObject(ref(firebaseStorage, path))
  return true
}

async function getBytes(path) {
  return getBlob(ref(firebaseStorage, path))
}

export default { upload, getUrl, delete: remove, getBytes }
