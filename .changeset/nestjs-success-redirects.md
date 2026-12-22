---
"@authcore/nestjs": patch
---

Fix `oauthSuccessRedirect` and `magicLinkSuccessRedirect` being ignored: both are now part of `AuthModuleOptions` and reach the OAuth callback and magic-link consume routes.
