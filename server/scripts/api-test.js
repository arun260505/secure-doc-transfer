/**
 * scripts/api-test.js
 *
 * End-to-end test of the HTTP API - the same sequence the UI will perform.
 * Requires the server to be running and the database to be seeded.
 *
 *     node scripts/api-test.js
 *
 * Walks the full doc.txt workflow twice: once cleanly, once with tampering.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { SERVER_ROOT, config } from '../src/config.js';

const BASE = `http://localhost:${config.port}/api`;
// Must match DEMO_PASSWORD in scripts/setup-db.js.
const PASSWORD = 'arun123';

let failures = 0;
const ok = (m) => console.log(`  PASS  ${m}`);
const bad = (m) => { console.log(`  FAIL  ${m}`); failures += 1; };
const check = (cond, m) => (cond ? ok(m) : bad(m));
const head = (t) => console.log(`\n=== ${t} ${'='.repeat(Math.max(0, 60 - t.length))}`);

async function call(method, url, { token, body, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';

  const res = await fetch(BASE + url, {
    method,
    headers,
    body: form ?? (body ? JSON.stringify(body) : undefined),
  });

  const type = res.headers.get('content-type') ?? '';
  const payload = type.includes('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, body: payload };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Poll /stream until every packet has settled. */
async function waitForTransmission(token, documentId, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { body } = await call('GET', `/documents/${documentId}/stream`, { token });
    if (body.settled && ['reassembled', 'incomplete', 'failed'].includes(body.status)) return body;
    await sleep(250);
  }
  throw new Error('Transmission did not settle in time');
}

async function uploadDocument(token, { receiverCode, packetSize, fileName, bytes }) {
  const form = new FormData();
  form.append('document', new Blob([bytes], { type: 'text/plain' }), fileName);
  form.append('receiverCode', receiverCode);
  form.append('packetSize', String(packetSize));
  return call('POST', '/documents/upload', { token, form });
}

