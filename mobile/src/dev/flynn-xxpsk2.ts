// Test data, debug builds only (src/dev/CryptoCheck.tsx): the 4 public Noise_XXpsk2_25519_AESGCM_SHA256 vectors of
// flynn/noise (BSD-3-Clause, tests/fixtures/noise/LICENSE-flynn-noise.txt), copied from tests/fixtures/noise/flynn-vectors.txt
// (the entries at lines 2579, 2663, 2750 and 2839). mobile/tests/link.test.ts checks this copy against that file. Never in a release
// bundle (scripts/check-release.mjs).

export interface FlynnVector {
  handshake: string;
  prologue: string;
  initStatic: string;
  respStatic: string;
  initEphemeral: string;
  respEphemeral: string;
  psk: string;
  messages: { payload: string; ciphertext: string }[];
}

export const FLYNN_XXPSK2: FlynnVector[] = [
  {
    "handshake": "Noise_XXpsk2_25519_AESGCM_SHA256",
    "prologue": "",
    "initStatic": "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
    "respStatic": "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20",
    "initEphemeral": "202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f",
    "respEphemeral": "4142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f60",
    "psk": "2176657279736563726574766572797365637265747665727973656372657421",
    "messages": [
      {
        "payload": "",
        "ciphertext": "358072d6365880d1aeea329adf9121383851ed21a28e3b75e965d0d2cd1662544cff7d0c96d894314bd03f327cbac98f"
      },
      {
        "payload": "",
        "ciphertext": "64b101b1d0be5a8704bd078f9895001fc03e8e9f9522f188dd128d9846d48466bc9f39c99cf603e2db23dbe9ce2adec44a572047d4a1d3f8c0df894e11f5bd7fa2fdaa0856557bcc2c4276a81ce70f63fa33069acf2dc7b13f505aa0cfda1372"
      },
      {
        "payload": "",
        "ciphertext": "b58fc4f341feab3fe253ee6489ad653afe49fcc6eea1f18a892b1a8febc146eed9bacb291dfc7a05015e8a9ff6c4aea6f5090a8fe040a0628bf348f670144762"
      },
      {
        "payload": "79656c6c6f777375626d6172696e65",
        "ciphertext": "fc4829fa5f449a9aca1577156e58691997a90a5a55b7aa6401257535595eb9"
      },
      {
        "payload": "7375626d6172696e6579656c6c6f77",
        "ciphertext": "b069da251403dba1f073a2fea640f5a8cc91d1f012a01c1fa87435a8492030"
      }
    ]
  },
  {
    "handshake": "Noise_XXpsk2_25519_AESGCM_SHA256",
    "prologue": "",
    "initStatic": "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
    "respStatic": "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20",
    "initEphemeral": "202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f",
    "respEphemeral": "4142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f60",
    "psk": "2176657279736563726574766572797365637265747665727973656372657421",
    "messages": [
      {
        "payload": "746573745f6d73675f30",
        "ciphertext": "358072d6365880d1aeea329adf9121383851ed21a28e3b75e965d0d2cd16625444c72fdfcc26b692b2435ad02e6c7f0c07226d2edd62204fbe9c"
      },
      {
        "payload": "746573745f6d73675f31",
        "ciphertext": "64b101b1d0be5a8704bd078f9895001fc03e8e9f9522f188dd128d9846d48466bc9f39c99cf603e2db23dbe9ce2adec44a572047d4a1d3f8c0df894e11f5bd7f45cdfbefb68a646406aebe4c1987a2686d93f50fbd193f60379e3691036e92cb41993381816ab66d1ea3"
      },
      {
        "payload": "746573745f6d73675f32",
        "ciphertext": "b58fc4f341feab3fe253ee6489ad653afe49fcc6eea1f18a892b1a8febc146ee526267e460783c68aefd8a71354f3919ae4d3c4c228a97bbbbef8021883cd1832050c4b17c7b02155569"
      },
      {
        "payload": "79656c6c6f777375626d6172696e65",
        "ciphertext": "fc4829fa5f449a9aca1577156e58691997a90a5a55b7aa6401257535595eb9"
      },
      {
        "payload": "7375626d6172696e6579656c6c6f77",
        "ciphertext": "b069da251403dba1f073a2fea640f5a8cc91d1f012a01c1fa87435a8492030"
      }
    ]
  },
  {
    "handshake": "Noise_XXpsk2_25519_AESGCM_SHA256",
    "prologue": "6e6f74736563726574",
    "initStatic": "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
    "respStatic": "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20",
    "initEphemeral": "202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f",
    "respEphemeral": "4142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f60",
    "psk": "2176657279736563726574766572797365637265747665727973656372657421",
    "messages": [
      {
        "payload": "",
        "ciphertext": "358072d6365880d1aeea329adf9121383851ed21a28e3b75e965d0d2cd166254bdfc6a80d9f928922f8dd436a4005e3c"
      },
      {
        "payload": "",
        "ciphertext": "64b101b1d0be5a8704bd078f9895001fc03e8e9f9522f188dd128d9846d48466bc9f39c99cf603e2db23dbe9ce2adec44a572047d4a1d3f8c0df894e11f5bd7f29af04d33962ddd8a7c6a4c775f29008ef90fbab2ec1b7782668304fcd060294"
      },
      {
        "payload": "",
        "ciphertext": "b58fc4f341feab3fe253ee6489ad653afe49fcc6eea1f18a892b1a8febc146ee0decb17e6bf529ac042e8ec4b2226614d28c6c9477b1f2d0bdbee3b53eaaac81"
      },
      {
        "payload": "79656c6c6f777375626d6172696e65",
        "ciphertext": "fc4829fa5f449a9aca1577156e58691997a90a5a55b7aa6401257535595eb9"
      },
      {
        "payload": "7375626d6172696e6579656c6c6f77",
        "ciphertext": "b069da251403dba1f073a2fea640f5a8cc91d1f012a01c1fa87435a8492030"
      }
    ]
  },
  {
    "handshake": "Noise_XXpsk2_25519_AESGCM_SHA256",
    "prologue": "6e6f74736563726574",
    "initStatic": "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
    "respStatic": "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20",
    "initEphemeral": "202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f",
    "respEphemeral": "4142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f60",
    "psk": "2176657279736563726574766572797365637265747665727973656372657421",
    "messages": [
      {
        "payload": "746573745f6d73675f30",
        "ciphertext": "358072d6365880d1aeea329adf9121383851ed21a28e3b75e965d0d2cd16625444c72fdfcc26b692b243fd1e0d69cd5735b9af404ae7ddc7f15e"
      },
      {
        "payload": "746573745f6d73675f31",
        "ciphertext": "64b101b1d0be5a8704bd078f9895001fc03e8e9f9522f188dd128d9846d48466bc9f39c99cf603e2db23dbe9ce2adec44a572047d4a1d3f8c0df894e11f5bd7f9ed5a62a0d63ccfc5b60d1420eb1d4ac6d93f50fbd193f60379e2140cdb6860d1460b007be5c8064da95"
      },
      {
        "payload": "746573745f6d73675f32",
        "ciphertext": "b58fc4f341feab3fe253ee6489ad653afe49fcc6eea1f18a892b1a8febc146ee309032b5b433c34b4982844c2cc0e449ae4d3c4c228a97bbbbef52a9e44f4a52de079ba231a6b68a45c9"
      },
      {
        "payload": "79656c6c6f777375626d6172696e65",
        "ciphertext": "fc4829fa5f449a9aca1577156e58691997a90a5a55b7aa6401257535595eb9"
      },
      {
        "payload": "7375626d6172696e6579656c6c6f77",
        "ciphertext": "b069da251403dba1f073a2fea640f5a8cc91d1f012a01c1fa87435a8492030"
      }
    ]
  }
];
