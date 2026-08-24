# Analysis & Design — Secure Digital Document Transfer

**Source spec:** `doc.txt`
**Scope decision:** **local-machine academic project, not production.** Runs on one Windows machine (`localhost` frontend + backend + MySQL). No deployment, no hosting, no email, no HTTPS, no multi-machine networking. The single acceptance criterion is that the 15-step workflow in `doc.txt` executes end to end and every step is visible on screen.
**Verified environment:** Node v22.14.0 · npm 11.2.0 · MySQL 8.0.41 (Windows)

---

## 1. What the system is

A web application that moves a document from a sender to a receiver *the way a network actually would* — fragmented into packets, transmitted unreliably, reassembled at the far end — and proves on arrival that the document is (a) unmodified and (b) genuinely from the claimed sender.

Two independent guarantees, easy to confuse, so keep them separate in the report:

| Guarantee | Mechanism | Scope | Detects |
|---|---|---|---|
| **Packet integrity** | SHA-256 checksum per packet | one packet | corruption in transit |
| **Document integrity + authenticity + non-repudiation** | RSA-2048 signature over the whole-file SHA-256 | whole document | tampering, forged sender |

The per-packet checksum is a *network* control (like a TCP checksum). The signature is a *security* control. A demo where you corrupt one packet and a demo where you swap the whole file must produce visibly different failures — that contrast is the strongest thing you can show an evaluator.

---

## 2. Architecture

```
React + Tailwind (Vite)          Express (Node 22)              MySQL 8
┌──────────────────────┐   REST  ┌────────────────────────┐    ┌──────────────┐
│ Auth screens         │◄───────►│ /api/auth              │◄──►│ users        │
│ Upload + sign        │         │ /api/documents         │    │ documents    │
│ Transmission canvas  │◄─poll──►│ /api/transmissions     │    │ packets      │
│ Receiver inbox       │         │ /api/packets           │    │ transmission │
│ Verify result        │         │ /api/reports           │    │   _logs      │
│ Admin dashboard      │         └────────┬───────────────┘    └──────────────┘
└──────────────────────┘                  │
                                 ┌────────▼───────────────┐
                                 │ core/ (pure Node, no   │
                                 │ HTTP, unit-testable)   │
                                 │  crypto.js             │
                                 │  fragmenter.js         │
                                 │  simulator.js          │
                                 │  reassembler.js        │
                                 │  verifier.js           │
                                 └────────┬───────────────┘
                                          │
                                   uploads/ (Multer)
```

**Key structural decision:** the five files under `core/` contain the entire CNS content and have zero dependency on Express, MySQL, or React. They can be driven from a single CLI script and unit-tested before any UI exists. Build and demo them first — if the web layer runs out of time, the core still proves the syllabus concepts.

**Transport:** REST + client polling (500 ms) during transmission. Socket.IO is deferred — polling animates a 200-packet transfer perfectly well and removes a whole class of connection-state bugs.

---

## 3. Cryptographic design

### 3.1 Key generation (registration)

```js
crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding:  { type: 'spki',  format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
```

### 3.2 Private key at rest

The spec's `private_key_encrypted` column is only meaningful if the server cannot silently sign on the user's behalf. Design:

- At registration, derive `K = scrypt(password, random_salt, 32)`.
- Encrypt the PKCS#8 PEM with **AES-256-GCM**; store `salt : iv : authTag : ciphertext` (hex, colon-joined).
- At signing time the user re-enters their password (or the plaintext password captured at login is held in a short-lived server-side session — simpler, and acceptable for a demo if you state it).
- The server never persists `K` or the plaintext key.

This is what lets you claim **non-repudiation** honestly. If you store the key under a single server-wide `.env` secret, the admin could forge any signature and the claim collapses — note this trade-off explicitly in your report either way.

### 3.3 Signing and verification

The spec says "encrypt the hash with the private key." That is the textbook description; the implementation is `crypto.sign` / `crypto.verify`. Do not use `privateEncrypt`.

```js
// sender
const hash = crypto.createHash('sha256').update(fileBuffer).digest('hex');
const signature = crypto.sign('sha256', fileBuffer, {
  key: privateKeyPem,
  padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
  saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST,
}).toString('base64');

// receiver — over the REASSEMBLED bytes, never the stored original
const ok = crypto.verify('sha256', reassembledBuffer, { key: senderPublicKeyPem, ...samePadding },
                         Buffer.from(signature, 'base64'));
```

