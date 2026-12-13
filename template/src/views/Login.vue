<script setup>
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { signInWithPassword } from '../services/convex-client'

const router = useRouter()

const email = ref('')
const password = ref('')
const errorMessage = ref('')
const successMessage = ref('')
const isLoading = ref(false)
const showForgotPassword = ref(false)
const appName = import.meta.env.VITE_ORGANIZATION_NAME || 'Music Distro'

const mapSignInError = (userError) => {
  switch (userError?.error) {
    case 'USER_NOT_FOUND':
      return 'No account found with this email. Please sign up first.'
    case 'INVALID_CREDENTIALS':
      return 'Invalid email or password. Please try again.'
    case 'RATE_LIMITED':
      return 'Too many failed attempts. Please try again later.'
    case 'PASSWORD_TOO_SHORT':
    case 'PASSWORD_TOO_LONG':
      return 'Password is not valid. Please try again.'
    default:
      return 'Failed to sign in. Please try again.'
  }
}

const handleLogin = async () => {
  errorMessage.value = ''
  successMessage.value = ''
  isLoading.value = true

  try {
    const result = await signInWithPassword(email.value, password.value)
    if (result && result.status && result.status !== 'complete') {
      errorMessage.value = mapSignInError(result.userError)
      return
    }
    router.push('/dashboard')
  } catch (error) {
    errorMessage.value = error.message || 'Failed to sign in. Please try again.'
    console.error('Login error:', error)
  } finally {
    isLoading.value = false
  }
}

const handleForgotPassword = async () => {
  errorMessage.value = ''
  successMessage.value = ''
  showForgotPassword.value = false
  successMessage.value = 'Ask an administrator to reset your password.'
}
</script>

<template>
  <div class="auth-page">
    <div class="auth-container">
      <div class="auth-card card">
        <div class="card-body">
          <div class="auth-header">
            <div class="auth-logo">
              <font-awesome-icon icon="truck" />
            </div>
            <h1 class="auth-title">Welcome Back</h1>
            <p class="auth-subtitle">Sign in to your {{ appName }} account</p>
          </div>

          <form @submit.prevent="handleLogin" class="auth-form">
            <div class="form-group">
              <label class="form-label">Email Address</label>
              <input 
                v-model="email"
                type="email" 
                class="form-input"
                placeholder="you@example.com"
                required
                :disabled="isLoading"
              />
            </div>

            <div class="form-group">
              <label class="form-label">
                Password
                <a 
                  href="#" 
                  @click.prevent="showForgotPassword = true"
                  class="form-label-link"
                >
                  Forgot password?
                </a>
              </label>
              <input 
                v-model="password"
                type="password" 
                class="form-input"
                placeholder="Enter your password"
                required
                :disabled="isLoading"
              />
            </div>

            <div v-if="errorMessage" class="form-error">
              <font-awesome-icon icon="times" />
              {{ errorMessage }}
            </div>

            <div v-if="successMessage" class="form-success">
              <font-awesome-icon icon="check" />
              {{ successMessage }}
            </div>

            <button 
              type="submit" 
              class="btn btn-primary btn-block"
              :disabled="isLoading"
            >
              {{ isLoading ? 'Signing in...' : 'Sign In' }}
            </button>

          </form>

          <div class="auth-footer">
            <p>
              Don't have an account? 
              <router-link to="/signup" class="auth-link">
                Sign up for free
              </router-link>
            </p>
          </div>
        </div>
      </div>

      <!-- Forgot Password Modal -->
      <transition name="modal">
        <div v-if="showForgotPassword" class="modal-overlay" @click.self="showForgotPassword = false">
          <div class="modal-content card">
            <div class="card-body">
              <h2 class="modal-title">Reset Password</h2>
              <p class="modal-description">
                Password reset needs an administrator. Ask the person who runs this platform.
              </p>
              
              <div class="form-group">
                <input 
                  v-model="email"
                  type="email" 
                  class="form-input"
                  placeholder="you@example.com"
                  required
                  :disabled="isLoading"
                />
              </div>

              <div v-if="errorMessage" class="form-error">
                <font-awesome-icon icon="times" />
                {{ errorMessage }}
              </div>

              <div v-if="successMessage" class="form-success">
                <font-awesome-icon icon="check" />
                {{ successMessage }}
              </div>

              <div class="modal-actions">
                <button 
                  @click="handleForgotPassword"
                  class="btn btn-primary"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      </transition>
    </div>
  </div>
