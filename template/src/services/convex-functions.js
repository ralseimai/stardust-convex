// src/services/convex-functions.js
// A small replacement for the Firebase Cloud Functions client.
//
// The app used httpsCallable(functions, 'someName'). Each call now goes to a
// Convex action with the same name in convex/actions.js. The result keeps the
// { data } wrapper the app expects.

import { convex, requireConvex } from './convex-client'
import { api } from '../../convex/_generated/api'

function cleanInput(value) {
  if (value === undefined) return undefined
  if (value === null) return null
  // Firebase arguments carried Date objects. Convex takes numbers.
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'object' && typeof value.toMillis === 'function') {
    return value.toMillis()
  }
  if (Array.isArray(value)) {
    return value.map((item) => cleanInput(item)).filter((item) => item !== undefined)
  }
  if (typeof value === 'object') {
    const out = {}
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue
      const cleaned = cleanInput(item)
      if (cleaned !== undefined) out[key] = cleaned
    }
    return out
  }
  return value
}

function actionFor(name) {
  const actions = api.actions || {}
  const action = actions[name]
  if (!action) {
    throw new Error(
      `Server function "${name}" does not exist in convex/actions.js. Add it before you call it.`
    )
  }
  return action
}

function errorMessage(error) {
  return error?.data || error?.message || 'The server function failed.'
}

/**
 * Same call shape as the Firebase helper: httpsCallable(functions, name) gives
 * a function that returns { data }.
 */
// Kept so old imports keep working. The functions object carries no state.
export const functions = {}

/** Kept so old imports keep working. */
export function getFunctions() {
  return functions
}

/**
 * Same call shape as the Firebase helper: httpsCallable(functions, name) gives
 * a function that returns { data }.
 */
export function httpsCallable(_functions, name) {
  return async (payload = {}) => {
    requireConvex()
    const action = actionFor(name)

    try {
      const data = await convex.action(action, cleanInput(payload) || {})
      return { data }
    } catch (error) {
      throw new Error(errorMessage(error))
    }
  }
}
