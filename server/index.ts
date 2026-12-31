import { fileURLToPath } from 'node:url';
import { createApp } from './app.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const { app, folder } = await createApp(root, true, { firmwareDir: process.env.FW_FIRMWARE_DIR ?? 'D:/PREMIUM/Ploader/Firmwares' });
await folder.start();
const port = Number(process.env.PORT ?? 8791);
await app.listen({ port, host: '127.0.0.1' });
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, async () => { await app.close(); process.exit(0); });