**RSA-PSS over PKCS#1 v1.5** — PSS is the modern recommendation and costs nothing extra. Mention the difference in the report; it reads as informed.

The signature travels as document metadata, *not* inside the packet payloads. Signing whole-file bytes and verifying reassembled bytes is what makes the verdict meaningful.

---

## 4. Packet format

Header fields per the spec, payload base64-encoded:

```
packet_number      1-based, position in the original ordering
sequence_number    identical to packet_number (kept as a separate column
                   because the spec lists both; document them as
                   "ordinal" vs "reassembly key")
source_user_id     sender
dest_user_id       receiver
payload_length     bytes BEFORE base64 encoding
payload_data       base64 chunk
checksum           SHA-256 of the RAW chunk bytes (not the base64 string)
timestamp          creation time
more_fragments     1 for every packet except the last  (mirrors IPv4 MF)
end_flag           1 only on the last packet
```

`more_fragments` and `end_flag` are logically redundant — that is fine and worth a line in the report, because it mirrors the real IPv4 MF flag where the receiver infers the end from `MF = 0`.

**Checksum the raw bytes, not the base64.** Base64 has multiple encodings for the same trailing bytes, and corrupting a base64 character can produce a decode error rather than a clean checksum mismatch — which muddies the demo.

### Size limits — the main engineering risk

At 1 KB packets a 50 MB file is **51,200 rows**, each carrying ~1.4 KB of base64 plus a 64-char checksum: roughly 75 MB of row data and an unusable animation.

**Resolution (stated assumption):** uploads are accepted up to 50 MB as the spec requires, but fragmentation and visualization apply to a configurable `MAX_FRAGMENT_BYTES`, default **2 MB**. Larger files are accepted, hashed, signed, and stored, but transfer in a single "bulk" pseudo-packet with a notice in the UI. Packet size is user-selectable at **512 B / 1 KB / 4 KB / 8 KB**.

Sweet spot for a live demo: a ~100 KB file at 1 KB packets = 100 packets — enough to look like a real transfer, few enough to render.

---

## 5. Network simulator

Per-transmission configuration, surfaced as sliders in the sender UI:

| Knob | Range | Effect |
|---|---|---|
| Loss rate | 0–30 % | packet is dropped, never delivered |
| Corruption rate | 0–20 % | one random payload byte flipped; checksum will fail |
| Duplication rate | 0–20 % | packet delivered twice |
| Reorder | on/off | random per-packet delay 0–800 ms |
| Base delay | 0–200 ms | per-packet transmission time |
| Retransmission | on/off, max 3 attempts | recovery for lost/corrupted packets |

Implemented as a `setTimeout` per packet — each packet's arrival is genuinely independent, so out-of-order delivery emerges naturally rather than being faked by shuffling an array. Every state change writes a `packets.packet_status` update and a log row, which is what feeds both the animation and Module 10's reports.

**Order matters:** corrupt *before* duplicating, so a duplicated corrupt packet stays corrupt in both copies.

### Retransmission — a gap in the spec

Module 8 only *detects* missing packets; recovery is listed under "additional features." Without it, a 10 % loss rate means every transfer fails and the tamper demo is indistinguishable from the loss demo. Implement a **go-back-N-style NACK loop**: after the transmit window drains, the receiver computes the missing/corrupt set and requests those sequence numbers; up to 3 rounds; then the transmission is marked `failed`. This gives you two clearly different failure demos:

- loss + retransmission ON → **recovers**, report shows N retransmitted
- tampering → **"Document Tampered"**, and no amount of retransmission fixes it

---

## 6. Reassembly and verdict

1. Collect delivered packets for the document.
2. **Discard duplicates** by `(document_id, sequence_number)`, keeping the first — but log the duplicate (the spec requires duplicate *detection*, so it must appear in the report, not be silently dropped).
3. Verify each packet checksum → mismatches are marked `corrupted` and treated as missing.
4. Check `1..total_packets` for completeness → any gap ⇒ status `incomplete`, request retransmission or fail.
5. Sort by `sequence_number`, concatenate raw chunks.
6. Re-hash the reassembled buffer (SHA-256) and `crypto.verify` against the sender's public key.

