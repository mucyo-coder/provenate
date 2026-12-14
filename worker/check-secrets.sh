#!/usr/bin/env bash
# Verifies the Worker's secrets are the ones it expects, by NAME.
#
# Why this exists: `wrangler secret put` takes the name as an argument and the
# value at a prompt. Swap them and wrangler cheerfully creates a secret whose
# NAME is your private key. Names are metadata, not secrets — they show up in
# `secret list`, the dashboard and logs. That mistake silently leaks the
# signing key and leaves the Worker non-functional, which is a bad pairing.
#
# Usage:  ./check-secrets.sh

set -euo pipefail
cd "$(dirname "$0")"

EXPECTED=(SIGNING_KEY_PKCS8 RESEND_API_KEY CREEM_WEBHOOK_SECRET
          ADMIN_USER ADMIN_PASSWORD_HASH ADMIN_SESSION_SECRET)

raw=$(npx --yes wrangler secret list 2>/dev/null)
names=$(printf '%s' "$raw" | sed -n 's/.*"name": *"\([^"]*\)".*/\1/p')

status=0

# Anything that looks like key material must never appear as a name.
while IFS= read -r n; do
  [ -z "$n" ] && continue
  case "$n" in
    re_*|sk_*|whsec_*|MC4CAQ*|MII*)
      echo "LEAK: a secret is NAMED like key material: ${n:0:12}..."
      echo "      Delete it, rotate that credential, and re-add it as:"
      echo "        npx wrangler secret put <NAME>   # value goes at the prompt"
      status=1 ;;
    *)
      if [ ${#n} -gt 40 ]; then
        echo "SUSPECT: secret name is ${#n} chars long — names are short."
        status=1
      fi ;;
  esac
done <<< "$names"

for want in "${EXPECTED[@]}"; do
  if printf '%s\n' "$names" | grep -qx "$want"; then
    echo "ok      $want"
  elif [ "$want" = "CREEM_WEBHOOK_SECRET" ]; then
    echo "absent  $want (expected until Creem is approved)"
  elif [ "$want" = "ADMIN_PASSWORD_HASH" ]; then
    # Not a runtime failure: the admin refuses every request until this is set,
    # which is the correct behaviour, not a broken one.
    echo "absent  $want — /admin stays closed until you run:"
    echo "        node worker/scripts/hash-password.mjs"
  else
    echo "MISSING $want — the Worker will fail at runtime"
    status=1
  fi
done

exit $status
