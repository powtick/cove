#!/usr/bin/env bash
# The hc (herdr-core) check both deploy install scripts source: install hc when missing, offer `hc update`
# when it is older than Cove needs, and never block installing cove. Uses the caller's `say` and `HOME_DIR`.

HC_MIN_VERSION="0.1.23"

# hc (herdr-core) holds the agent terminals; without a new enough one the node starts no sessions.
version_at_least() {
  va="$1"; vb="$2"
  while [ -n "$va" ] || [ -n "$vb" ]; do
    a="${va%%.*}"; case "$va" in *.*) va="${va#*.}" ;; *) va="" ;; esac
    b="${vb%%.*}"; case "$vb" in *.*) vb="${vb#*.}" ;; *) vb="" ;; esac
    a="${a%%[!0-9]*}"; b="${b%%[!0-9]*}"
    [ -n "$a" ] || a=0; [ -n "$b" ] || b=0
    if [ "$a" -gt "$b" ]; then return 0; fi
    if [ "$a" -lt "$b" ]; then return 1; fi
  done
  return 0
}

hc_binary() {
  if command -v hc >/dev/null 2>&1; then command -v hc; return 0; fi
  if [ -x "$HOME_DIR/.local/bin/hc" ]; then printf '%s\n' "$HOME_DIR/.local/bin/hc"; return 0; fi
  return 1
}

check_hc() {
  if ! hc_binary >/dev/null 2>&1; then
    say "hc (herdr-core) is not installed; installing it with https://releases.herdr.dev/core/install.sh"
    if ! curl -fsSL https://releases.herdr.dev/core/install.sh | sh; then
      say "could not install hc; cove is installed, but it starts no sessions until hc $HC_MIN_VERSION or newer is installed"
      return 0
    fi
  fi
  hc_path="$(hc_binary)" || {
    say "hc was not found after installing; cove is installed, but it starts no sessions until hc $HC_MIN_VERSION or newer is on PATH"
    return 0
  }
  hc_version="$("$hc_path" --version 2>/dev/null | head -n 1 | sed 's/^[^0-9]*//')"
  if version_at_least "$hc_version" "$HC_MIN_VERSION"; then
    return 0
  fi
  say "hc ${hc_version:-(unknown version)} is older than $HC_MIN_VERSION, which Cove needs"
  answer=""
  if ( : < /dev/tty ) 2>/dev/null; then
    printf "cove: run 'hc update' now? [y/N] " > /dev/tty
    IFS= read -r answer < /dev/tty || answer=""
  fi
  case "$answer" in
    y|Y|yes|YES) "$hc_path" update || say "hc update failed; the node starts no sessions until hc is $HC_MIN_VERSION or newer" ;;
    *) say "not updating hc; the node starts no sessions until hc $HC_MIN_VERSION or newer (run 'hc update')" ;;
  esac
}

check_hc