Verdict matrix — all four cases must be reachable in the demo:

| Packets complete? | Checksums OK? | Signature valid? | Verdict |
|---|---|---|---|
| yes | yes | yes | **Document Verified** ✅ |
| yes | yes | no | **Document Tampered** ❌ |
| yes | no (after retries) | — | **Corrupted in Transit** ⚠️ |
| no (after retries) | — | — | **Incomplete Transmission** ⚠️ |

A "tamper" button in the admin/dev panel that mutates one stored packet payload *after* transmission but *before* reassembly is the cleanest way to trigger row 2 on demand.

---

## 7. Database schema

The spec's tables need six additions to actually work. Corrections marked ★.

```sql
CREATE TABLE users (
  id                    INT AUTO_INCREMENT PRIMARY KEY,
  name                  VARCHAR(100)  NOT NULL,
  email                 VARCHAR(150)  NOT NULL UNIQUE,
  password_hash         VARCHAR(255)  NOT NULL,
  role                  ENUM('user','admin') NOT NULL DEFAULT 'user',   -- ★ 3 roles, no column
  public_key            TEXT          NOT NULL,
  private_key_encrypted TEXT          NOT NULL,   -- salt:iv:tag:ct (AES-256-GCM)
  created_at            TIMESTAMP     DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE documents (
  document_id       INT AUTO_INCREMENT PRIMARY KEY,
  sender_id         INT NOT NULL,
  receiver_id       INT NOT NULL,
  document_name     VARCHAR(255) NOT NULL,
  mime_type         VARCHAR(100),                 -- ★ needed for download
  file_size         BIGINT       NOT NULL,        -- ★
  stored_path       VARCHAR(500) NOT NULL,        -- ★ Multer disk path
  document_hash     CHAR(64)     NOT NULL,        -- SHA-256 hex
  digital_signature TEXT         NOT NULL,        -- base64 RSA-PSS
  packet_size       INT          NOT NULL,        -- ★
  total_packets     INT          NOT NULL,        -- ★
  status ENUM('pending','signed','transmitting','reassembled',
              'verified','tampered','incomplete','failed')             -- ★ was untyped
         NOT NULL DEFAULT 'pending',
  created_at        TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (sender_id)   REFERENCES users(id),
  FOREIGN KEY (receiver_id) REFERENCES users(id)
);

CREATE TABLE packets (
  packet_id       BIGINT AUTO_INCREMENT PRIMARY KEY,
  document_id     INT    NOT NULL,
  packet_number   INT    NOT NULL,
  sequence_number INT    NOT NULL,
  payload_length  INT    NOT NULL,
  packet_data     LONGTEXT NOT NULL,              -- base64; LONGTEXT not TEXT
  checksum        CHAR(64) NOT NULL,
  more_fragments  TINYINT(1) NOT NULL DEFAULT 1,  -- ★
  end_flag        TINYINT(1) NOT NULL DEFAULT 0,  -- ★
  packet_status ENUM('created','sent','in_transit','delivered','lost',
                     'corrupted','duplicate','retransmitted')          -- ★ was untyped
                NOT NULL DEFAULT 'created',
  attempt         TINYINT NOT NULL DEFAULT 1,     -- ★ retransmission round
  timestamp       TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (document_id) REFERENCES documents(document_id) ON DELETE CASCADE,
  INDEX idx_doc_seq (document_id, sequence_number)
);

CREATE TABLE transmission_logs (
  log_id                 INT AUTO_INCREMENT PRIMARY KEY,
  document_id            INT NOT NULL,
  sender_id              INT NOT NULL,
  receiver_id            INT NOT NULL,
  packets_sent           INT NOT NULL DEFAULT 0,
  packets_received       INT NOT NULL DEFAULT 0,
  packets_lost           INT NOT NULL DEFAULT 0,   -- ★ needed by Module 10
  packets_corrupted      INT NOT NULL DEFAULT 0,   -- ★
  packets_duplicated     INT NOT NULL DEFAULT 0,   -- ★
  packets_retransmitted  INT NOT NULL DEFAULT 0,   -- ★
  verification_status    VARCHAR(40),
  started_at             TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  completed_at           TIMESTAMP NULL,
  FOREIGN KEY (document_id) REFERENCES documents(document_id) ON DELETE CASCADE
);
```

