#!/usr/bin/env bash
set -e

# Export standard environment paths so cron has access to pm2, cloudflared, git, etc.
export HOME="${HOME:-/home/gurukul}"
export PATH="/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:$HOME/.nvm/versions/node/$(ls $HOME/.nvm/versions/node 2>/dev/null | tail -n 1)/bin:$HOME/.npm-global/bin:$HOME/.local/bin:$PATH"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "=========================================================="
echo "   DSVV Cloudflare Tunnel to Vercel Auto-Sync Utility    "
echo "=========================================================="

# 1. Ensure git user identity is configured
if [ -z "$(git config user.email 2>/dev/null)" ]; then
    git config user.email "devsanskritivishwavidhlaya@gmail.com"
fi
if [ -z "$(git config user.name 2>/dev/null)" ]; then
    git config user.name "Dev Sanskriti Vishwavidyalaya"
fi

# Locate absolute path of cloudflared binary
CF_BIN=$(which cloudflared 2>/dev/null || true)
if [ -z "$CF_BIN" ] && [ -x "/usr/local/bin/cloudflared" ]; then
    CF_BIN="/usr/local/bin/cloudflared"
fi
if [ -z "$CF_BIN" ] && [ -x "/usr/bin/cloudflared" ]; then
    CF_BIN="/usr/bin/cloudflared"
fi
if [ -z "$CF_BIN" ]; then
    CF_BIN="cloudflared"
fi

# 2. Write permanent stable runner script (HTTP/2 avoids QUIC/UDP packet loss on Wi-Fi)
RUNNER_SCRIPT="$HOME/run-dsvv-tunnel.sh"
RUNNER_CHANGED=0
NEW_RUNNER_CONTENT="#!/bin/bash
export PATH=\"/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:\$HOME/.local/bin:\$PATH\"
exec $CF_BIN tunnel --protocol http2 --url http://127.0.0.1:5001"
if [ ! -f "$RUNNER_SCRIPT" ] || [ "$(cat "$RUNNER_SCRIPT")" != "$NEW_RUNNER_CONTENT" ]; then
    printf "%s\n" "$NEW_RUNNER_CONTENT" > "$RUNNER_SCRIPT"
    chmod +x "$RUNNER_SCRIPT"
    RUNNER_CHANGED=1
fi

# 3. Ensure PM2 runs ~/run-dsvv-tunnel.sh directly
PM2_INFO=$(pm2 jlist 2>/dev/null || echo "[]")
if ! echo "$PM2_INFO" | grep -q '"pm_exec_path":".*run-dsvv-tunnel\.sh"' || [ "$RUNNER_CHANGED" = "1" ]; then
    echo "Starting/updating PM2 dsvv tunnel with HTTP/2 runner..."
    pm2 delete dsvv-tunnel > /dev/null 2>&1 || true
    pm2 start "$RUNNER_SCRIPT" --name "dsvv-tunnel"
    pm2 save
    echo "Waiting for tunnel connections to establish..."
    sleep 8
fi

PM2_NAME="dsvv-tunnel"
FAIL_COUNT_FILE="/tmp/dsvv_tunnel_fail_count"

# 4. Helper to extract real tunnel URL (ignoring api.trycloudflare.com)
get_url() {
    local url=""
    url=$(pm2 logs "$PM2_NAME" --lines 100 --nostream 2>/dev/null | grep -a -oE 'https://[a-z0-9]+(-[a-z0-9]+)+\.trycloudflare\.com' | grep -v 'api\.trycloudflare\.com' | tail -n 1 | tr -d ' ' || true)
    if [ -z "$url" ] && [ -f "$HOME/.pm2/logs/${PM2_NAME}-error.log" ]; then
        url=$(grep -a -oE 'https://[a-z0-9]+(-[a-z0-9]+)+\.trycloudflare\.com' "$HOME/.pm2/logs/${PM2_NAME}-error.log" 2>/dev/null | grep -v 'api\.trycloudflare\.com' | tail -n 1 | tr -d ' ' || true)
    fi
    if [ -z "$url" ] && [ -f "$HOME/.pm2/logs/${PM2_NAME}-out.log" ]; then
        url=$(grep -a -oE 'https://[a-z0-9]+(-[a-z0-9]+)+\.trycloudflare\.com' "$HOME/.pm2/logs/${PM2_NAME}-out.log" 2>/dev/null | grep -v 'api\.trycloudflare\.com' | tail -n 1 | tr -d ' ' || true)
    fi
    echo "$url"
}

