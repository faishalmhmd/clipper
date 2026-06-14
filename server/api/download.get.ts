import fs from 'fs';
import path from 'path';

export default defineEventHandler(async (event) => {
  const query = getQuery(event);
  const fileName = query.file as string;

  if (!fileName) {
    throw createError({ statusCode: 400, statusMessage: 'File name is required' });
  }

  // Prevent path traversal
  const safeFileName = path.basename(fileName);
  const filePath = path.join(process.cwd(), 'tmp/uploads', safeFileName);

  if (!fs.existsSync(filePath)) {
    throw createError({ statusCode: 404, statusMessage: 'File not found' });
  }

  return sendStream(event, fs.createReadStream(filePath));
});
