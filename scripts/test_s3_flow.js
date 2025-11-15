#!/usr/bin/env node
// scripts/test_s3_flow.js
// Simple end-to-end test: create multipart, request presigned URL for part 1, PUT a small blob, complete multipart.
// Usage: node scripts/test_s3_flow.js [--backend http://localhost:3000] [--file path/to/file]

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');

async function run() {
  const argv = require('minimist')(process.argv.slice(2));
  const backend = (argv.backend || process.env.BACKEND_URL || 'http://localhost:3000').replace(/\/$/, '');
  const fileArg = argv.file;

  let filePath;
  if (fileArg) {
    filePath = path.resolve(fileArg);
    if (!fs.existsSync(filePath)) {
      console.error('File not found:', filePath);
      process.exit(1);
    }
  } else {
    // create a small temp file (1 KB)
    const tmp = path.join(os.tmpdir(), 's3-test-part.bin');
    fs.writeFileSync(tmp, Buffer.alloc(1024, 0x41));
    filePath = tmp;
  }

  console.log('Using backend:', backend);
  console.log('Uploading file:', filePath);

  const filename = path.basename(filePath);
  const contentType = 'application/octet-stream';

  const fetch = global.fetch || (await import('node-fetch')).default;

  // 1) create multipart
  console.log('\n1) Create multipart');
  let resp = await fetch(backend + '/create-multipart', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename, contentType }),
  });
  const createJson = await resp.json();
  console.log('create response status:', resp.status);
  console.log(createJson);
  if (!resp.ok) process.exit(1);

  const { uploadId, key } = createJson;

  // 2) presign part 1
  console.log('\n2) Request presigned URL for part 1');
  resp = await fetch(backend + '/presign-part', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, uploadId, partNumber: 1 }),
  });
  const presignJson = await resp.json();
  console.log('presign response status:', resp.status);
  console.log(presignJson);
  if (!resp.ok) process.exit(1);

  const { url } = presignJson;
  console.log('\nPresigned URL:', url);

  // 3) PUT the part
  console.log('\n3) Uploading part via PUT to presigned URL');
  const fileBuffer = fs.readFileSync(filePath);
  const putResp = await fetch(url, { method: 'PUT', body: fileBuffer });
  console.log('PUT status:', putResp.status);
  for (const [k, v] of putResp.headers) console.log(k + ':', v);
  const putText = await putResp.text();
  console.log('PUT body (truncated):', putText.slice(0, 500));
  if (!putResp.ok) process.exit(1);

  const etag = putResp.headers.get('etag');
  console.log('ETag from PUT:', etag);

  // 4) Complete multipart
  console.log('\n4) Completing multipart');
  resp = await fetch(backend + '/complete-multipart', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, uploadId, parts: [{ PartNumber: 1, ETag: etag }] }),
  });
  const completeJson = await resp.json();
  console.log('complete response status:', resp.status);
  console.log(completeJson);
  if (!resp.ok) process.exit(1);

  console.log('\nTest completed successfully. Object key:', key);
}

run().catch(err => { console.error(err); process.exit(1); });
