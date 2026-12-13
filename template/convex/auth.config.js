// convex/auth.config.js
// Let the Convex deployment trust Firebase ID tokens.
// The app sends `Authorization: Bearer <Firebase ID token>` from useAuth().
// Set VITE_FIREBASE_PROJECT_ID before you run `npx convex dev` or
// `npx convex deploy`, or replace the value below with your project id.

const projectId = process.env.VITE_FIREBASE_PROJECT_ID

if (!projectId) {
  console.warn(
    'VITE_FIREBASE_PROJECT_ID is not set. Convex auth will not accept Firebase tokens.'
  )
}

export default {
  providers: [
    {
      domain: `https://securetoken.google.com/${projectId || ''}`,
      applicationID: projectId || ''
    }
  ]
}