Note there is no unique constraint on `(document_id, sequence_number)` — duplicates must be *storable* so they can be detected and reported. Dedup happens in the reassembler.

---

## 8. API surface

| Method | Route | Purpose |
|---|---|---|
| POST | `/api/auth/register` | bcrypt hash, RSA keygen, AES-wrap private key |
| POST | `/api/auth/login` | JWT (2 h) |
| GET | `/api/users/recipients` | list of users + public keys for the send form |
| POST | `/api/documents/upload` | Multer → SHA-256 → sign → `documents` row |
| POST | `/api/documents/:id/fragment` | build packets at chosen size |
| POST | `/api/documents/:id/transmit` | run simulator with the chosen knobs |
| GET | `/api/documents/:id/stream` | poll: per-packet status for the animation |
| POST | `/api/documents/:id/retransmit` | NACK round |
| POST | `/api/documents/:id/reassemble` | dedupe, checksum, order, merge |
| POST | `/api/documents/:id/verify` | re-hash + RSA verify → verdict |
| GET | `/api/documents/:id/download` | gated on `status = 'verified'` |
| GET | `/api/documents/inbox` · `/sent` | history |
| GET | `/api/reports/*` | transmission, verification, packet log, failed packets |
| GET | `/api/admin/*` | users, all logs, failed verifications |
| POST | `/api/dev/tamper/:documentId` | demo hook: mutate one delivered packet |

Auth middleware on everything except register/login; a `requireAdmin` guard on `/api/admin/*`.

---

## 9. Frontend screens

1. **Register / Login** — on register, show the generated public key fingerprint (makes keygen visible).
2. **Send** — file picker, recipient dropdown, packet-size selector, simulation sliders. After upload, show the SHA-256 and the base64 signature in monospace. *Showing the actual hex is worth more than any animation.*
3. **Transmission canvas** — the centrepiece. Sender node on the left, receiver on the right, packets as small squares crossing between them. Green = delivered, red = lost, amber = corrupted, blue = duplicate. Live counters. Packets visibly arrive out of order.
4. **Receiver inbox** — incoming documents, packet grid (which sequence numbers are present/missing), Reassemble button, then Verify.
5. **Verify result** — side-by-side original hash vs recomputed hash with the differing characters highlighted, signature check ✓/✗, big verdict banner, download button (enabled only when verified).
6. **Admin dashboard** — users, transmission logs, failed verifications, packet-loss statistics.

Tailwind throughout; no component library needed.

---

## 10. Build plan

| Phase | Deliverable | Est. |
|---|---|---|
| 1 | Repo scaffold, MySQL schema + seed, Express skeleton, config | 2 h |
| 2 | `core/crypto.js` + CLI test: keygen, sign, verify, tamper-detect | 3 h |
| 3 | `core/fragmenter.js` + `reassembler.js` + round-trip test | 3 h |
| 4 | `core/simulator.js`: loss/corrupt/duplicate/reorder/delay | 3 h |
| 5 | Auth API (bcrypt, JWT, key wrapping) | 3 h |
| 6 | Document API: upload → hash → sign → fragment → transmit → verify | 5 h |
| 7 | React scaffold, auth screens, send form | 4 h |
| 8 | **Transmission canvas animation** | 5 h |
| 9 | Receiver inbox, verify result, download | 4 h |
| 10 | Admin dashboard + 4 reports | 4 h |
| 11 | Retransmission loop | 2 h |
| 12 | Packet inspector (header + hex dump) — proves fragmentation is real | 1 h |
| 13 | Seed data, demo script, README, one-command local startup | 2 h |
| | **Total** | **~41 h** |

Nothing optional remains — Socket.IO, email and certificates are cut under the local-only scope (§11a).

Phases 2–4 are the entire syllabus content and depend on nothing else. They are demoable from a terminal after ~9 hours.

---

## 11. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| 50 MB × 1 KB packets = 51k rows | app unusable | `MAX_FRAGMENT_BYTES` cap, configurable packet size (§4) |
| Base64 in `TEXT` truncates | silent data loss | `LONGTEXT`; raise `max_allowed_packet` to 64 MB |
| Polling at 500 ms with 200 packets | UI jank | return only status deltas, not payloads |
| Password needed at signing time | UX friction | short-lived server session; documented trade-off (§3.2) |
| `privateEncrypt` misuse | wrong crypto in a crypto project | use `crypto.sign`/`verify` (§3.3) |
| Checksum over base64 not raw bytes | corruption demo fails oddly | checksum raw chunk (§4) |

