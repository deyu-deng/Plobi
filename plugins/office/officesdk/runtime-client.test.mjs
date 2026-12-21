import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  FrameDecoder,
  OfficeSdkRuntimeClient,
  currentTargetTriple,
  encodeFrame,
  resolveInstalledOfficeSdk
} from './runtime-client.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

test('FrameDecoder handles split and coalesced length-prefixed JSON frames', () => {
  const received = []
  const decoder = new FrameDecoder(msg => received.push(msg))

  const f1 = encodeFrame({ id: '1', ok: true, suite: 'document' })
  const f2 = encodeFrame({ id: '2', ok: true, text: '你好 Plobi' })
  const combined = Buffer.concat([f1, f2])

  // Feed byte-by-byte / arbitrary slices to verify buffering
  decoder.push(combined.subarray(0, 2))
  assert.equal(received.length, 0)
  decoder.push(combined.subarray(2, f1.length + 5))
  assert.equal(received.length, 1)
  decoder.push(combined.subarray(f1.length + 5))
  assert.equal(received.length, 2)

  assert.deepEqual(received[0], { id: '1', ok: true, suite: 'document' })
  assert.deepEqual(received[1], { id: '2', ok: true, text: '你好 Plobi' })
})

test('OfficeSdkRuntimeClient completes Protocol 5 handshake, correlates requests, and disposes cleanly', async () => {
  const mockServerScript = `
    const readBuf = { data: Buffer.alloc(0) };
    function send(obj) {
      const json = Buffer.from(JSON.stringify(obj), 'utf8');
      const hdr = Buffer.allocUnsafe(4);
      hdr.writeUInt32BE(json.length, 0);
      process.stdout.write(Buffer.concat([hdr, json]));
    }
    send({ ready: true, protocolVersion: '5', kitVersion: '0.3.0-rc.33' });
    process.stdin.on('data', chunk => {
      readBuf.data = Buffer.concat([readBuf.data, chunk]);
      while (readBuf.data.length >= 4) {
        const len = readBuf.data.readUInt32BE(0);
        if (readBuf.data.length < 4 + len) break;
        const msg = JSON.parse(readBuf.data.subarray(4, 4 + len).toString('utf8'));
        readBuf.data = readBuf.data.subarray(4 + len);
        if (msg.op === 'open') {
          setTimeout(() => send({ id: msg.id, ok: true, documentId: 'doc-1', path: msg.path }), 15);
        } else if (msg.op === 'save') {
          send({ id: msg.id, ok: true, saved: true, documentId: msg.documentId });
        } else if (msg.op === 'close') {
          send({ id: msg.id, ok: true, closed: true });
        }
      }
    });
  `

  const client = new OfficeSdkRuntimeClient({
    runtimePath: process.execPath,
    commandArgs: ['-e', mockServerScript],
    workDir: path.join(__dirname, '..', '.test-officesdk-work')
  })

  try {
    const info = await client.start()
    assert.equal(info.ready, true)
    assert.equal(info.protocolVersion, '5')

    const [openRes, saveRes] = await Promise.all([
      client.open('/tmp/demo.docx'),
      client.save('doc-1', '/tmp/demo.docx')
    ])
    assert.equal(openRes.ok, true)
    assert.equal(openRes.documentId, 'doc-1')
    assert.equal(saveRes.ok, true)
    assert.equal(saveRes.saved, true)

    const closeRes = await client.close('doc-1')
    assert.equal(closeRes.closed, true)
  } finally {
    client.dispose()
    const { rmSync } = await import('node:fs')
    rmSync(path.join(__dirname, '..', '.test-officesdk-work'), { recursive: true, force: true })
  }
})

test('OfficeSdkRuntimeClient rejects mismatched protocolVersion', async () => {
  const badScript = `
    const json = Buffer.from(JSON.stringify({ ready: true, protocolVersion: '4' }), 'utf8');
    const hdr = Buffer.allocUnsafe(4);
    hdr.writeUInt32BE(json.length, 0);
    process.stdout.write(Buffer.concat([hdr, json]));
  `
  const client = new OfficeSdkRuntimeClient({
    runtimePath: process.execPath,
    commandArgs: ['-e', badScript],
    workDir: path.join(__dirname, '..', '.test-officesdk-bad')
  })

  await assert.rejects(() => client.start(), /Unsupported OfficeSDK protocolVersion: 4/)
  const { rmSync } = await import('node:fs')
  rmSync(path.join(__dirname, '..', '.test-officesdk-bad'), { recursive: true, force: true })
})

test('currentTargetTriple and resolveInstalledOfficeSdk behave cleanly', () => {
  assert.equal(currentTargetTriple('darwin', 'arm64'), 'aarch64-apple-darwin')
  assert.equal(currentTargetTriple('win32', 'x64'), 'x86_64-pc-windows-msvc')
  const status = resolveInstalledOfficeSdk('/tmp/definitely-not-installed-officesdk')
  assert.equal(status.available, false)
})
