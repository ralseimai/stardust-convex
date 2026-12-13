// convex/auth.config.js
// The deployment signs the Convex Auth access tokens with its own key.
// No secret and no third-party issuer is needed here.

import { convexAuthProvider } from '@convex-dev/auth/server'

export default {
  providers: [convexAuthProvider()]
}
