// src/services/convex-client.js
// One Convex client for the app, plus sign-in through Convex Auth.
//
// Convex Auth v2 has no official framework binding for Vue. This module uses
// the framework-agnostic AuthClient from '@convex-dev/auth/browser'. It keeps
// the access token in browser storage and renews it when it expires.
//
// The refresh and sign-out calls use a separate HTTP client on purpose: the
// websocket client is paused while it waits for a token, so a refresh over the
// websocket would never finish.

import { ConvexClient, ConvexHttpClient } from 'convex/browser'
import { AuthClient, defaultStorage } from '@convex-dev/auth/browser'
import { api } from '../../convex/_generated/api'

const url = import.meta.env.VITE_CONVEX_URL

const MISSING_URL =
  'VITE_CONVEX_URL is not set. Add it to your env file. Example: ' +
  'VITE_CONVEX_URL=https://your-deployment.convex.cloud'

// The clients are null when the URL is missing. The app still loads, and the
// first Convex call gives a clear error instead of a crash at import time.
export const convex = url ? new ConvexClient(url) : null

const httpClient = url ? new ConvexHttpClient(url) : null

export const authClient = url
  ? new AuthClient({
      mode: 'spa',
      storage: defaultStorage(),
      storageNamespace: url,
      authApi: {
        refreshSession: (refreshToken) =>
          httpClient.mutation(api.auth.refreshSession, { refreshToken }),
        signOut: async (refreshToken) => {
          await httpClient.mutation(api.auth.signOut, { refreshToken })
        }
      }
    })
  : null

export function requireConvex() {
  if (!convex) throw new Error(MISSING_URL)
  return convex
}

const authStateListeners = new Set()

function emitAuthState() {
  if (!authClient) return
  const state = authClient.getSnapshot()
  for (const listener of authStateListeners) {
    try {
      listener(state)
    } catch (error) {
      console.error('Auth state listener failed:', error)
    }
  }
}

/** Current auth state: { isLoading, isAuthenticated, token }. */
export function getAuthState() {
  if (!authClient) return { isLoading: false, isAuthenticated: false, token: null }
  return authClient.getSnapshot()
}

let subscriptionStarted = false

function startAuthSubscription() {
  if (subscriptionStarted || !authClient) return
  subscriptionStarted = true
  authClient.subscribe(emitAuthState)
}

/**
 * Call `cb` now and on every auth change. Returns an unsubscribe function.
 */
export function onAuthChange(cb) {
  authStateListeners.add(cb)
  startAuthSubscription()
  cb(getAuthState())
  return () => {
    authStateListeners.delete(cb)
  }
}

/**
 * Give the Convex client its token source. Call this again after a sign-in or
 * sign-out, so the websocket starts with the new token.
 */
function bindAuth() {
  if (!convex || !authClient) return
  convex.setAuth(authClient.fetchAccessToken, () => {
    emitAuthState()
  })
}

let authReady = null

/**
 * Load a saved session and connect the token source. Safe to call many times.
 * Resolves to the auth state.
 */
export function initAuth() {
  if (!authReady) {
    authReady = (async () => {
      if (!authClient) throw new Error(MISSING_URL)
      startAuthSubscription()
      await authClient.init()
      bindAuth()
      emitAuthState()
      return authClient.getSnapshot()
    })().catch((error) => {
      // Allow a later call to try again.
      authReady = null
      throw error
    })
  }
  return authReady
}

// Turn a Convex Auth userError into a sentence that a person can read.
function userErrorMessage(userError) {
  const code = userError?.error || 'OTHER_ERROR'

  switch (code) {
    case 'USER_NOT_FOUND':
      return 'No account found with this email address.'
    case 'INVALID_CREDENTIALS':
      return 'Incorrect email or password.'
    case 'USERNAME_TAKEN':
      return 'This email address already has an account. Please sign in.'
    case 'RATE_LIMITED': {
      const seconds = Math.ceil((userError?.retryAfterMs || 0) / 1000)
      return `Too many attempts. Try again in ${seconds} seconds.`
    }
    case 'PASSWORD_TOO_SHORT':
      return `Password is too short. Use at least ${userError?.minimumLength || 8} characters.`
    case 'PASSWORD_TOO_LONG':
      return `Password is too long. Use at most ${userError?.maximumLength || 72} characters.`
    case 'PASSWORD_TOO_COMMON':
      return 'This password is too common. Choose another password.'
    case 'PASSWORD_HAS_SURROUNDING_WHITESPACE':
      return 'Password cannot start or end with a space.'
    case 'USERNAME_TOO_SHORT':
      return 'Email address is too short.'
    case 'USERNAME_HAS_SURROUNDING_WHITESPACE':
      return 'Email address cannot start or end with a space.'
    case 'OTHER_ERROR':
      return userError?.cause?.message || 'Sign-in failed. Please try again.'
    default:
      return 'Sign-in failed. Please try again.'
  }
}

function cleanEmail(email) {
  return String(email || '').trim().toLowerCase()
}

/**
 * Sign in with an email address and a password. Convex Auth calls the email
 * address the username.
 */
export async function signInWithPassword(email, password) {
  const client = requireConvex()
  if (!authClient) throw new Error(MISSING_URL)

  let result
  try {
    result = await client.mutation(api.auth.signInWithUsernamePassword, {
      username: cleanEmail(email),
      password
    })
  } catch (error) {
    throw new Error(error?.data || error?.message || 'Sign-in failed. Please try again.')
  }

  if (result?.status !== 'complete') {
    throw new Error(userErrorMessage(result?.userError))
  }

  await authClient.setSession(result.tokens)
  bindAuth()
  emitAuthState()
  return authClient.getSnapshot()
}

/**
 * Create an account with an email address and a password. After the account
 * exists, the user profile row is filled in.
 */
export async function signUpWithPassword(email, password, profile = {}) {
  const client = requireConvex()
  if (!authClient) throw new Error(MISSING_URL)

  let result
  try {
    result = await client.mutation(api.auth.signUpWithUsernamePassword, {
      username: cleanEmail(email),
      password
    })
  } catch (error) {
    throw new Error(error?.data || error?.message || 'Sign-up failed. Please try again.')
  }

  if (result?.status !== 'complete') {
    throw new Error(userErrorMessage(result?.userError))
  }

  await authClient.setSession(result.tokens)
  bindAuth()

  // The profile is a normal app row. If it fails, the user stays signed in and
  // the login page can show the error.
  try {
    await client.mutation(api.users.completeProfile, {
      displayName: profile.displayName || profile.organizationName || '',
      organizationName: profile.organizationName || profile.displayName || ''
    })
  } catch (error) {
    console.error('Could not save the user profile:', error)
  }

  emitAuthState()
  return authClient.getSnapshot()
}

/**
 * A small stand-in for the Firebase `auth` object. Some services read
 * `auth.currentUser.uid`, `.email` and `.displayName` to stamp records.
 * useAuth() fills it from the Convex profile row.
 */
export const auth = {
  currentUser: null
}

/** Fill the stand-in from a Convex profile row, or clear it. */
export function setAuthUser(profile) {
  auth.currentUser = profile
    ? {
        uid: String(profile._id || profile.id || ''),
        email: profile.email || null,
        displayName: profile.displayName || profile.organizationName || null,
        photoURL: profile.photoURL || null
      }
    : null
  return auth.currentUser
}

/** Sign out and remove the saved session. */
export async function signOut() {
  if (authClient) {
    await authClient.signOut()
    emitAuthState()
  }
}
