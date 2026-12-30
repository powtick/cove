#!/usr/bin/env bash
# Release attachment. The packager embeds the public key and deployment defaults.
set +x
set -euo pipefail
umask 077
fail() { printf 'cove: %s\n' "$*" >&2; exit 1; }

unset token
token=${COVE_GITHUB_TOKEN:-}
unset COVE_GITHUB_TOKEN
api=${COVE_RELEASE_API:-@RELEASE_API@}
repo=${COVE_RELEASE_REPOSITORY:-@RELEASE_REPOSITORY@}
public_key='@COVE_RELEASE_SPKI@'
port=@DEFAULT_PORT@
token_max_bytes=@TOKEN_MAX_BYTES@
check_wait_seconds=@CHECK_WAIT_SECONDS@
connect_timeout=15
max_time=300
bind=0.0.0.0
domain='' dir='' direct=false read_token=false
while (( $# )); do
  case "$1" in
    --direct) direct=true; shift; continue ;;
    --token) read_token=true; shift; continue ;;
    --domain) domain=${2:?missing domain} ;;
    --dir) dir=${2:?missing directory} ;;
    --port) port=${2:?missing port} ;;
    --bind) bind=${2:?missing IPv4 address} ;;
    *) fail 'Usage: bash install-hub.sh [--direct] [--token] [--domain NAME] [--dir PATH] [--port PORT] [--bind IPv4]' ;;
  esac
  shift 2
done
[[ $port =~ ^[1-9][0-9]{0,4}$ && $port -le 65535 && $bind =~ ^[0-9.]+$ ]] || fail 'Invalid listener'
[[ $api =~ ^https?://[^[:space:]]+$ && $repo =~ ^[A-Za-z0-9_-]+/[A-Za-z0-9_.-]+$ ]] || fail 'Invalid release source'
for cmd in jq curl openssl; do command -v "$cmd" >/dev/null || fail "Install $cmd first"; done
case $(uname -s) in
  Darwin) os=macos ;;
  Linux) os=linux ;;
  *) fail 'Use macOS or Linux' ;;
esac
case $(uname -m) in
  arm64|aarch64) arch=arm64; docker_arch=arm64 ;;
  amd64|x86_64) arch=x64; docker_arch=amd64 ;;
  *) fail 'Unsupported architecture' ;;
esac

if $direct; then
  dir=${dir:-"$HOME/.cove/hub"}
  target=$os-$arch
else
  docker compose version >/dev/null || fail 'Install Docker with Compose v2 first'
  dir=${dir:-"$HOME/.cove/hub-docker"}
  target=linux-$arch
fi
[[ $dir != / && $dir != "$HOME" && $dir != *$'\n'* ]] || fail 'Choose a dedicated directory'
mkdir -p "$dir"
cd "$dir"
dir=$(pwd -P)
[[ $dir != / && $dir != "$HOME" ]] || fail 'Choose a dedicated directory'
if $direct; then
  [[ ! -e compose.yaml ]] || fail 'This directory belongs to a Docker hub'
else
  [[ ! -e config.json ]] || fail 'This directory belongs to a direct hub'
