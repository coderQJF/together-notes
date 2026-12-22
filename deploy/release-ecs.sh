#!/usr/bin/env sh
set -eu

archive="${1:?release archive is required}"
release_id="${2:?release id is required}"
app_root="/opt/together-notes"
previous=""

printf '%s' "$release_id" | grep -Eq '^[0-9a-f]{7,40}$' || {
  echo "invalid release id" >&2
  exit 1
}
test -f "$archive"
test -f "$app_root/shared/server.env"

if [ -L "$app_root/current" ]; then
  previous="$(readlink -f "$app_root/current")"
  set -a
  . "$app_root/shared/server.env"
  set +a
  /opt/node-v24/bin/node "$previous/server/backup.mjs"
fi

install -d -m 755 "$app_root/releases"
release_dir="$(mktemp -d "$app_root/releases/$release_id.XXXXXXXX")"
chmod 755 "$release_dir"
tar -xzf "$archive" --no-same-owner -C "$release_dir"

# Freeze the classic channel before activation. A retry must not overwrite its own source.
updates="$release_dir/dist/build/h5/app-updates"
if [ -n "$previous" ]; then
  legacy="$previous/dist/build/h5/app-updates"
  install -d -m 755 "$updates"
  for name in latest.json __UNI__10E8CA8-0.11.3.wgt; do
    install -m 644 "$legacy/$name" "$updates/$name"
  done
  # 1.3.0 lacks the Zstandard decompressor. Never restore its withdrawn update.
  if [ -f "$legacy/vapor/android/latest.json" ] && [ ! -f "$updates/vapor/android/latest.json" ] &&
     ! grep -q '21c0ec9a3900d6dc9a5a98eed040e8db549ede8747e46fe0c2ca1cbb01e78b5c' "$legacy/vapor/android/latest.json"; then
    install -d -m 755 "$updates/vapor/android"
    cp -p "$legacy/vapor/android/"*.wgt "$legacy/vapor/android/latest.json" "$updates/vapor/android/"
  fi
fi

# Check local files before switching, then repeat through the local HTTPS listener.
verify_app_update() {
  /opt/node-v24/bin/node --input-type=module - "$release_dir/dist/build/h5" "$1" <<'CHECK_UPDATE'
import { existsSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

const [root, mode] = process.argv.slice(2)
const host = 'notes.coder-f-nowork.cn'
const get = path => mode === 'local' ? readFileSync(root + path) : execFileSync('curl', [
  '-fsS', '--max-time', '20', '--noproxy', '*', '--resolve', host + ':443:127.0.0.1',
  'https://' + host + path
], { maxBuffer: 64 * 1024 * 1024 })
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
for (const channel of ['/app-updates', '/app-updates/vapor/android']) {
  const path = channel + '/latest.json'
  if (!existsSync(root + path)) continue
  const manifest = readFileSync(root + path)
  assert(get(path).equals(manifest), 'Served app update metadata differs from the release')
  const update = JSON.parse(manifest)
  assert.equal(update.appId, '__UNI__10E8CA8')
  assert.match(update.sha256, /^[0-9a-f]{64}$/)
  if (channel === '/app-updates') {
    assert.equal(hash(manifest), '412b7851cc1f6c8a3074a0ed5a3cee570907458bee061fd958de35875990771c')
    assert.equal(update.resourceVersion, '0.11.3')
    assert.equal(update.wgtUrl, '/app-updates/__UNI__10E8CA8-0.11.3.wgt')
  } else {
    assert.match(update.resourceVersion, /^[1-9]\d*\.\d+\.\d+$/)
    assert.match(update.nativeMinVersion, /^[1-9]\d*\.\d+\.\d+$/)
    const [major, minor] = update.nativeMinVersion.split('.').map(Number)
    assert(major > 1 || minor >= 4, 'Older Android bases lack the WGT decompression module')
    assert(Number.isSafeInteger(update.compilerRuleVersion) && update.compilerRuleVersion > 0)
    assert.equal(update.wgtUrl, channel + '/' + update.appId + '-' + update.resourceVersion + '-' + update.sha256.slice(0, 12) + '.wgt')
  }
  const bytes = get(update.wgtUrl)
  assert.equal(bytes.length, update.size)
  assert.equal(hash(bytes), update.sha256)
  console.log('WGT verified', mode, update.wgtUrl, 'nativeMinVersion', update.nativeMinVersion)
}
CHECK_UPDATE
}
verify_app_update local

nginx_template="$release_dir/deploy/nginx-notes.conf"
nginx_body_limit="$(awk '/^[[:space:]]*client_max_body_size[[:space:]]+/ { value=$2; sub(/;$/, "", value); print value; exit }' "$nginx_template")"
printf '%s' "$nginx_body_limit" | grep -Eq '^[1-9][0-9]*[mM]$' || {
  echo "invalid Nginx upload limit" >&2
  exit 1
}
nginx_config="$(
  grep -Rsl 'server_name[[:space:]][^;]*notes\.coder-f-nowork\.cn' \
    /etc/nginx/sites-enabled /etc/nginx/conf.d 2>/dev/null | head -n 1
)"
test -n "$nginx_config" || {
  echo "active Together Notes Nginx config was not found" >&2
  exit 1
}
nginx_config="$(readlink -f "$nginx_config")"
test -f "$nginx_config"
nginx_backup="$(mktemp)"
cp -p "$nginx_config" "$nginx_backup"
if grep -Eq '^[[:space:]]*client_max_body_size[[:space:]]+[^;]+;' "$nginx_config"; then
  sed -i -E "s/^([[:space:]]*)client_max_body_size[[:space:]]+[^;]+;/\\1client_max_body_size $nginx_body_limit;/" "$nginx_config"
else
  sed -i "/server_name[[:space:]][^;]*notes\\.coder-f-nowork\\.cn/a\\    client_max_body_size $nginx_body_limit;" "$nginx_config"
fi
if ! nginx -t || ! systemctl reload nginx; then
  cp -p "$nginx_backup" "$nginx_config"
  nginx -t && systemctl reload nginx || true
  rm -f "$nginx_backup"
  echo "Nginx upload limit update failed; previous config restored" >&2
  exit 1
fi
rm -f "$nginx_backup"

ln -sfn "$release_dir" "$app_root/current.next"
mv -Tf "$app_root/current.next" "$app_root/current"

systemctl restart together-notes.service

for attempt in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:8787/api/health >/dev/null; then
    verify_app_update https || echo 'WARNING: app update verification failed; check HTTPS and package delivery' >&2
    rm -f "$archive"
    find "$app_root/releases" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %p\n' \
      | sort -nr | awk 'NR > 5 { sub(/^[^ ]+ /, ""); print }' \
      | while IFS= read -r old_release; do rm -rf "$old_release"; done
    echo "release $release_id is healthy"
    exit 0
  fi
  sleep 2
done

journalctl -u together-notes.service -n 100 --no-pager >&2 || true
if [ -n "$previous" ] && [ -d "$previous" ]; then
  ln -sfn "$previous" "$app_root/current.next"
  mv -Tf "$app_root/current.next" "$app_root/current"
  systemctl restart together-notes.service
  echo "release failed; rolled back to $previous" >&2
fi
exit 1
