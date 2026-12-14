<div align="center">

<img src="packages/frontend/public/logo.png" alt="Onda App Icon" width="150" height="150">

# Onda for Android & Google TV

### Native Media, Live IPTV & Server Streaming — Powered by Onda Engine

Stream your **AIOStreams** setup, **Jellyfin** libraries, and **M3U / Xtream Codes** live TV with a fast, remote-first interface built for **Android TV, Google TV, phones, and tablets**.

<br>

[![Latest Release](https://img.shields.io/github/v/release/RobertAidenSchofield/Onda-Android?include_prereleases&style=for-the-badge&logo=github&label=Download)](https://github.com/RobertAidenSchofield/Onda-Android/releases/tag/android)
[![Platforms](https://img.shields.io/badge/Android%20%C2%B7%20Android%20TV%20%C2%B7%20Google%20TV-1f1f2e?style=for-the-badge&logo=android&logoColor=3DDC84)](#download)
[![License](https://img.shields.io/badge/License-AGPL--3.0-blue?style=for-the-badge)](LICENSE)

<p>
  <a href="https://github.com/RobertAidenSchofield/Onda-Android/releases/tag/android"><strong>Download Latest APK</strong></a> ·
  <a href="#features">Features</a> ·
  <a href="#building-from-source">Build from Source</a> ·
  <a href="https://github.com/RobertAidenSchofield/Onda-Android/issues">Issues</a>
</p>

</div>

---

## Download

Grab the latest signed APK from the [**Android Release**](https://github.com/RobertAidenSchofield/Onda-Android/releases/tag/android) page:

| APK | Recommended For |
| --- | --- |
| **`app-arm64-v8a-release.apk`** | Most modern Android phones, tablets, Nvidia Shield, and 64-bit Google TV / Android TV boxes |
| **`app-armeabi-v7a-release.apk`** | 32-bit Android TV sticks & older devices (Chromecast with Google TV, Fire TV Stick) |
| **`app-x86_64-release.apk`** | Android emulators and x86_64 Chromebooks |

> [!TIP]
> **In-App Updates:** Onda checks [`update.json`](https://github.com/RobertAidenSchofield/Onda-Android/releases/download/android/update.json) automatically and prompts you to update directly inside the app whenever a new build is published.

---

## Features

- **Onda Engine (FFmpeg + Media3)**
  - Native FFmpeg-based playback engine with live stream resilience, standby reconnects, MPEG-TS clock-wrap handling, and hardware-accelerated Media3 rendering.
  - Selectable directly under **Settings → Player → Engine** (`Automatic`, `Onda Engine`, `ExoPlayer`, `mpv`), with seamless automatic fallback.
- **Live TV, EPG Guide & Multi-View**
  - Supports both **server Live TV** and built-in **M3U / M3U8 & Xtream Codes** playlists via a native Android HTTP fetcher (no CORS or mixed-content blocks, with automatic `.xml.gz` decompression).
  - Full **tvOS-style EPG Guide** with always-visible category rail, periodic guide refresh, and **Multi-View** right from the player.
  - TV remote ergonomics: Up/Down channel surfing, screen keep-awake during live playback, and clean D-pad focus.
- **Match Scores**
  - Built-in live sports scoreboards and upcoming fixtures across major leagues (Premier League, Champions League, NBA, NFL, NHL, MLB, UFC, F1, and more) with spoiler-free score hiding and direct channel matching.
- **Onda tvOS-Style Search**
  - Filter chips (`All`, `Movies`, `Shows`, `Live TV`), promoted **Top Result** hero card, and global **TMDB / Cinemeta discovery** so you can find titles not yet in your catalog and resolve their stream links in one click.
- **AIOStreams & Jellyfin Ready**
  - Connects to your AIOStreams instance or stock Jellyfin server with full support for profiles, watch progress, subtitles (`libass`), HDR/Dolby Vision, and audio passthrough.

> [!NOTE]
> Onda is a media player only. It ships with **no channels, streams, or media** of its own — bring your own servers, addons, or playlists.

---

## Building from Source

### Prerequisites
- Node.js 22+ & `pnpm`
- JDK 21 & Android SDK (with NDK & CMake)
- Rust toolchain + `cargo-ndk` (`aarch64-linux-android`, `armv7-linux-androideabi`, `x86_64-linux-android`)

### Build Steps

```bash
# 1. Install workspace dependencies
pnpm install

# 2. Build shared core and standalone web bundle
pnpm -F @aiostreams/core build
pnpm -F @aiostreams/web build:standalone

# 3. Build Android release APKs
cd packages/android
./gradlew :app:assembleRelease
```

Optional: create a gitignored `packages/web/.env.local` with `PUBLIC_TMDB_ACCESS_TOKEN=<token>` to enable TMDB global search discovery (falls back to Cinemeta when omitted).

---

## Upstream & License

Onda for Android is a fork of [**AIOStreams**](https://github.com/Viren070/AIOStreams) by Viren070, customized with Onda branding, Onda Engine, Live TV / EPG / Multi-View, Match Scores, and Onda Search.

Licensed under the [**GNU Affero General Public License v3.0 (AGPL-3.0)**](LICENSE).
