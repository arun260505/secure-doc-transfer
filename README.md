# Secure Digital Document Transfer Using Digital Signature and Packet-Based Transmission

A local, full-stack demonstration of the workflow in `doc.txt`: a document is
hashed, signed, split into packets, transmitted across a simulated unreliable
network, reassembled at the receiver, and verified with the sender's public key.

Runs entirely on one machine — no deployment, no hosting, no external services.
To put it on a server instead, see [DEPLOY.md](DEPLOY.md).

---

## Quick start

Requires **Node 18+** and **MySQL 8**, both already installed.

```bash
# 1. Backend
cd server
npm install
#    Set DB_USER / DB_PASSWORD in server/.env to match your MySQL install
npm run db:setup        # creates the schema and seeds three demo users
npm start               # API on http://localhost:4000

# 2. Frontend (second terminal)
cd client
npm install
npm run dev             # UI on http://localhost:5173
```

Open <http://localhost:5173>.

**Seeded accounts** — password `arun123` for all three:

| Email | Role |
|---|---|
| `arun@demo.local` | admin — send from here |
| `bob@demo.local` | receiver |
| `ram@demo.local` | second sender |

To watch a transfer properly you need two sessions at once: open Arun in a
normal window and Bob in an incognito window, side by side.

Documents are addressed by **receive code**, not by picking a name: the
recipient reads out the code on their Inbox screen and the sender types it.
The code rotates on every login and can be regenerated at any time.

---

## Verifying it works without the UI

Two scripts prove the system end to end from the command line.

```bash
cd server
npm run proof                # cryptography + packet core, no database, no HTTP
node scripts/api-test.js     # full HTTP API, all four scenarios (server must be running)
```

`npm run proof` is the one to run in front of an examiner who wants to see the
mechanism rather than the interface. It prints real key fingerprints, real
hashes, real signatures, and walks all five scenarios with pass/fail assertions.

---

## What the project actually does

### Two independent guarantees

The design turns on a distinction that is easy to blur:

| | Per-packet checksum | RSA digital signature |
|---|---|---|
| Covers | one packet | the whole document |
| Catches | corruption in transit | tampering, forged sender |
| Recoverable? | **yes** — retransmit that packet | **no** — the bytes are not what was signed |
| Layer | network integrity | security: integrity + authenticity + non-repudiation |

Corrupting a packet in flight and substituting a document produce visibly
different outcomes. Demonstrating that contrast is the point of the project.

### The workflow

```
Login → Upload → SHA-256 → RSA sign → Fragment → Transmit (loss/delay/dup/corrupt)
      → Receive → Checksum each packet → Detect duplicates → Detect gaps
      → Retransmit missing → Reassemble → Re-hash → Verify signature
      → Verified / Tampered / Incomplete → Download (verified only)
```

Every step prints something you can check: the 64-character hash, the base64
signature, the packet count reconciled against the file size, per-packet
checksums, the two hashes side by side with differing characters highlighted.

---

## Layout

```
server/
  src/core/          the cryptography and packet logic — no Express, no MySQL
    crypto.js        RSA-2048 keygen, AES-256-GCM key sealing, SHA-256, sign/verify
    fragmenter.js    split into packets with IPv4-style headers
    simulator.js     loss, corruption, duplication, reorder, delay
    reassembler.js   checksum → dedupe → gap detection → ordered merge
  src/routes/        auth, documents, reports, admin, dev tamper hook
  src/services/      orchestration: core ↔ database
  db/schema.sql      the four tables
  scripts/           setup-db.js, proof.js, api-test.js
client/
  src/components/    TransmissionCanvas, PacketInspector, shared UI
  src/pages/         Login, Register, Send, DocumentView, lists, Reports, Admin
ANALYSIS.md          design decisions, spec corrections, assumptions, risks
doc.txt              the original requirements
```

`server/src/core/` is deliberately free of framework dependencies. It is the
part that demonstrates the syllabus, and it can be read, tested and explained
on its own.

---

## Demo script

Two browser windows, Arun on the left, Bob on the right. A ~100 KB file.

0. **Bob reads out his receive code** — Arun types it, and the sender screen
   confirms whose code it is before anything is uploaded.
1. **Upload and sign** — read out the SHA-256 and the signature.
2. **Fragment** at 1 KB — the packet grid appears; payload bytes reconcile
   exactly with the file size. Click a packet: its hex dump is that slice of
   the document.
3. **Clean transmission** at 0.25× speed — packets arrive out of order,
   reassemble correctly → **Document Verified** → download works.
4. **15% loss, retransmission OFF** → red packets, gaps in Bob's buffer →
   **Incomplete Transmission**, no download.
5. **Same settings, retransmission ON** → the NACK round resends only the
   missing sequence numbers → **Document Verified**.
6. **10% corruption** → amber packets, checksums catch the damage, retransmit
   repairs it → **Document Verified**.
7. **Clean transmission, then "Tamper with a packet"** → the attacker also
   recomputes the checksum, so every packet check passes — and the signature
   still fails → **Document Tampered**, hashes visibly diverge, download stays
   locked.

Run 7 straight after 6. Same red banner, completely different cause: one is a
network fault, the other is an attack.

---

## Honest limitations

Worth stating plainly rather than being caught on:

- **The transmission is simulated.** Packets move between Express handlers on
  one machine with timers attached. This is application-layer fragmentation
  modelling IPv4 semantics — no IP packets, no routers, no network card.
  `doc.txt` asks for a simulation, and this is one.
- **Non-repudiation is demonstrated, not achieved.** Real non-repudiation needs
  a trusted certificate authority binding identity to a public key. Here there
  is a database table, and the server holds the sealed private key.
- **The server can see plaintext.** Signing happens server-side. True
  end-to-end would sign in the browser with WebCrypto so the private key never
  leaves the client.
- **Fragmentation is capped.** Uploads are accepted to 50 MB per the spec, but
  only files up to `MAX_FRAGMENT_BYTES` (2 MB by default) are fragmented —
  50 MB at 1 KB packets is 51,200 rows and an unwatchable animation.

Everything else — the hashing, the signing, the splitting, the checksums, the
reassembly, the verification — is real cryptography operating on real bytes,
and the packet inspector lets you check that.

---

## Configuration

`server/.env`:

| Key | Default | Notes |
|---|---|---|
| `DB_USER` / `DB_PASSWORD` | `root` | must match your MySQL install |
| `SERVE_CLIENT` | `false` | `true` on a server: Express serves `client/dist` itself, so there is no Vite proxy and no CORS. See [DEPLOY.md](DEPLOY.md) |
| `MAX_UPLOAD_BYTES` | 52428800 | 50 MB, per the spec |
| `MAX_FRAGMENT_BYTES` | 2097152 | files above this are rejected for fragmenting |
| `PACKET_SIZES` | 512,1024,4096,8192 | offered in the send form |
| `MAX_RETRANSMIT_ROUNDS` | 5 | resent packets cross the same lossy link, so one round is not enough — measured, see `.env.example` |
