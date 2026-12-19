const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const dir = path.join(__dirname, '../../uploads');
fs.mkdirSync(dir, { recursive: true });
const imageExtensions = new Map([['image/jpeg', '.jpg'], ['image/png', '.png'], ['image/webp', '.webp']]);

const imageUpload = multer({
  storage: multer.diskStorage({
    destination: dir,
    filename: (_req, f, cb) => cb(null, crypto.randomBytes(8).toString('hex') + imageExtensions.get(f.mimetype)),
  }),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (_req, f, cb) => {
    if (imageExtensions.has(f.mimetype)) return cb(null, true);
    const error = new Error('Upload a JPG, PNG, or WebP image. Maximum size: 2 MB.');
    error.status = 400;
    return cb(error);
  },
});
const memUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

module.exports = { imageUpload, memUpload, uploadDir: dir };
