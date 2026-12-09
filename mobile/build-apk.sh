#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
IMAGE_NAME="${TUNLINK_ANDROID_BUILDER_IMAGE:-tunlink-android-builder:latest}"

VERSION_CODE="${1:-203}"
VERSION_NAME="${2:-0.8.0-rust}"

ADB_BIN="$(command -v adb || true)"
if [[ -z "$ADB_BIN" && -x "$HOME/.local/android-tools/platform-tools/adb" ]]; then
  ADB_BIN="$HOME/.local/android-tools/platform-tools/adb"
fi

# If a single device is connected and already has a higher versionCode, bump automatically.
if [[ -n "$ADB_BIN" ]]; then
  ONLINE_SERIAL="$("$ADB_BIN" devices | awk 'NR>1 && $2=="device"{print $1; exit}' || true)"
  if [[ -n "$ONLINE_SERIAL" ]]; then
    EXISTING_VC="$("$ADB_BIN" -s "$ONLINE_SERIAL" shell dumpsys package com.tunlink.agent 2>/dev/null | grep -oE 'versionCode=[0-9]+' | head -n1 | cut -d= -f2 || true)"
    if [[ -n "$EXISTING_VC" && "$EXISTING_VC" -ge "$VERSION_CODE" ]]; then
      VERSION_CODE=$((EXISTING_VC + 1))
      echo "Detected existing com.tunlink.agent versionCode=$EXISTING_VC on $ONLINE_SERIAL -> bumping to $VERSION_CODE"
    fi
  fi
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "ERROR: docker is required to build TunLink Android APK on this host." >&2
  exit 1
fi

if ! docker image inspect "$IMAGE_NAME" >/dev/null 2>&1; then
  echo "=== Building Docker image $IMAGE_NAME (first-time Android/Rust toolchain setup) ==="
  docker build -t "$IMAGE_NAME" - <<'EOF'
FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive \
    JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64 \
    RUSTUP_HOME=/opt/rustup \
    CARGO_HOME=/opt/cargo \
    ANDROID_HOME=/opt/android-sdk \
    ANDROID_SDK_ROOT=/opt/android-sdk \
    ANDROID_NDK_HOME=/opt/android-sdk/ndk/26.3.11579264
ENV PATH="/opt/cargo/bin:/opt/gradle-8.7/bin:/opt/android-sdk/cmdline-tools/latest/bin:/opt/android-sdk/platform-tools:${PATH}"

RUN apt-get update && apt-get install -y --no-install-recommends \
      curl ca-certificates unzip git build-essential pkg-config openjdk-17-jdk-headless \
    && rm -rf /var/lib/apt/lists/*

RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \
      | sh -s -- -y --default-toolchain stable --profile minimal \
    && rustup target add aarch64-linux-android armv7-linux-androideabi \
    && cargo install cargo-ndk --locked

RUN mkdir -p /opt/android-sdk/cmdline-tools \
    && curl -fsSL -o /tmp/cmdline-tools.zip https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip \
    && unzip -q /tmp/cmdline-tools.zip -d /opt/android-sdk/cmdline-tools \
    && mv /opt/android-sdk/cmdline-tools/cmdline-tools /opt/android-sdk/cmdline-tools/latest \
    && rm -f /tmp/cmdline-tools.zip \
    && yes | sdkmanager --sdk_root=/opt/android-sdk --licenses >/dev/null || true \
    && sdkmanager --sdk_root=/opt/android-sdk "platforms;android-34" "build-tools;34.0.0" "ndk;26.3.11579264"

RUN curl -fsSL -o /tmp/gradle.zip https://services.gradle.org/distributions/gradle-8.7-bin.zip \
    && unzip -q /tmp/gradle.zip -d /opt \
    && rm -f /tmp/gradle.zip

WORKDIR /work
EOF
fi

HOST_UID="$(id -u)"
HOST_GID="$(id -g)"

echo "=== Building TunLink Android APK (v${VERSION_NAME}, code=${VERSION_CODE}) ==="
docker run --rm \
  -v "$REPO_ROOT:/work" \
  -v "tunlink-gradle-cache:/root/.gradle" \
  -e "HOST_UID=$HOST_UID" \
  -e "HOST_GID=$HOST_GID" \
  -e "VERSION_CODE=$VERSION_CODE" \
  -e "VERSION_NAME=$VERSION_NAME" \
  "$IMAGE_NAME" \
  bash -lc '
    set -euo pipefail
    trap '\''chown -R "${HOST_UID}:${HOST_GID}" /work/data/tunlink-android.jks /work/mobile/dist /work/mobile/rust/target /work/mobile/android/app/src/main/jniLibs /work/mobile/android/build /work/mobile/android/app/build /work/mobile/android/.gradle 2>/dev/null || true'\'' EXIT

    mkdir -p /work/data
    KEYSTORE_PATH="/work/data/tunlink-android.jks"
    if [ ! -f "$KEYSTORE_PATH" ]; then
      echo "=== Generating persistent TunLink Android keystore at $KEYSTORE_PATH ==="
      keytool -genkeypair -noprompt \
        -keystore "$KEYSTORE_PATH" \
        -alias tunlink \
        -keyalg RSA \
        -keysize 2048 \
        -validity 10000 \
        -storepass tunlink123 \
        -keypass tunlink123 \
        -dname "CN=TunLink,OU=Swarm,O=TunLink,C=VN"
    fi

    export TUNLINK_KEYSTORE_PATH="$KEYSTORE_PATH"
    export TUNLINK_KEYSTORE_PASS="tunlink123"
    export TUNLINK_KEY_ALIAS="tunlink"
    export TUNLINK_KEY_PASS="tunlink123"

    echo "=== 1/2 Building Rust Native Core (arm64-v8a + armeabi-v7a) ==="
    cd /work/mobile/rust
    cargo ndk -t arm64-v8a -t armeabi-v7a --platform 24 -o ../android/app/src/main/jniLibs build --release

    echo "=== 2/2 Packaging Signed Android Release APK (Gradle) ==="
    cd /work/mobile/android
    gradle assembleRelease --no-daemon \
      -PtunlinkVersionCode="${VERSION_CODE}" \
      -PtunlinkVersionName="${VERSION_NAME}"

    mkdir -p /work/mobile/dist
    cp -f app/build/outputs/apk/release/app-release.apk /work/mobile/dist/tunlink-agent.apk

    SHA256="$(sha256sum /work/mobile/dist/tunlink-agent.apk | awk "{print \$1}")"
    SIZE_BYTES="$(stat -c%s /work/mobile/dist/tunlink-agent.apk)"
    BUILT_AT="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"

    cat > /work/mobile/dist/version.json <<JSON
{
  "versionCode": ${VERSION_CODE},
  "versionName": "${VERSION_NAME}",
  "sha256": "${SHA256}",
  "sizeBytes": ${SIZE_BYTES},
  "builtAt": "${BUILT_AT}"
}
JSON

    echo "✅ Build complete: /work/mobile/dist/tunlink-agent.apk (v${VERSION_NAME}, code=${VERSION_CODE}, sha256=${SHA256:0:12}...)"
  '