fi
work=$(mktemp -d "$dir/.install-XXXXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT HUP TERM
if $read_token && [[ -z $token ]]; then
  if [[ -t 0 ]]; then printf 'Read-only GitHub token: ' >&2; fi
  IFS= read -r -s token || [[ -n $token ]] || fail 'Supply a token on stdin or in COVE_GITHUB_TOKEN'
  if [[ -t 0 ]]; then printf '\n' >&2; fi
  token=${token%$'\r'}
  [[ -n $token ]] || fail 'Expected a non-empty GitHub token'
fi
if [[ -n $token ]]; then
  [[ $token =~ ^[a-zA-Z0-9_.-]+$ && ${#token} -le $token_max_bytes ]] || fail 'Invalid token'
fi
if [[ -z $domain && ! -f setup.txt ]]; then
  IFS= read -r -p 'Domain name: ' domain </dev/tty || fail 'Supply --domain NAME'
  [[ -n $domain ]] || fail 'Missing domain'
fi

# First hop only. Never pass the bearer to curl on its command line or to a redirect.
fetch() {
  local url="$1" accept="$2" output="$3" location
  location=$(if [[ -n $token ]]; then printf 'Authorization: Bearer %s\n' "$token"; fi |
    curl -qfsS --connect-timeout "$connect_timeout" --max-time "$max_time" --header @- -H "Accept: $accept" \
      --output "$output" --write-out '%{redirect_url}' "$url")
  if [[ -n $location ]]; then
    curl -qfsSL --proto '=https' --proto-redir '=https' --connect-timeout "$connect_timeout" --max-time "$max_time" \
      --output "$output" "$location"
  fi
}

asset() {
  local id
  id=$(jq -er --arg name "$1" '.assets[] | select(.name == $name) | .id | numbers' "$work/release")
  [[ $id =~ ^[0-9]+$ ]] || fail "Missing asset $1"
  fetch "$base/assets/$id" application/octet-stream "$2"
}

digest() { openssl dgst -sha256 -r | awk '{print $1}'; }
verified_asset() {
  local expected size
  expected=$(jq -er --arg name "$1" '.files[$name].sha256' "$work/manifest")
  size=$(jq -er --arg name "$1" '.files[$name].size' "$work/manifest")
  asset "$1" "$2"
  [[ $(digest <"$2") == "$expected" && $(wc -c <"$2") -eq $size ]] || fail "Bad checksum or size for $1"
}

base="${api%/}/repos/$repo/releases"
load_release() {
  fetch "$base/$1" application/vnd.github+json "$work/release"
  asset manifest.json "$work/manifest"
  version=$(jq -er .version "$work/manifest")
  [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $(jq -er .tag_name "$work/release") == "v$version" ]] || fail 'Invalid release version'
}

install_runtime() {
  mkdir "$work/runtime"
  verified_asset "cove-$target" "$work/runtime/cove"
  verified_asset "cove-$target.sig" "$work/cove.sig"
  printf '%s\n' '-----BEGIN PUBLIC KEY-----' "$public_key" '-----END PUBLIC KEY-----' >"$work/key.pem"
  if openssl pkey -pubin -in "$work/key.pem" -noout >/dev/null 2>&1; then
    openssl pkeyutl -verify -pubin -inkey "$work/key.pem" -rawin -in "$work/runtime/cove" \
      -sigfile "$work/cove.sig" >/dev/null || fail 'Invalid release signature'
  else
    command -v ssh-keygen >/dev/null || fail 'Install OpenSSH with ssh-keygen -Y verify or OpenSSL 3'
    verified_asset "cove-$target.sshsig" "$work/cove.sshsig"
    printf '%s\n' 'cove ssh-ed25519 @COVE_SSH_KEY@' > "$work/allowed_signers"
    ssh-keygen -Y verify -f "$work/allowed_signers" -I cove -n '@COVE_SSH_NAMESPACE@' \
      -s "$work/cove.sshsig" < "$work/runtime/cove" >/dev/null || fail 'Invalid OpenSSH release signature'
  fi
  chmod 755 "$work/runtime/cove"
  verified_asset THIRD_PARTY_NOTICES.md "$work/runtime/THIRD_PARTY_NOTICES.md"
  if ! $direct; then
    verified_asset Dockerfile.hub "$work/runtime/Dockerfile.hub"
    mv "$work/runtime/cove" "$work/runtime/cove-$docker_arch"
  fi
  mkdir -p runtime
  mv "$work/runtime/"* runtime/
}

# Keep the original signed fallback on re-runs. The hub launcher owns data/bin and its rollback copy.
if $direct && [[ ! -x runtime/cove ]]; then
  load_release latest
  install_runtime
fi
instance=$(printf '%s' "$dir" | digest | cut -c1-12)
user=$(id -un)
write_config() {
  local file=$1 database=
  [[ ! -e $file ]] || return 0
  if $direct; then database=${COVE_DATABASE_URL:?Set COVE_DATABASE_URL to an existing PostgreSQL 18 database}; fi
  printf '%s' "$database" | jq -Rs --arg repo "$repo" --arg api "${COVE_HUB_RELEASE_API:-$api}" --arg bind "$bind" \
    --arg port "$port" --argjson direct "$direct" '
    { release:{repository:$repo, api_url:$api} } +
    if $direct then {database_url:.,listen:($bind+":"+$port)}
    elif $bind != "0.0.0.0" then {addrs:[($bind+":"+$port)]}
    else {} end' > "$work/config.json"
  mv "$work/config.json" "$file"
}

ensure_image() {
  local image=$1
  # Only reuse the cached launcher on a repeat installation.
  if [[ ! -e $work/manifest ]] && docker image inspect "$image" >/dev/null 2>&1; then return; fi
  if docker pull --platform "linux/$docker_arch" "$image" >"$work/pull.log" 2>&1; then return; fi

  printf 'Could not pull %s. Building from signed release assets.\n' "$image" >&2
  if [[ ! -f runtime/Dockerfile.hub || ! -f runtime/THIRD_PARTY_NOTICES.md || ! -x runtime/cove-$docker_arch ]]; then
    if [[ ! -e $work/manifest ]]; then load_release "tags/v${image##*:}"; fi
    [[ $version == "${image##*:}" ]] || fail 'Unexpected fallback release'
    install_runtime
  fi
  docker build --platform "linux/$docker_arch" --tag "$image" -f runtime/Dockerfile.hub runtime >"$work/build.log" 2>&1 ||
    { cat "$work/build.log" >&2; fail 'Image build failed'; }
}

start_docker() {
  local owner image volume
  if [[ ! -e compose.yaml ]]; then
    [[ ! -e setup.txt && ! -e data && ! -e postgres ]] || fail 'Restore the original compose.yaml before starting an existing hub'
    load_release latest
  fi
  if [[ ! -e .env ]]; then
    [[ ! -e compose.yaml ]] || fail 'Restore the original .env for the existing database'
    printf 'POSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 32)" >"$work/env"
    mv "$work/env" .env
  fi
  unset POSTGRES_PASSWORD
  if [[ ! -e compose.yaml ]]; then
    owner=$(printf '%s' "${repo%%/*}" | tr '[:upper:]' '[:lower:]')
    image="ghcr.io/$owner/cove-hub:$version"
    cat >"$work/compose" <<COMPOSE
name: cove-hub-$instance
services:
  database:
    image: postgres:18
    restart: unless-stopped
    environment:
      POSTGRES_DB: cove
      POSTGRES_USER: cove
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD:?}
    volumes:
      - postgres:/var/lib/postgresql
    healthcheck:
      test: ["CMD", "pg_isready", "-U", "cove"]
      interval: 2s
      timeout: 5s
      retries: 30
  hub:
    image: $image
    pull_policy: never
    restart: unless-stopped
    depends_on:
      database:
        condition: service_healthy
    environment:
      COVE_DATABASE_URL: postgres://cove:\${POSTGRES_PASSWORD:?}@database:5432/cove
      COVE_HUB_LISTEN: 0.0.0.0:$port
    ports:
      - "$bind:$port:$port"
    volumes:
      - data:/data
    # The Hub image inherits a PostgreSQL volume but only needs the client tools.
    tmpfs:
      - /var/lib/postgresql
volumes:
  data: {}
  postgres: {}
COMPOSE
    mv "$work/compose" compose.yaml
  else
    # Rebuild the original launcher even if a newer release has since appeared.
    docker compose -f compose.yaml config --format json >"$work/model"
    image=$(jq -r '.services.hub.image // empty' "$work/model")
    if [[ -e setup.txt ]]; then
      # Compose would silently create empty replacements. Legacy bind mounts have no volume names.
      jq -r '.volumes[]?.name // empty' "$work/model" >"$work/volumes"
      while IFS= read -r volume; do
        docker volume inspect "$volume" >/dev/null || fail "Restore missing volume $volume before starting the hub"
      done <"$work/volumes"
    fi
  fi
  if [[ -n $image ]]; then ensure_image "$image"; fi
  if [[ ! -e setup.txt ]]; then
    # Seed through the service mount, including retries after an interrupted first install.
    write_config "$work/seed.json"
    docker compose -f compose.yaml run --rm --no-deps -T --entrypoint sh hub -ec '
      umask 077
      if [ ! -e /data/config.json ]; then
        tmp=$(mktemp /data/.config-XXXXXXXX)
        cat >"$tmp"
        mv "$tmp" /data/config.json
      fi' <"$work/seed.json" >"$work/seed.log" 2>&1 ||
      { cat "$work/seed.log" >&2; fail 'Could not initialize the hub data volume'; }
  fi
  docker compose -f compose.yaml up -d >"$work/build.log" 2>&1 || { cat "$work/build.log" >&2; fail 'Compose failed'; }
}

xml() { printf '%s' "$1" | jq -Rs -r '@html'; }
launch_agent() {
  local label="com.cove.hub.$instance" gui file
  gui="gui/$(id -u)"
  mkdir -p "$HOME/Library/LaunchAgents"
  file="$HOME/Library/LaunchAgents/$label.plist"
  cat >"$work/agent" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>$label</string>
<key>ProgramArguments</key><array><string>$(xml "$dir/runtime/cove")</string>
<string>hub</string><string>run</string><string>--data</string><string>$(xml "$dir")</string></array>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>$(xml "$PATH")</string></dict>
<key>StandardOutPath</key><string>$(xml "$dir/hub.log")</string>
<key>StandardErrorPath</key><string>$(xml "$dir/hub.log")</string>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
</dict></plist>
PLIST
  plutil -lint "$work/agent" >/dev/null
  mv "$work/agent" "$file"
  launchctl enable "$gui/$label"
  launchctl print "$gui/$label" >/dev/null 2>&1 || launchctl bootstrap "$gui" "$file"
}

unit_string() { printf '%s' "$1" | jq -Rs -r '@json' | sed 's/%/%%/g'; }
systemd_service() {
  local unit="cove-hub-$instance.service" units="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
  mkdir -p "$units"
  cat >"$work/service" <<UNIT
[Unit]
Description=Cove hub
[Service]
ExecStart=:$(unit_string "$dir/runtime/cove") hub run --data $(unit_string "$dir")
Environment=$(unit_string "PATH=$PATH")
Restart=on-failure
[Install]
WantedBy=default.target
UNIT
  mv "$work/service" "$units/$unit"
  loginctl enable-linger "$user"
  systemctl --user daemon-reload
  systemctl --user enable --now "$unit" --quiet
}

hub() {
  if $direct; then
    "$dir/runtime/cove" hub "$@" --data "$dir"
  else
    docker compose -f compose.yaml exec -T hub cove hub "$@"
  fi
}
if $direct; then
  write_config config.json
  unset COVE_DATABASE_URL
  if [[ $os == macos ]]; then launch_agent; else systemd_service; fi
  pair="$(printf '%q' "$dir/runtime/cove") hub pair --data $(printf '%q' "$dir")"
else
  start_docker
  pair="docker compose -f $(printf '%q' "$dir/compose.yaml") exec hub cove hub pair"
fi

deadline=$((SECONDS+check_wait_seconds))
until hub status --json >"$work/status" 2>/dev/null; do
  (( SECONDS < deadline )) || fail 'Hub did not start. Check the service logs.'
  sleep 1
done
if [[ -n $token ]]; then
  printf '%s\n' "$token" | hub release-token >/dev/null
  unset token
fi
while hub status --json >"$work/status"; do
  jq -e '.release.checking' "$work/status" >/dev/null || break
  (( SECONDS < deadline )) || fail 'Timed out checking the release cache'
  sleep 1
done
jq -e '.release.checking == false and (.release.check_error == null)' "$work/status" >/dev/null || fail 'Check the release source. For a private repository re-run with --token.'
if ! jq -e '.setup_done' "$work/status" >/dev/null; then
  [[ -n $domain && ! -e setup.txt ]] || fail 'Existing setup file or missing domain. Check this directory.'
  # Keep the first setup output even if the process is interrupted immediately after initialization.
  # A refused setup (a domain name that is too long) printed nothing to keep; its empty file would block the next run.
  (set -C; hub setup --domain "$domain" >setup.txt) || { [[ -s setup.txt ]] || rm -f setup.txt; exit 1; }
  if $direct; then
    jq -r '"Install node: curl -fsSk --pinnedpubkey "+("sha256//"+.fingerprint|@sh)+" "+("https://"+.local_addr+"/install.sh"|@sh)+" | sh"' "$work/status" >>setup.txt
  fi
fi
printf 'Keep %s/setup.txt private. Use its command and join code to install the node on this host.\n' "$dir"
printf 'Then get a pairing link with %s\n' "$pair"
