# Contributing to Nyxorix (Online Music Player v0.0.1)

Contributions, ideas, plugins, themes, and bug fixes are welcome!

## Getting Started
1. Fork the repository and clone your fork.
2. Copy `.env.example` to `.env.local` and add your own Supabase project URL & publishable key (or run directly in Guest mode without keys).
3. Run `npm install` and `npm run dev` to start the Web Player locally.
4. For the native Windows/Android desktop app, install Rust + Tauri prerequisites and run `npm run tauri dev`.

## Opening a Pull Request
- Keep secrets, `.env` files, and API keys out of commits.
- Run `npx tsc --noEmit` and `.\scripts\test-rust.ps1` before opening your PR.
