// convex/auth.js
// Convex Auth: email + password sign-in inside the deployment.
//
// The app calls signUpWithUsernamePassword and signInWithUsernamePassword with
// { username, password }. The username is the email address. A successful call
// returns { status: 'complete', tokens: { accessToken, refreshToken, ... } }.
// A failed call returns { status: 'error', userError } and does not throw.

import { components, internal } from './_generated/api'
import { setupConvexAuth } from '@convex-dev/auth/server'
import { setupUsernamePassword } from '@convex-dev/auth/methods/username-password/server'

const auth = setupConvexAuth({ component: components.auth })

export const { signOut, refreshSession, isAuthenticated } = auth

export const {
  signUpWithUsernamePassword,
  signInWithUsernamePassword,
  changePassword
} = setupUsernamePassword(auth, {
  component: components.authPassword,
  usernameComponent: components.authUsername
}).attachUserCallbacks({ createUser: internal.users.createUser })
