# CLAUDE.md - rules for this repo

Project: **Heads Up**, a safety layer for AI agent payments on Stellar.
Hackathon: Stellar Hacks: Full Orbit. Hard deadline 29 Dec 2026, 21:00 Lagos (UTC+1). Aim to submit by midday.
Read `docs/SPEC.md` before writing code. It wins over your assumptions. If it is wrong, say so, then fix the spec and code together.

## Priorities (this is how judges score)
1. Working product 30: it must build and run from a clean clone.
2. Innovation 25: the automatic, contract-witnessed alarm. Escrow alone is not new.
3. Market fit 25. 4. Code quality 20.
Anything a judge cannot confirm counts as not done.

## Hard rules
- Never invent transaction hashes, contract IDs, test counts, benchmarks or users. Copy them from real output.
- Label anything simulated or mocked, in the UI and in the README.
- Testnet only. Never commit secret keys, seed phrases, API keys or `.env`.
- An LLM never decides a verdict or moves money past a contract limit. It may only choose what to buy and explain results.
- No admin key, moderator or upgrade path in `escrow` or `alarm`.
- Do not claim x402 compatibility. We use a "402-style" quote. Say exactly that.
- Never write "scammer" in contract or API names. Use `strike`, `level`, `refused`. The demo script may use the word for our own test seller.
- Do not use any employer code, data or names.

## Versions (from the hackathon Resources tab)
soroban-sdk 30.0.0, Stellar CLI 30.0.1 or newer 30.x, @stellar/stellar-sdk 17.4.0, Node 22.12+, Rust 1.91+, target `wasm32v1-none`.
Check https://developers.stellar.org/llms.txt when unsure about an API. Do not guess Soroban APIs from memory.

## This laptop
Windows with WSL, about 8 GB RAM, little free disk, has crashed from low memory.
- `export CARGO_BUILD_JOBS=2`. One cargo command at a time. No parallel agents running builds.
- Do not start Docker or a local Stellar network. Use `cargo test` and public testnet.
- Do not `cargo install stellar-cli` (heavy build). Use the prebuilt installer.
- Keep the repo in the Linux home folder, not under /mnt/c.

## Working style
- One prompt from `docs/PROMPTS.md` at a time. Finish its acceptance checks, show real output, commit, stop.
- Tests with every contract change: happy path, each error, each auth failure.
- Small commits with honest messages. Never rewrite commit dates.
- `cargo fmt`, `cargo clippy -- -D warnings`, and `npm run typecheck` must pass before each commit.