---

## 11a. Local-only scope decisions

Because this runs on one machine for demonstration, the following are settled:

**Dropped entirely** — deployment, hosting, HTTPS/TLS, email notification, SMS/2FA, X.509 certificates, RFC-3161 timestamps, HSM key storage, real UDP sockets, multi-machine transmission, rate limiting, CSRF hardening, production logging.

**Kept simple** — CORS wide open on `localhost`; JWT in `localStorage`; secrets in a committed `.env.example`; files on local disk under `uploads/`; MySQL over `root` on `127.0.0.1:3306`; no migrations tool, just `schema.sql` + `seed.sql`.

**Kept in full, non-negotiable** — everything in `doc.txt`'s workflow: bcrypt, JWT, RSA-2048 keygen, SHA-256, digital signature, fragmentation, transmission simulation, checksums, reassembly, verification, the verdict, and download. These are the marks.

**Password/private-key handling relaxed for local use:** the unsealing password is held in a short-lived server-side session after login rather than re-prompted at signing time. The AES-256-GCM sealing (§3.2) still happens — it is what the report describes — but the UX friction is removed. Documented as an academic-scope trade-off in §12.

### 11b. Verification that the workflow "works clearly"

Each `doc.txt` workflow step must be independently observable, not inferred:

| `doc.txt` step | Made visible by |
|---|---|
| User Login | JWT issued; username in header |
| Upload Document | filename, size, MIME shown |
| Generate SHA-256 Hash | **64-char hex printed on screen** |
| Generate Digital Signature | **base64 signature printed on screen** |
| Attach Signature | document record shows hash + signature bound to sender |
| Split into Packets | packet grid renders N squares; `Σ payload_length == file size` |
| Transmit Packets | animated canvas, colour-coded, live counters |
| Receive Packets | receiver's grid fills in, visibly out of order |
| Packet Verification | per-packet checksum ✓/✗ in the inspector |
| Packet Reassembly | ordered merge; missing-packet list shown |
| Generate New Hash | second 64-char hex printed |
| Decrypt Digital Signature | `crypto.verify` result ✓/✗ |
| Compare Hashes | **two hashes side by side, differing chars highlighted** |
| Verified / Tampered | banner |
| Download Document | button, enabled only on `verified` |

A **packet inspector** (click any packet → header fields + hex dump of payload) backs the two claims that are otherwise just animation: that the document really is split, and that the packets really carry its bytes.

---

## 12. Stated assumptions

1. **Local single-machine deployment only.** No production concerns apply (§11a).
2. Upload limit 50 MB per spec; fragmentation/visualization capped at 2 MB (configurable).
3. Signature is RSA-2048 **PSS** with SHA-256, via `crypto.sign`, not `privateEncrypt`.
4. Private keys are AES-256-GCM sealed under a scrypt-derived key from the user's password; the password is held in a server-side session for the login lifetime rather than re-prompted.
5. "Transmission" is an application-layer simulation on one machine, as `doc.txt` specifies ("Simulate network transmission"). It models IPv4 fragmentation semantics; it does not perform IP-layer fragmentation. Stated plainly in the report.
6. Real-time uses REST polling; Socket.IO dropped.
7. Retransmission is implemented (3 rounds max) — required for a meaningful loss demo.
8. Duplicate packets are stored, detected at reassembly, and reported — not blocked at insert.
9. `sequence_number` mirrors `packet_number`; both retained because the spec lists both.
10. True non-repudiation is not achieved (no trusted CA); the mechanism is demonstrated. Noted as a limitation, not hidden.

---

## 13. Immediate next steps

1. Scaffold `server/` and `client/`, `.env.example`, `schema.sql` from §7.
2. Build `core/crypto.js` and prove sign → verify → tamper-detect from the CLI.
3. Build `core/fragmenter.js` + `core/reassembler.js` and prove a byte-exact round trip.

Steps 2 and 3 are the parts an examiner will ask about; everything after is presentation.