is_tunnel_process_alive() {
    pm2 jlist 2>/dev/null | grep -q "\"name\":\"$PM2_NAME\".*\"status\":\"online\""
}

is_local_backend_alive() {
    local status
    status=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:5001/api/courses" --max-time 3 2>/dev/null || echo "000")
    [ "$status" = "200" ] || [ "$status" = "401" ] || [ "$status" = "404" ]
}

is_url_alive() {
    local test_url="$1"
    if [ -z "$test_url" ]; then return 1; fi
    local status
    status=$(curl -k -s -o /dev/null -w "%{http_code}" "$test_url/api/courses" --max-time 10 2>/dev/null || echo "000")
    [ "$status" = "200" ] || [ "$status" = "401" ] || [ "$status" = "404" ]
}

has_internet() {
    local status
    status=$(curl -s -o /dev/null -w "%{http_code}" "https://1.1.1.1/cdn-cgi/trace" --max-time 4 2>/dev/null || echo "000")
    [ "$status" = "200" ]
}

echo "Checking active trycloudflare.com URL for DSVV..."
NEW_URL=$(get_url)
NEED_RESTART=0

if [ -z "$NEW_URL" ] || ! is_tunnel_process_alive; then
    if has_internet; then
        NEED_RESTART=1
    else
        echo "[Notice] Internet offline; skipping tunnel restart until network recovers."
        exit 0
    fi
elif is_local_backend_alive && has_internet; then
    if is_url_alive "$NEW_URL"; then
        echo "0" > "$FAIL_COUNT_FILE"
    else
        FAILS=$(cat "$FAIL_COUNT_FILE" 2>/dev/null || echo "0")
        FAILS=$((FAILS + 1))
        echo "$FAILS" > "$FAIL_COUNT_FILE"
        echo "[Notice] Tunnel URL check failed ($FAILS/2): $NEW_URL"
        if [ "$FAILS" -ge 2 ]; then
            NEED_RESTART=1
        fi
    fi
fi

if [ "$NEED_RESTART" = "1" ]; then
    echo "Starting / Refreshing DSVV tunnel..."
    echo "0" > "$FAIL_COUNT_FILE"
    pm2 flush "$PM2_NAME" > /dev/null 2>&1 || true
    pm2 restart "$PM2_NAME" > /dev/null 2>&1 || true
    echo "Waiting for fresh tunnel connection to establish..."
    NEW_URL=""
    for i in {1..20}; do
        sleep 2
        NEW_URL=$(get_url)
        if [ -n "$NEW_URL" ]; then
            sleep 5
            break
        fi
    done
fi

if [ -z "$NEW_URL" ]; then
    echo ""
    echo "[ERROR] Could not obtain an active trycloudflare.com URL."
    pm2 list
    pm2 logs "$PM2_NAME" --lines 20 --nostream
    exit 1
fi

echo "[OK] Active Live DSVV Tunnel: $NEW_URL"

# Sync latest changes from remote before updating
git fetch origin main > /dev/null 2>&1 || true
git merge origin/main --ff-only > /dev/null 2>&1 || true

# 6. Read current URL in vercel.json
CURRENT_URL=$(grep -a -oE 'https://[a-zA-Z0-9.-]+\.trycloudflare\.com' vercel.json | head -n 1 || true)

if [ "$NEW_URL" == "$CURRENT_URL" ]; then
    echo "[OK] vercel.json is already up to date with: $NEW_URL"
    echo "No push required."
    exit 0
fi

echo "Updating vercel.json: $CURRENT_URL -> $NEW_URL"

# 7. Replace in vercel.json
sed -i -E "s|https://[a-zA-Z0-9.-]+\.trycloudflare\.com|$NEW_URL|g" vercel.json

# 8. Commit and push
git add vercel.json
git commit -m "chore: auto-sync dsvv tunnel url to $NEW_URL"

echo "Pushing changes to GitHub to trigger Vercel auto-deploy..."
git pull --rebase origin main > /dev/null 2>&1 || true
git push origin main

echo ""
echo "=========================================================="
echo " [SUCCESS] Pushed new DSVV URL to Vercel!"
echo " Vercel is now deploying your updated backend rewrite."
echo " Domain: https://www.devsanskritivishwavidyalaya.com/"
echo " Active Backend: $NEW_URL"
echo "=========================================================="
