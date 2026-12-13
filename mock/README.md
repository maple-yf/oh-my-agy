# Mock Data (Development & Debugging Only)

This directory contains offline interactive prototypes and mock telemetry payloads strictly for **local development and UI debugging**.

- Production plugin runtime (`hooks/`, `sidecars/oh-my-agy/`) never loads or falls back to anything in `mock/`.
- Release bundles built by `scripts/package-release.mjs` exclude `mock/`.
