const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const dir = path.join(__dirname, '../../uploads');
fs.mkdirSync(dir, { recursive: true });

const imageUpload = multer({
  storage: multer.diskStorage({
    destination: dir,
    filename: (_req, f, cb) => cb(null, crypto.randomBytes(8).toString('hex') + path.extname(f.originalname).toLowerCase()),
  }),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (_req, f, cb) =>
    /^image\/(png|jpe?g|webp|gif)$/.test(f.mimetype) ? cb(null, true) : cb(new Error('Only image files (png, jpg, webp) allowed')),
});
const memUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

module.exports = { imageUpload, memUpload, uploadDir: dir };