</template>

<style scoped>
.auth-page {
  min-height: calc(100vh - 64px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--space-xl);
  background: linear-gradient(135deg, var(--color-primary-light) 0%, var(--color-bg) 100%);
}

.auth-container {
  width: 100%;
  max-width: 400px;
}

.auth-header {
  text-align: center;
  margin-bottom: var(--space-xl);
}

.auth-logo {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 64px;
  height: 64px;
  border-radius: var(--radius-lg);
  background-color: var(--color-primary);
  color: white;
  font-size: 2rem;
  margin-bottom: var(--space-lg);
}

.auth-title {
  font-size: var(--text-2xl);
  font-weight: var(--font-bold);
  color: var(--color-heading);
  margin-bottom: var(--space-xs);
}

.auth-subtitle {
  color: var(--color-text-secondary);
}

.auth-form {
  margin-bottom: var(--space-lg);
}

.form-label {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.form-label-link {
  font-size: var(--text-sm);
  color: var(--color-primary);
  text-decoration: none;
  font-weight: var(--font-normal);
}

.form-label-link:hover {
  text-decoration: underline;
}

.form-error {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  color: var(--color-error);
  font-size: var(--text-sm);
  margin-top: var(--space-xs);
  padding: var(--space-sm);
  background-color: rgba(234, 67, 53, 0.1);
  border-radius: var(--radius-md);
}

.form-success {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
  color: var(--color-success);
  font-size: var(--text-sm);
  margin-top: var(--space-xs);
  padding: var(--space-sm);
  background-color: rgba(52, 168, 83, 0.1);
  border-radius: var(--radius-md);
}

.btn-block {
  width: 100%;
  justify-content: center;
}

.auth-divider {
  text-align: center;
  margin: var(--space-lg) 0;
  position: relative;
}

.auth-divider span {
  background-color: var(--color-surface);
  padding: 0 var(--space-md);
  color: var(--color-text-tertiary);
  font-size: var(--text-sm);
  position: relative;
  z-index: 1;
}

.auth-divider::before {
  content: '';
  position: absolute;
  top: 50%;
  left: 0;
  right: 0;
  height: 1px;
  background-color: var(--color-border);
}

.auth-footer {
  text-align: center;
  color: var(--color-text-secondary);
}

.auth-link {
  color: var(--color-primary);
  text-decoration: none;
  font-weight: var(--font-medium);
}

.auth-link:hover {
  text-decoration: underline;
}

/* Modal styles */
.modal-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background-color: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: var(--z-modal);
  padding: var(--space-lg);
}

.modal-content {
  width: 100%;
  max-width: 400px;
  max-height: 90vh;
  overflow-y: auto;
}

.modal-title {
  font-size: var(--text-xl);
  font-weight: var(--font-semibold);
  color: var(--color-heading);
  margin-bottom: var(--space-sm);
}

.modal-description {
  color: var(--color-text-secondary);
  margin-bottom: var(--space-lg);
}

.modal-actions {
  display: flex;
  gap: var(--space-sm);
  justify-content: flex-end;
  margin-top: var(--space-lg);
}

/* Modal transition */
.modal-enter-active,
.modal-leave-active {
  transition: opacity var(--transition-base);
}

.modal-enter-from,
.modal-leave-to {
  opacity: 0;
}

.modal-enter-active .modal-content,
.modal-leave-active .modal-content {
  transition: transform var(--transition-base);
}

.modal-enter-from .modal-content {
  transform: scale(0.9);
}

.modal-leave-to .modal-content {
  transform: scale(0.9);
}
</style>