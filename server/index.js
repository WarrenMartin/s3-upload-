const path = require('path');
require('dotenv').config({ path: path.resolve(process.cwd(), '.env') });
const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const { S3Client, CreateMultipartUploadCommand, CompleteMultipartUploadCommand, UploadPartCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const REGION = process.env.AWS_REGION || 'us-east-1';
const BUCKET = process.env.BUCKET_NAME;

if (!BUCKET) {
  console.error('Missing BUCKET_NAME environment variable. Set BUCKET_NAME to your target S3 bucket.');
  process.exit(1);
}

const s3 = new S3Client({ region: REGION });

const app = express();
app.use(cors());
app.use(bodyParser.json({ limit: '10mb' }));

// Serve frontend static files (so visiting / loads the UI)
const frontendPath = path.join(__dirname, '..', 'frontend');
app.use(express.static(frontendPath));

// Fallback to index.html for root requests
app.get('/', (req, res) => {
  res.sendFile(path.join(frontendPath, 'index.html'));
});

// Create multipart upload
app.post('/create-multipart', async (req, res) => {
  try {
    const { filename, contentType, keyPrefix } = req.body || {};
    console.log('[create-multipart] request body:', { filename, contentType, keyPrefix });
    const Key = (keyPrefix ? keyPrefix.replace(/\/$/, '') + '/' : '') + Date.now() + '-' + (filename || 'upload');

    const command = new CreateMultipartUploadCommand({
      Bucket: BUCKET,
      Key,
      ContentType: contentType || 'application/octet-stream',
    });
    const resp = await s3.send(command);
    console.log('[create-multipart] s3 response UploadId:', resp.UploadId);
    res.json({ uploadId: resp.UploadId, key: Key });
  } catch (err) {
    console.error('create-multipart error', err);
    res.status(500).json({ error: err.message || String(err) });
  }
});

// Generate presigned URL for a part
app.post('/presign-part', async (req, res) => {
  try {
    const { key, uploadId, partNumber, expiresIn, contentType } = req.body || {};
    console.log('[presign-part] request body:', req.body);
    if (!key || !uploadId || !partNumber) return res.status(400).json({ error: 'key, uploadId and partNumber required' });

    // If client provides a contentType, include it so the presigned URL signs the Content-Type header.
    const commandInput = {
      Bucket: BUCKET,
      Key: key,
      UploadId: uploadId,
      PartNumber: Number(partNumber),
    };
    if (contentType) {
      commandInput.ContentType = contentType;
      console.log('[presign-part] including ContentType in signer:', contentType);
    }

    const command = new UploadPartCommand(commandInput);

    const url = await getSignedUrl(s3, command, { expiresIn: expiresIn || 3600 });
    console.log('[presign-part] generated url (truncated):', url && url.slice(0, 200));
    res.json({ url });
  } catch (err) {
    console.error('presign-part error', err);
    res.status(500).json({ error: err.message || String(err) });
  }
});

// Upload part via server proxy to avoid browser CORS issues
// Accept raw binary body and forward to S3 UploadPart
app.put('/upload-part', express.raw({ type: '*/*', limit: '200mb' }), async (req, res) => {
  try {
    const { key, uploadId, partNumber } = req.query || {};
    const contentType = req.headers['content-type'];
    console.log('[upload-part] query:', req.query, 'content-type:', contentType, 'bytes:', req.body && req.body.length);
    if (!key || !uploadId || !partNumber) return res.status(400).json({ error: 'key, uploadId and partNumber required' });

    const command = new UploadPartCommand({
      Bucket: BUCKET,
      Key: key,
      UploadId: uploadId,
      PartNumber: Number(partNumber),
      Body: req.body,
      ContentLength: req.body ? req.body.length : undefined,
    });

    const resp = await s3.send(command);
    console.log('[upload-part] S3 upload part response ETag:', resp.ETag);
    res.json({ ETag: resp.ETag });
  } catch (err) {
    console.error('upload-part error', err);
    res.status(500).json({ error: err.message || String(err) });
  }
});

// Complete multipart upload
app.post('/complete-multipart', async (req, res) => {
  try {
    const { key, uploadId, parts } = req.body || {};
    if (!key || !uploadId || !parts || !Array.isArray(parts)) return res.status(400).json({ error: 'key, uploadId and parts[] required' });

    const command = new CompleteMultipartUploadCommand({
      Bucket: BUCKET,
      Key: key,
      UploadId: uploadId,
      MultipartUpload: {
        Parts: parts.map(p => ({ ETag: p.ETag, PartNumber: Number(p.PartNumber) })),
      },
    });
    const resp = await s3.send(command);
    res.json(resp);
  } catch (err) {
    console.error('complete-multipart error', err);
    res.status(500).json({ error: err.message || String(err) });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server listening on ${PORT}`));


// AWS_ACCESS_KEY_ID=AKIATB4XBJ54HUUSOF6L
// AWS_SECRET_ACCESS_KEY=REDACTED
// AWS_REGION=us-east-1
// BUCKET_NAME=candeiaeventvideoupload
// PORT=3000