import { createServer } from 'node:http';
import { build } from './build.js';

const port = process.env.PORT || 4600;
createServer(async (req, res) => {
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(await build());
}).listen(port, '127.0.0.1', () => console.log(`Midigen is at http://localhost:${port}`));
