#!/usr/bin/env bash
# Pulls new commits for the branch /opt/tritorc is on (fast-forward only) and applies them. Run every 5 minutes by
# tritorc-seo-deploy.timer (see install-auto-deploy.sh); safe to run by hand: sudo bash /opt/tritorc/deploy/aws-lightsail/auto-deploy.sh
#  - dashboard/ changes: live at once (nginx serves the page file directly, nothing to restart)
#  - backend/ changes:   npm ci + restart tritorc-api; rolled back if the service does not come up
#  - auth/ changes:      npm ci + restart tritorc-auth; rolled back if the service does not come up
#  - nginx or other deploy/ changes are NOT applied automatically: they are logged as "manual step needed"
# Never force-pulls. Hand edits on the server are kept; if an incoming file also has local edits, or the branch was
# rewritten, it logs and stops without changing anything.
set -euo pipefail
APP=/opt/tritorc
USER_=tritorc
LOG=/var/log/tritorc-deploy.log

exec 9>/run/lock/tritorc-seo-deploy.lock
flock -n 9 || exit 0 # a deploy is already running

as_app() { sudo -u "$USER_" "$@"; }
say() { echo "$(date '+%F %T') $*" >> "$LOG"; }

cd "$APP"
BRANCH="$(as_app git rev-parse --abbrev-ref HEAD)"
[ "$BRANCH" = "HEAD" ] && { say "detached HEAD, not deploying"; exit 0; }
as_app git fetch -q origin "$BRANCH"
OLD="$(as_app git rev-parse HEAD)"
NEW="$(as_app git rev-parse "origin/$BRANCH")"
[ "$OLD" = "$NEW" ] && exit 0

if ! as_app git merge-base --is-ancestor "$OLD" "$NEW"; then
  say "origin/$BRANCH is not a fast-forward of ${OLD:0:7}, not deploying (resolve by hand)"; exit 0
fi

CHANGED="$(as_app git diff --name-only "$OLD" "$NEW")"
# Local edits made by hand on the server (e.g. auth/) are kept. If an incoming file also has local edits, nothing
# is changed and the clash is logged for a person to resolve.
LOCAL="$(as_app git diff --name-only HEAD)"
CLASH="$(comm -12 <(echo "$CHANGED" | sort) <(echo "$LOCAL" | sort) || true)"
if [ -n "$CLASH" ]; then
  say "not deploying ${NEW:0:7}: local edits on the server clash with incoming changes: $(echo "$CLASH" | tr '\n' ' ')"; exit 0
fi
say "deploying ${NEW:0:7} on $BRANCH (was ${OLD:0:7}): $(echo "$CHANGED" | tr '\n' ' ' | cut -c1-300)"
if ! as_app git merge --ff-only -q "origin/$BRANCH" >> "$LOG" 2>&1; then
  say "git refused the merge, nothing changed (see above)"; exit 0
fi

restart() { # dir service
  if as_app bash -c "cd $APP/$1 && npm ci --omit=dev --no-audit --no-fund" >> "$LOG" 2>&1 && systemctl restart "$2" && sleep 5 && systemctl is-active --quiet "$2"; then
    say "$2 restarted"; return 0
  fi
  return 1
}
FAILED=""
echo "$CHANGED" | grep -q '^backend/' && { restart backend tritorc-api || FAILED="tritorc-api"; }
echo "$CHANGED" | grep -q '^auth/' && systemctl list-unit-files tritorc-auth.service >/dev/null 2>&1 && { restart auth tritorc-auth || FAILED="$FAILED tritorc-auth"; }

if [ -n "$FAILED" ]; then
  say "FAILED ($FAILED): rolling back to ${OLD:0:7}"
  as_app git reset -q --hard "$OLD"
  echo "$CHANGED" | grep -q '^backend/' && restart backend tritorc-api || true
  echo "$CHANGED" | grep -q '^auth/' && restart auth tritorc-auth || true
  exit 1
fi
echo "$CHANGED" | grep -Eq '^deploy/|nginx' && say "manual step needed: deploy/ or nginx files changed, review and apply them by hand"
say "deployed ${NEW:0:7}"
