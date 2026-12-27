# Noise test vectors (tests only)

Public test vectors for the Noise Protocol Framework, used only by tests. They are never built into the desktop app or the APK.

| File | Source (pinned commit) | License | Bytes | SHA-256 |
|---|---|---|---|---|
| `flynn-vectors.txt` | https://raw.githubusercontent.com/flynn/noise/b4b8580455091a6198fe739ba1029f931ccb6e1d/vectors.txt | BSD-3-Clause (`LICENSE-flynn-noise.txt`) | 1951296 | `0b8a1305176c95952802b114baa4aa2a3d6e7c33fdf2035b60b8c92058a50d9c` |
| `cacophony.txt` | https://raw.githubusercontent.com/haskell-cryptography/cacophony/8ee9d41e34a1a596cfa3ab12aa4069ff87dc1247/vectors/cacophony.txt | Unlicense (`LICENSE-cacophony.txt`) | 1709817 | `3bde7c09a6f349ee11c825c50fcc02649f8f02a47c857a459206b357f9386cae` |

- `flynn-vectors.txt` is the only public file with the exact name `Noise_XXpsk2_25519_AESGCM_SHA256` (4 entries, from line 2579), in flynn's key=value format; it was made by flynn's own implementation.
- `cacophony.txt` (JSON) has `Noise_XX_25519_AESGCM_SHA256` and `Noise_XXpsk3_25519_AESGCM_SHA256`, used to check the AESGCM nonce and psk mixing against a second implementation.
- Downloaded 2026-12-18 with the user's consent.
