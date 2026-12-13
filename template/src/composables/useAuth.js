import { ref, computed } from 'vue'
import { convex, authClient, initAuth, onAuthChange, signOut, setAuthUser } from '../services/convex-client'
import { api } from '../../convex/_generated/api'
import { setStorageAuth } from '../services/storage'

// Global reactive auth state
const user = ref(null)
const userProfile = ref(null)
const isLoading = ref(true)

// Give the storage layer a token source. The Convex storage provider needs a
// token on every call. getAccessToken() returns the cached token;
// fetchAccessToken() renews it when it has expired.
setStorageAuth(async () => {
  if (!authClient) return null
  const cached = authClient.getAccessToken()
  if (cached) return cached
  return await authClient.fetchAccessToken({ forceRefreshToken: true })
})

let started = false

// Turn the Convex user row into the shape the pages already use. `uid` stays
// the tenant id for the data layer.
function applyProfile(profile) {
  // Keep the small auth stand-in in step for services that read
  // auth.currentUser.uid to stamp a record.
  setAuthUser(profile)

  if (!profile) {
    user.value = null
    userProfile.value = null
    return
  }

  const id = profile.id || profile._id || ''
  userProfile.value = { ...profile, id }
  user.value = {
    uid: id,
    id,
    email: profile.email || '',
    displayName: profile.displayName || '',
    organizationName: profile.organizationName || '',
    photoURL: profile.photoURL || null
  }
}

async function loadProfile() {
  try {
    const profile = await convex.query(api.users.currentUser)
    applyProfile(profile)
  } catch (error) {
    console.error('Error fetching user profile:', error)
    user.value = null
    userProfile.value = null
  }
}

async function applyAuthState(state) {
  if (!state) return
  if (state.isLoading) {
    isLoading.value = true
    return
  }

  if (state.isAuthenticated) {
    // Keep isLoading true until the profile is in place. The router waits for
    // it, and a saved session must not look signed out on a page reload.
    isLoading.value = true
    await loadProfile()
    isLoading.value = false
  } else {
    user.value = null
    userProfile.value = null
    setAuthUser(null)
    isLoading.value = false
  }
}

async function boot() {
  try {
    onAuthChange(applyAuthState)
    await initAuth()
    if (!user.value && getIsAuthenticated()) {
      await loadProfile()
    }
    if (isLoading.value) isLoading.value = false
  } catch (error) {
    console.error('Error starting Convex Auth:', error)
    isLoading.value = false
  }
}

function getIsAuthenticated() {
  if (!authClient) return false
  return !!authClient.getAccessToken()
}

export function useAuth() {
  if (!started) {
    started = true
    boot()
  }

  const isAuthenticated = computed(() => !!user.value)

  const logout = async () => {
    try {
      await signOut()
      user.value = null
      userProfile.value = null
    } catch (error) {
      console.error('Logout error:', error)
      throw error
    }
  }

  return {
    user: computed(() => user.value),
    userProfile: computed(() => userProfile.value),
    isAuthenticated,
    isLoading: computed(() => isLoading.value),
    logout
  }
}