async function main() {
  head('Health');
  const health = await call('GET', '/health');
  check(health.body.database === 'connected', 'API is up and the database is reachable');

  head('Module 2 - login');
  const ramLogin = await call('POST', '/auth/login', { body: { email: 'ram@demo.local', password: PASSWORD } });
  const bobLogin = await call('POST', '/auth/login', { body: { email: 'bob@demo.local', password: PASSWORD } });
  check(ramLogin.status === 200 && ramLogin.body.token, 'Ram logged in, JWT issued');
  check(bobLogin.status === 200 && bobLogin.body.token, 'Bob logged in, JWT issued');
  console.log(`        Ram key fingerprint: ${ramLogin.body.user.keyFingerprint}`);

  const ram = ramLogin.body.token;
  const bob = bobLogin.body.token;
  const bobId = bobLogin.body.user.id;
  let bobCode = bobLogin.body.user.receiveCode;

  const badLogin = await call('POST', '/auth/login', { body: { email: 'ram@demo.local', password: 'wrong' } });
  check(badLogin.status === 401, 'wrong password is rejected');

  const noAuth = await call('GET', '/documents/inbox');
  check(noAuth.status === 401, 'protected route rejects a request with no token');

  const notAdmin = await call('GET', '/admin/users', { token: ram });
  check(notAdmin.status === 403, 'non-admin is refused the admin API');

  head('Receive codes - addressing by code');
  check(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(bobCode), `Bob's code on login: ${bobCode}`);

  const resolved = await call('POST', '/documents/resolve-code', { token: ram, body: { code: bobCode } });
  check(resolved.status === 200 && resolved.body.name === 'Bob Receiver',
    `code resolves to ${resolved.body.name} <${resolved.body.email}>`);

  const lowerNoDash = await call('POST', '/documents/resolve-code', {
    token: ram, body: { code: bobCode.replace('-', '').toLowerCase() },
  });
  check(lowerNoDash.status === 200, 'lower case without the dash resolves to the same person');

  const nonsense = await call('POST', '/documents/resolve-code', { token: ram, body: { code: 'ZZZZ-ZZZZ' } });
  check(nonsense.status === 404, 'an unknown code is refused');

  const malformed = await call('POST', '/documents/resolve-code', { token: ram, body: { code: 'ABC' } });
  check(malformed.status === 400, 'a malformed code is refused before any lookup');

  const ambiguous = await call('POST', '/documents/resolve-code', { token: ram, body: { code: 'OIL0-1234' } });
  check(ambiguous.status === 400, 'characters excluded from the alphabet (O, I, L, 0, 1) are refused');

  const ownCode = await call('POST', '/documents/resolve-code', {
    token: bob, body: { code: bobCode },
  });
  check(ownCode.status === 400, 'you cannot resolve your own code — no sending to yourself');

  // The rotation is the whole point: a code read out before the last login
  // must stop working.
  const staleCode = bobCode;
  const refreshed = await call('POST', '/auth/receive-code/refresh', { token: bob });
  check(refreshed.body.receiveCode !== staleCode, `regenerating gives a different code: ${refreshed.body.receiveCode}`);

  const useStale = await call('POST', '/documents/resolve-code', { token: ram, body: { code: staleCode } });
  check(useStale.status === 404, 'the previous code no longer resolves once regenerated');

  const reLogin = await call('POST', '/auth/login', { body: { email: 'bob@demo.local', password: PASSWORD } });
  check(reLogin.body.user.receiveCode !== refreshed.body.receiveCode, 'logging in again rotates the code');

  const afterLogin = await call('POST', '/documents/resolve-code', {
    token: ram, body: { code: refreshed.body.receiveCode },
  });
  check(afterLogin.status === 404, 'the pre-login code is dead too');

  // Everything below sends with whatever code Bob currently holds.
  bobCode = reLogin.body.user.receiveCode;
  const bobFresh = reLogin.body.token;

  const badUpload = await uploadDocument(ram, {
    receiverCode: 'ZZZZZZZZ', packetSize: 1024, fileName: 'nowhere.txt', bytes: Buffer.from('x'),
  });
  check(badUpload.status === 404, 'uploading with an unknown code is refused, nothing is stored');

  head('Module 1 - registration generates a key pair');
  const email = `test-${crypto.randomBytes(4).toString('hex')}@demo.local`;
  const reg = await call('POST', '/auth/register', { body: { name: 'Test User', email, password: PASSWORD } });
  check(reg.status === 201, 'new user registered');
  check(reg.body.keyGeneration?.modulusBits === 2048, 'RSA-2048 key pair generated at registration');
  check(/^[0-9A-F:]{47}$/.test(reg.body.user.keyFingerprint), 'public key fingerprint returned');

  /* ---------------------------------------------------------------- */
  head('SCENARIO A - clean transfer');

  // ~130 KB, so a 1 KB packet size gives ~127 packets. The count matters:
  // scenario B asserts that corruption and duplication actually occurred, and
  // at 30 packets a 10% rate produces none about 4% of the time - a test that
  // fails at random is worse than no test.
  const fileBytes = Buffer.from(
    'Confidential transcript.\n'.repeat(5200) + 'End of document.\n',
    'utf8',
  );
  const expectedHash = crypto.createHash('sha256').update(fileBytes).digest('hex');

  console.log(`        document size: ${fileBytes.length.toLocaleString()} bytes`);

  const upload = await uploadDocument(ram, {
    receiverCode: bobCode, packetSize: 1024, fileName: 'transcript.txt', bytes: fileBytes,
  });
  check(upload.status === 201, 'Module 3 - document uploaded');
  check(upload.body.documentHash === expectedHash, 'Module 4 - server SHA-256 matches an independent hash');
  check(upload.body.digitalSignature?.length > 300, 'Module 5 - digital signature generated');
  console.log(`        hash:      ${upload.body.documentHash}`);
  console.log(`        signature: ${upload.body.digitalSignature.slice(0, 48)}...`);

  const docId = upload.body.documentId;

  const frag = await call('POST', `/documents/${docId}/fragment`, { token: ram });
  check(frag.status === 200, 'Module 6 - document fragmented');
  check(frag.body.bytesReconcile, `payload bytes reconcile: ${frag.body.totalPayloadBytes} = ${frag.body.fileSize}`);
  console.log(`        ${frag.body.totalPackets} packets of ${frag.body.packetSize} bytes`);

  const tx = await call('POST', `/documents/${docId}/transmit`, {
    token: ram,
    body: { conditions: { lossRate: 0, corruptionRate: 0, duplicationRate: 0, maxJitterMs: 200 }, retransmission: true },
  });
  check(tx.status === 202, 'Module 7 - transmission started');

  const stream = await waitForTransmission(ram, docId);
  check(stream.counts.delivered === frag.body.totalPackets, 'all packets delivered');

  const reasm = await call('POST', `/documents/${docId}/reassemble`, { token: bobFresh });
  check(reasm.body.complete, 'Module 8 - reassembly complete, no gaps');

  const verify = await call('POST', `/documents/${docId}/verify`, { token: bob });
  check(verify.body.verdict === 'Document Verified', `Module 9 - verdict: ${verify.body.verdict}`);
  check(verify.body.receivedHash === expectedHash, 'recomputed hash matches the original');
  check(verify.body.signatureValid === true, 'RSA signature verified against the sender public key');

  const download = await call('GET', `/documents/${docId}/download`, { token: bob });
  check(download.status === 200, 'download allowed for a verified document');
  check(Buffer.isBuffer(download.body) && download.body.equals(fileBytes), 'downloaded bytes are identical to the original');

  const wrongUser = await call('GET', `/documents/${docId}/download`, { token: ram });
  check(wrongUser.status === 403, 'sender cannot use the receiver-only download route');

  /* ---------------------------------------------------------------- */
  head('SCENARIO B - lossy link, retransmission recovers it');

  const upload2 = await uploadDocument(ram, {
    receiverCode: bobCode, packetSize: 1024, fileName: 'lossy.txt', bytes: fileBytes,
  });
  const docId2 = upload2.body.documentId;
  await call('POST', `/documents/${docId2}/fragment`, { token: ram });

  await call('POST', `/documents/${docId2}/transmit`, {
    token: ram,
    body: {
      // Rates chosen so every outcome is near-certain to appear across ~127
      // packets, while still recovering within the retransmission budget:
      // per-attempt failure is 0.19, so the chance any packet survives all
      // six attempts unrecovered is well under 1%.
      conditions: { lossRate: 0.1, corruptionRate: 0.1, duplicationRate: 0.15, maxJitterMs: 150 },
      retransmission: true,
    },
  });

  const stream2 = await waitForTransmission(ram, docId2);
  console.log('        packet outcomes:', JSON.stringify(stream2.counts));
  check((stream2.counts.lost ?? 0) > 0, `${stream2.counts.lost ?? 0} packets were lost in transit`);
  check((stream2.counts.corrupted ?? 0) > 0, `${stream2.counts.corrupted ?? 0} packets were corrupted`);
  check((stream2.counts.duplicate ?? 0) > 0, `${stream2.counts.duplicate ?? 0} duplicate packets arrived`);

  const verify2 = await call('POST', `/documents/${docId2}/verify`, { token: bob });
  check(verify2.body.verdict === 'Document Verified', `retransmission recovered the document: ${verify2.body.verdict}`);
  check(verify2.body.receivedHash === expectedHash, 'recovered bytes hash to the original');

  /* ---------------------------------------------------------------- */
  head('SCENARIO C - tampering after delivery');

  const upload3 = await uploadDocument(ram, {
    receiverCode: bobCode, packetSize: 1024, fileName: 'tampered.txt', bytes: fileBytes,
  });
  const docId3 = upload3.body.documentId;
  await call('POST', `/documents/${docId3}/fragment`, { token: ram });
  await call('POST', `/documents/${docId3}/transmit`, {
    token: ram,
    body: { conditions: { lossRate: 0, corruptionRate: 0, duplicationRate: 0, maxJitterMs: 150 }, retransmission: true },
  });
  await waitForTransmission(ram, docId3);

  const tamper = await call('POST', `/dev/tamper/${docId3}`, { token: bob, body: { text: 'PAYMENT TO ATTACKER' } });
  check(tamper.status === 200, `packet ${tamper.body.tamperedPacket} modified, checksum recomputed by the attacker`);

  const reasm3 = await call('POST', `/documents/${docId3}/reassemble`, { token: bob });
  check(reasm3.body.complete, 'reassembly still succeeds - the packet-level check was defeated');
  check(reasm3.body.corrupted.length === 0, 'no checksum failures: the network layer sees nothing wrong');

  const verify3 = await call('POST', `/documents/${docId3}/verify`, { token: bob });
  check(verify3.body.verdict === 'Document Tampered', `the signature caught it: ${verify3.body.verdict}`);
  check(verify3.body.signatureValid === false, 'RSA signature verification failed');
  check(verify3.body.hashesMatch === false,
    `hashes differ in ${verify3.body.differingPositions.length} of 64 characters`);

  const blocked = await call('GET', `/documents/${docId3}/download`, { token: bob });
  check(blocked.status === 409, 'download is refused for a tampered document');

  /* ---------------------------------------------------------------- */
  head('SCENARIO D - loss with retransmission disabled');

  const upload4 = await uploadDocument(ram, {
    receiverCode: bobCode, packetSize: 1024, fileName: 'incomplete.txt', bytes: fileBytes,
  });
  const docId4 = upload4.body.documentId;
  await call('POST', `/documents/${docId4}/fragment`, { token: ram });
  await call('POST', `/documents/${docId4}/transmit`, {
    token: ram,
    body: { conditions: { lossRate: 0.25, maxJitterMs: 150 }, retransmission: false },
  });
  await waitForTransmission(ram, docId4);

  const verify4 = await call('POST', `/documents/${docId4}/verify`, { token: bob });
  check(verify4.body.verdict === 'Incomplete Transmission', `verdict: ${verify4.body.verdict}`);
  check(verify4.body.reassembly.missingCount > 0,
    `${verify4.body.reassembly.missingCount} packets still missing`);

  /* ---------------------------------------------------------------- */
  head('Packet inspector');
  const stream1 = await call('GET', `/documents/${docId}/stream`, { token: bob });
  const somePacket = stream1.body.packets.find((p) => p.sequence_number === 5);
  const inspect = await call('GET', `/documents/${docId}/packets/${somePacket.packet_id}`, { token: bob });
  check(inspect.body.checksumValid, 'packet checksum recomputes correctly');
  console.log(`        packet #${inspect.body.header.sequence_number}, bytes ${inspect.body.byteRange.from}-${inspect.body.byteRange.to}`);
  console.log(`        ascii: ${inspect.body.payloadAsciiPreview.slice(0, 48)}`);

  const expectedSlice = fileBytes.subarray(inspect.body.byteRange.from, inspect.body.byteRange.from + 16);
  check(
    inspect.body.payloadHexPreview.startsWith(expectedSlice.toString('hex').match(/.{1,2}/g).join(' ')),
    'packet payload really is that slice of the document',
  );

  /* ---------------------------------------------------------------- */
  head('Module 10 - reports');
  const txReport = await call('GET', '/reports/transmission', { token: ram });
  check(txReport.body.length >= 4, `transmission report has ${txReport.body.length} entries`);

  const vReport = await call('GET', '/reports/verification', { token: bob });
  const verdicts = vReport.body.map((r) => r.verdict);
  check(verdicts.includes('Document Verified'), 'verification report contains a verified document');
  check(verdicts.includes('Document Tampered'), 'verification report contains a tampered document');
  check(verdicts.includes('Incomplete Transmission'), 'verification report contains an incomplete transfer');

  const pktLog = await call('GET', `/reports/packets/${docId2}`, { token: ram });
  check(pktLog.body.packets.length > 0, `packet log has ${pktLog.body.packets.length} rows for the lossy transfer`);

  const failed = await call('GET', '/reports/failed-packets', { token: ram });
  check(failed.body.length > 0, `failed packet report has ${failed.body.length} rows`);

  head('Admin');
  const adminLogin = await call('POST', '/auth/login', { body: { email: 'arun@demo.local', password: PASSWORD } });
  const admin = adminLogin.body.token;
  const users = await call('GET', '/admin/users', { token: admin });
  check(users.status === 200 && users.body.length >= 3, `admin sees ${users.body.length} users`);

  const stats = await call('GET', '/admin/stats', { token: admin });
  check(stats.body.documents >= 4, `admin stats: ${stats.body.documents} documents, ${stats.body.packets} packet rows`);
  console.log(`        documents by status: ${JSON.stringify(stats.body.documentsByStatus)}`);

  const failedVerifications = await call('GET', '/admin/failed-verifications', { token: admin });
  check(failedVerifications.body.length >= 2, `${failedVerifications.body.length} failed verifications flagged`);

  /* ---------------------------------------------------------------- */
  console.log(`\n${'='.repeat(66)}`);
  console.log(failures === 0 ? '  ALL API CHECKS PASSED' : `  ${failures} API CHECK(S) FAILED`);
  console.log('='.repeat(66) + '\n');
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('\nTest run failed:', err);
  process.exit(1);
});
