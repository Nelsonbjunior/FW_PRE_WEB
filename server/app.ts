import { createHash } from 'node:crypto';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import staticFiles from '@fastify/static';
import { dirname, join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir, rename, rm, readFile, writeFile as writeFileAsync } from 'node:fs/promises';
import { z } from 'zod';
import semver from 'semver';
import { compatibleChip } from '../shared/esp.ts';
import { Store, checkForUpdate } from './store.ts';
import { recognizeKnownBuild } from './known-builds.ts';
import { Auth } from './auth.ts';
import { addRelease, metadataSchema, readArtifact, safeName } from './repository.ts';
import { FirmwareFolder } from './firmware-folder.ts';
import { Hub } from './hub.ts';
import { brandKinds, hasCustomBrand, readBrand, resetBrand, saveBrand, validateFolder } from './settings.ts';
import type { BrandKind } from './settings.ts';
import type { Evidence } from '../shared/types.ts';
import { documentKind, isManagerRole, normalizeDocument, normalizeUsername, passwordStrong, roleLabel, roles, usernamePattern } from '../shared/users.ts';
import type { Role, UserInfo } from '../shared/users.ts';

declare module 'fastify' { interface FastifyRequest { user: UserInfo | null } }
const managerOnly = (path: string) => path.startsWith('/api/admin/') || path === '/api/events' || path.startsWith('/api/users') || (path.startsWith('/api/releases/') && ['engineering-approve', 'channel', 'withdraw'].includes(path.split('/')[4] ?? ''));
const roleEnum = z.enum(roles as [Role, ...Role[]]);
const userFields = {
  name: z.string().trim().min(3, 'Informe o nome completo.').max(120),
  document: z.string().trim().min(11).max(24).transform(normalizeDocument).refine(value => documentKind(value) !== null, 'CPF ou CNPJ inválido (confira os dígitos verificadores).'),
};
const passwordField = (username: string) => z.string().max(128).refine(value => passwordStrong(value, username), 'Senha fraca: use 10+ caracteres com maiúscula, minúscula, número e símbolo, sem espaços.');

const evidenceSchema = z.object({ chip: z.string().min(1).max(60), appCount: z.number().int().min(1).max(16).optional(),
  active: z.boolean().optional(), partitionAddress: z.number().int().nonnegative().optional(),
  descriptor: z.object({ version: z.string().max(64), project: z.string().max(64), elfSha256: z.string().regex(/^[a-f0-9]{64}$/), idf: z.string().max(64), date: z.string().max(64), chipId: z.number().int() }).optional(), reinstall: z.boolean().optional() });

export async function createApp(root: string, logging = true, options: { firmwareDir?: string; exportExisting?: boolean } = {}) {
  const store = new Store(root);
  const auth = new Auth(root, store);
  const hub = new Hub();
  const defaultDir = resolve(options.firmwareDir ?? join(root, 'FIRMWARE'));
  const savedDir = store.setting('firmware_dir');
  if (savedDir && !existsSync(savedDir)) store.audit('settings.folder.missing', `A pasta configurada ${savedDir} não existe mais; usando ${defaultDir}.`);
  const initialDir = savedDir && existsSync(savedDir) ? savedDir : defaultDir;
  const folder = new FirmwareFolder(root, store, change => hub.publish({ reason: 'folder', ...change }), { dir: initialDir, exportExisting: options.exportExisting });
  const app = Fastify({ logger: logging ? { redact: ['req.headers.cookie', 'req.headers.authorization', 'password'] } : false,
    bodyLimit: 128 * 1024, trustProxy: ['127.0.0.1', '::1'], requestTimeout: 120_000 });
  const allowed = new Set(['https://firmware.appdevtest.shop', 'http://127.0.0.1:8791', 'http://localhost:8791', 'http://127.0.0.1:5173', 'http://localhost:5173',
    ...(process.env.FW_EXTRA_ORIGINS ?? '').split(',').map(item => item.trim()).filter(Boolean)]);
  app.decorateRequest('user', null);
  await app.register(cookie);
  await app.register(rateLimit, { max: 500, timeWindow: '1 minute' });
  await app.register(multipart, { limits: { files: 14, fileSize: 16 * 1024 * 1024, fields: 3, fieldSize: 128 * 1024, parts: 17 } });

  // Nomes de host aceitos (sem a porta): bloqueia DNS rebinding e Host forjado (cache poisoning).
  const allowedHosts = new Set([...allowed].map(origin => { try { return new URL(origin).hostname; } catch { return ''; } }).filter(Boolean));
  // O IP nunca é gravado nem exibido: a Atividade mostra só uma impressão curta (hash com sal local) que permite correlacionar tentativas.
  const origemAnonima = (ip: string) => createHash('sha256').update(`${root}|${ip}`).digest('hex').slice(0, 8);
  const failures = new Map<string, { count: number; until: number; last: number }>();
  const throttle = (key: string) => { const f = failures.get(key); return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 1000) : 0; };
  const fail = (key: string) => { const f = failures.get(key) ?? { count: 0, until: 0, last: 0 }; f.count = Date.now() - f.last > 15 * 60_000 ? 1 : f.count + 1; f.last = Date.now(); if (f.count >= 5) f.until = Date.now() + Math.min(15 * 60_000, 2 ** (f.count - 4) * 15_000); failures.set(key, f); if (failures.size > 5000) for (const [k, v] of failures) if (Date.now() - v.last > 15 * 60_000) failures.delete(k); };
  app.addHook('onRequest', async (request, reply) => {
    if (!allowedHosts.has(String(request.headers.host ?? '').toLowerCase().replace(/:\d+$/, ''))) return reply.code(421).send({ error: 'Host não autorizado.' });
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header('Cross-Origin-Resource-Policy', 'same-origin');
    reply.header('X-Permitted-Cross-Domain-Policies', 'none');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('Permissions-Policy', 'serial=(self), usb=(self), camera=(), microphone=(), geolocation=()');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; object-src 'none'; manifest-src 'self'; connect-src 'self' http://127.0.0.1:8792; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    if (request.protocol === 'https') reply.header('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
    if (request.url.startsWith('/api/') || request.url === '/' || request.url.startsWith('/index.html')) reply.header('Cache-Control', 'no-store');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      if (request.headers['x-fw-request'] !== '1') return reply.code(403).send({ error: 'Solicitação sem proteção CSRF.' });
      if (request.headers.origin && !allowed.has(request.headers.origin)) return reply.code(403).send({ error: 'Origem não autorizada.' });
      if (request.headers['sec-fetch-site'] === 'cross-site') return reply.code(403).send({ error: 'Origem não autorizada.' });
    }
    const publicPaths = ['/api/health', '/api/login'];
    const path = request.url.split('?')[0];
    if (path.startsWith('/api/') && !publicPaths.includes(path)) {
      const user = auth.user(request.cookies.fw_session);
      if (!user) return reply.code(401).send({ error: 'Entre para acessar a central de firmwares.' });
      request.user = user;
      if (managerOnly(path) && !isManagerRole(user.role)) return reply.code(403).send({ error: 'Seu perfil não tem acesso à área administrativa.' });
    }
  });
  app.addHook('onResponse', async (request, reply) => {
    const quiet = ['/api/login', '/api/logout'];
    if (request.url.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method) && reply.statusCode < 400 && !quiet.includes(request.url.split('?')[0])) hub.publish({ reason: 'api' });
  });
  app.setErrorHandler((error, request, reply) => {
    const err = error as Error & { statusCode?: number; code?: string };
    if (err instanceof z.ZodError) return reply.code(400).send({ error: 'Dados inválidos: ' + err.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ').slice(0, 600) });
    const expected = err.statusCode && err.statusCode < 500;
    request.log[expected ? 'info' : 'error']({ err }, 'Solicitação falhou');
    if (expected) return reply.code(err.statusCode!).send({ error: err.message });
    if (typeof err.message === 'string' && err.message.includes('UNIQUE')) return reply.code(409).send({ error: 'Esta versão já existe.' });
    // Erros de sistema (fs, sqlite, rede) trazem um `code` e podem vazar caminhos/internos: devolve mensagem genérica, detalhe só no log.
    if (err.code) return reply.code(400).send({ error: 'Não foi possível concluir a solicitação. Tente novamente.' });
    return reply.code(400).send({ error: err.message.slice(0, 400) });
  });
  app.get('/api/health', async () => ({ status: 'ok', app: 'premium-firmware', version: '1.1.1' }));
  // Divulgação responsável (RFC 9116). Ajuste o Contact para uma caixa de e-mail real antes de publicar amplamente.
  app.get('/.well-known/security.txt', async (_request, reply) => {
    reply.type('text/plain; charset=utf-8').header('Cache-Control', 'public, max-age=86400');
    const expires = new Date(Date.now() + 365 * 24 * 3600_000).toISOString();
    return [
      '# Política de divulgação responsável — Premium Firmware Cloud',
      `Contact: ${process.env.FW_SECURITY_CONTACT ?? 'mailto:security@appdevtest.shop'}`,
      'Preferred-Languages: pt-BR, en',
      'Canonical: https://firmware.appdevtest.shop/.well-known/security.txt',
      `Expires: ${expires}`,
      '',
    ].join('\n');
  });
  app.post('/api/login', { config: { rateLimit: { max: Number(process.env.FW_LOGIN_MAX ?? 8), timeWindow: '15 minutes' } } }, async (request, reply) => {
    const { username, password } = z.object({ username: z.string().min(1).max(80), password: z.string().min(1).max(256) }).parse(request.body);
    const key = `${request.ip}|${username.trim().toLowerCase()}`;
    const wait = throttle(key);
    if (wait) return reply.code(429).header('Retry-After', String(wait)).send({ error: `Muitas tentativas. Aguarde ${wait} s e tente de novo.` });
    const checked = auth.verify(username, password);
    if (checked === 'blocked') { store.audit('session.blocked', `Tentativa de acesso de usuário bloqueado: ${username.slice(0, 80)}`); return reply.code(403).send({ error: 'Este usuário está bloqueado. Procure um administrador.' }); }
    if (!checked) { fail(key); store.audit('session.failed', `Senha incorreta para ${username.slice(0, 80).replace(/[^\w.@-]/g, '?')} da origem ${origemAnonima(request.ip)}.`); return reply.code(401).send({ error: 'Usuário ou senha incorretos.' }); }
    failures.delete(key);
    const token = auth.login(checked.id);
    reply.setCookie('fw_session', token, { httpOnly: true, sameSite: 'strict', secure: request.protocol === 'https', path: '/', maxAge: 8 * 3600, priority: 'high' });
    store.audit('session.login', `${checked.name} (${checked.username}) • ${roleLabel[checked.role]} entrou na plataforma.`);
    return { id: checked.id, username: checked.username, name: checked.name, role: checked.role };
  });
  app.post('/api/logout', async (request, reply) => { auth.logout(request.cookies.fw_session); reply.clearCookie('fw_session', { path: '/' }); return { ok: true }; });
  app.get('/api/me', async request => { const u = request.user!; return { id: u.id, username: u.username, name: u.name, role: u.role }; });
  // Gestão de usuários. Administrador: tudo. Gerente: lista e cria apenas técnicos e clientes.
  const requireAdmin = (request: { user: UserInfo | null }) => { if (request.user?.role !== 'administrador') throw Object.assign(new Error('Somente administradores podem fazer esta ação.'), { statusCode: 403 }); };
  const conflictMessage = (error: unknown): never => { const text = error instanceof Error ? error.message : ''; throw new Error(text.includes('users.username') ? 'Este nome de usuário já existe.' : text.includes('users.document') ? 'Este CPF/CNPJ já está cadastrado.' : text); };
  const notFound = () => Object.assign(new Error('Usuário não encontrado.'), { statusCode: 404 });
  const lastAdmin = (target: UserInfo) => target.role === 'administrador' && !target.blocked && auth.activeAdmins().length <= 1;
  app.get('/api/users', async () => ({ users: auth.list() }));
  app.post('/api/users', async (request, reply) => {
    const body = z.object({ username: z.string().trim().max(40), ...userFields, role: roleEnum, password: z.string().max(128) }).parse(request.body);
    const username = normalizeUsername(body.username);
    if (!usernamePattern.test(username)) throw new Error('Usuário: 3 a 40 caracteres (letras, números, ponto, hífen ou sublinhado).');
    if (!passwordStrong(body.password, username)) throw new Error('Senha fraca: use 10+ caracteres com maiúscula, minúscula, número e símbolo, sem espaços.');
    if (request.user!.role !== 'administrador' && !['tecnico', 'cliente'].includes(body.role)) throw Object.assign(new Error('Gerentes criam apenas técnicos e clientes.'), { statusCode: 403 });
    let user: UserInfo;
    try { user = auth.create({ username, name: body.name, document: body.document, role: body.role, password: body.password }); } catch (error) { return conflictMessage(error); }
    store.audit('user.created', `${request.user!.username} criou ${user.username} (${roleLabel[user.role]})`);
    return reply.code(201).send({ user });
  });
  app.patch('/api/users/:id', async request => {
    requireAdmin(request);
    const target = auth.get((request.params as { id: string }).id);
    if (!target) throw notFound();
    const body = z.object({ name: userFields.name.optional(), document: userFields.document.optional(), role: roleEnum.optional(), password: passwordField(target.username).optional() }).parse(request.body);
    if (body.role && body.role !== 'administrador' && lastAdmin(target)) throw new Error('O sistema precisa de pelo menos um administrador ativo.');
    let user: UserInfo;
    try { user = auth.update(target.id, body); } catch (error) { return conflictMessage(error); }
    store.audit('user.updated', `${request.user!.username} alterou ${user.username}${body.role ? ` • perfil ${roleLabel[user.role]}` : ''}${body.password ? ' • senha redefinida' : ''}`);
    return { user };
  });
  app.post('/api/users/:id/block', async request => {
    requireAdmin(request);
    const target = auth.get((request.params as { id: string }).id);
    if (!target) throw notFound();
    const { blocked } = z.object({ blocked: z.boolean() }).parse(request.body);
    if (blocked && target.id === request.user!.id) throw new Error('Você não pode bloquear a própria conta.');
    if (blocked && lastAdmin(target)) throw new Error('O sistema precisa de pelo menos um administrador ativo.');
    const user = auth.setBlocked(target.id, blocked);
    store.audit(blocked ? 'user.blocked' : 'user.unblocked', `${request.user!.username} ${blocked ? 'bloqueou' : 'desbloqueou'} ${user.username}`);
    return { user };
  });
  app.delete('/api/users/:id', async request => {
    requireAdmin(request);
    const target = auth.get((request.params as { id: string }).id);
    if (!target) throw notFound();
    if (target.id === request.user!.id) throw new Error('Você não pode excluir a própria conta.');
    if (lastAdmin(target)) throw new Error('O sistema precisa de pelo menos um administrador ativo.');
    auth.remove(target.id);
    store.audit('user.deleted', `${request.user!.username} excluiu ${target.username} (${roleLabel[target.role]})`);
    return { ok: true };
  });
  app.get('/api/catalog', async () => ({ products: store.products(), sync: folder.summary(), revision: hub.revision }));
  app.get('/api/stream', (request, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, { ...(reply.getHeaders() as Record<string, string>), 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    reply.raw.write('retry: 3000\n\n');
    hub.add(reply.raw, isManagerRole(request.user?.role));
  });
  app.get('/api/admin/folder', async () => folder.state());
  // Logo e ícone: públicos (a tela de login e a aba do navegador precisam deles antes do acesso).
  const brandKind = (value: string): BrandKind => { if (!(brandKinds as readonly string[]).includes(value)) throw Object.assign(new Error('Imagem desconhecida.'), { statusCode: 404 }); return value as BrandKind; };
  app.get('/brand/:kind', async (request, reply) => {
    const image = await readBrand(root, brandKind((request.params as { kind: string }).kind));
    if (!image) return reply.code(404).send({ error: 'Imagem indisponível.' });
    reply.header('ETag', image.etag).header('Cache-Control', 'no-cache').header('Content-Disposition', 'inline').type(image.type);
    if (request.headers['if-none-match'] === image.etag) return reply.code(304).send();
    return image.data;
  });
  app.get('/api/admin/settings', async () => ({
    folder: { dir: folder.dir, defaultDir, custom: store.setting('firmware_dir') !== undefined },
    brand: { logo: { custom: hasCustomBrand(root, 'logo') }, icon: { custom: hasCustomBrand(root, 'icon') } },
  }));
  app.post('/api/admin/brand/:kind', async request => {
    const kind = brandKind((request.params as { kind: string }).kind);
    const part = await request.file();
    if (!part) throw new Error('Nenhuma imagem enviada.');
    const data = await part.toBuffer();
    await saveBrand(root, kind, data);
    store.audit('settings.brand', `${request.user!.username} trocou ${kind === 'logo' ? 'a logo' : 'o ícone'} (${data.length} bytes).`);
    return { ok: true };
  });
  app.delete('/api/admin/brand/:kind', async request => {
    const kind = brandKind((request.params as { kind: string }).kind);
    await resetBrand(root, kind);
    store.audit('settings.brand', `${request.user!.username} restaurou ${kind === 'logo' ? 'a logo' : 'o ícone'} padrão.`);
    return { ok: true };
  });
  // Pasta de firmwares: validada, aplicada na hora (sem reiniciar) e guardada para os próximos starts.
  app.post('/api/admin/settings/folder', async request => {
    const body = z.object({ dir: z.string().max(500).nullable(), create: z.boolean().optional() }).parse(request.body);
    const previous = folder.dir;
    const target = body.dir === null ? defaultDir : await validateFolder(root, body.dir, body.create === true);
    if (target.toLowerCase() === previous.toLowerCase()) { if (body.dir === null) store.setSetting('firmware_dir', null); return { ...folder.state(), custom: store.setting('firmware_dir') !== undefined }; }
    try { await folder.setDir(target); }
    catch (error) { await folder.setDir(previous).catch(() => {}); throw new Error(`Não foi possível monitorar esta pasta: ${error instanceof Error ? error.message : 'erro desconhecido'}`); }
    store.setSetting('firmware_dir', body.dir === null ? null : target);
    store.audit('settings.folder', `${request.user!.username} alterou a pasta de firmwares: ${previous} → ${target}`);
    return { ...folder.state(), custom: store.setting('firmware_dir') !== undefined };
  });
  app.post('/api/admin/folder/scan', async () => { await folder.scan(); return folder.state(); });
  app.get('/api/critical', async () => ({ releases: store.releases().filter(release => release.status === 'published' && release.channel === 'stable' && release.engineeringApproval)
    .sort((a, b) => a.productName.localeCompare(b.productName, 'pt-BR') || semver.rcompare(a.version, b.version)) }));
  app.get('/api/events', async () => ({ events: store.events() }));
  app.get('/api/jlink/companion', async (_request, reply) => {
    const bytes = await readFile(join(root, 'artifacts', 'jlink-companion.zip'));
    reply.type('application/zip').header('Content-Disposition', 'attachment; filename="JLink-Premium-v2.zip"');
    return bytes;
  });
  app.post('/api/check', async (request) => {
    const { reinstall = false, ...parsed } = evidenceSchema.parse(request.body);
    const evidence = parsed as Evidence;
    // O browser não pode declarar unilateralmente qual partição OTA está ativa.
    evidence.active = false;
    const result = checkForUpdate(store.releases(), { ...evidence, reinstall });
    store.audit('device.scanned', `${evidence.chip} • ${result.installed?.productName ?? 'build não identificado'} • ${result.status} • ${evidence.descriptor?.project ?? 'sem descritor'} / ${evidence.descriptor?.version ?? '-'} / ${evidence.descriptor?.elfSha256 ?? '-'} • app=${evidence.appCount ?? '-'} addr=${evidence.partitionAddress ?? '-'}`);
    return result;
  });
  app.post('/api/critical/eligibility', async request => {
    const { releaseId, evidence: rawEvidence, recovery = false } = z.object({ releaseId: z.string().uuid(), evidence: evidenceSchema, recovery: z.boolean().optional() }).parse(request.body);
    const evidence = rawEvidence as Evidence;
    evidence.active = false;
    if ((evidence.appCount ?? 1) !== 1 || evidence.partitionAddress === undefined || !evidence.descriptor?.elfSha256) throw new Error('Faça um scan conclusivo de uma única aplicação ESP32 antes de escolher o firmware de destino.');
    const hash = evidence.descriptor.elfSha256.toLowerCase();
    const releases = store.releases();
    const sources = releases.filter(release => release.status === 'published' && release.channel === 'stable' &&
      release.embedded?.elfSha256 === hash && compatibleChip(evidence.chip, release.chip));
    const known = sources.length ? null : recognizeKnownBuild(releases, evidence);
    if (known) sources.push(known.installed);
    const target = store.get(releaseId);
    if (!target || target.status !== 'published' || target.channel !== 'stable' || !target.engineeringApproval) throw new Error('O pacote escolhido não está aprovado pela engenharia e publicado como estável.');
    if (target.platform !== 'esp' || !target.embedded || !compatibleChip(evidence.chip, target.chip)) throw new Error('O firmware de destino não é compatível com o chip conectado.');
    if (known && target.id !== known.target.id) throw new Error('Este build anterior só pode receber o pacote do horímetro validado para ele.');
    if (!sources.length && recovery && target.productId === '020-horimetro_triel' && target.embedded.project === 'horimeter' &&
        evidence.descriptor.project === 'horimeter' && evidence.descriptor.chipId === target.embedded.chipId &&
        evidence.partitionAddress === target.artifacts.find(artifact => artifact.descriptor)?.address &&
        compatibleChip(evidence.chip, 'esp32')) {
      store.audit('critical.recovery.selected', `Horimetro ${evidence.descriptor.version} / ${hash} → ${target.productName} v${target.version}`);
      return target;
    }
    const families = new Set(sources.map(release => `${release.productId}:${release.hardware.toLowerCase()}`));
    if (families.size !== 1 || new Set(sources.map(release => release.version)).size !== 1) throw new Error('O firmware atualmente instalado não tem uma origem estável única no catálogo. Regravação crítica bloqueada.');
    const source = sources[0];
    if (source.hardware.toLowerCase() !== target.hardware.toLowerCase()) throw new Error(`Revisões de hardware incompatíveis: origem ${source.hardware}, destino ${target.hardware}.`);
    store.audit('critical.target.selected', `${source.productName} v${source.version} → ${target.productName} v${target.version}`);
    return target;
  });
  // Publicar firmware: valida o pacote, grava em FIRMWARE/ e o envia para a fila de engenharia.
  app.post('/api/admin/releases', async (request, reply) => {
    const files = new Map<string, Uint8Array>();
    let metadata: unknown;
    let manifest: unknown;
    let total = 0;
    for await (const part of request.parts()) {
      if (part.type === 'field') {
        if (typeof part.value !== 'string') throw new Error('Campo inválido.');
        if (part.fieldname === 'metadata') { if (metadata) throw new Error('Metadados duplicados.'); metadata = JSON.parse(part.value); }
        if (part.fieldname === 'manifest') { if (manifest) throw new Error('Manifesto duplicado.'); manifest = JSON.parse(part.value); }
      } else {
        const name = safeName(part.filename);
        if (files.has(name)) throw new Error('Arquivo duplicado no envio.');
        const data = await part.toBuffer();
        total += data.length;
        if (total > 64 * 1024 * 1024) throw new Error('O pacote excede 64 MB.');
        files.set(name, data);
      }
    }
    const meta = metadataSchema.parse(metadata);
    const declared = semver.valid((manifest as { version?: string } | undefined)?.version ?? '');
    if (declared && folder.exists(meta.productId, declared, meta.hardware)) throw new Error(`A versão ${declared} já existe na pasta FIRMWARE. Cada versão só pode ter uma pasta.`);
    const release = await addRelease(root, store, meta, manifest, files);
    try {
      const names = new Set((manifest as { files: { file: string }[] }).files.map(item => safeName(item.file)));
      const packageFiles = new Map([...files].filter(([name]) => names.has(name)));
      release.folder = await folder.save({ productId: meta.productId, productName: meta.productName, hardware: meta.hardware, channel: meta.channel, notes: meta.notes }, release.version, manifest, packageFiles);
      store.update(release);
    } catch (error) {
      await folder.remove(release, { purge: true }).catch(() => {});
      throw error;
    }
    store.audit('release.folder.saved', `${release.productName} • ${release.version} • FIRMWARE/${release.folder}`);
    folder.invalidate();
    return reply.code(201).send({ release });
  });
  // Exclusão definitiva do catálogo (área administrativa). Os arquivos vão para .lixeira (fora da pasta monitorada).
  app.delete('/api/admin/releases/:id', async (request, reply) => {
    const release = store.get((request.params as { id: string }).id);
    if (!release) return reply.code(404).send({ error: 'Versão não encontrada.' });
    const { trash } = await folder.remove(release);
    store.audit('release.deleted', `${release.productName} • ${release.version} • HW ${release.hardware}${trash ? ` • cópia em ${trash}` : ''}`);
    return { ok: true, trash };
  });
  app.post('/api/releases/:id/engineering-approve', async request => {
    const release = store.get((request.params as { id: string }).id);
    if (!release || release.status === 'withdrawn') throw new Error('Versão não encontrada ou retirada.');
    if (release.channel === 'stable' && semver.prerelease(release.version)) throw new Error('Versões de pré-lançamento não podem ser aprovadas como estáveis.');
    const targetDirectory = resolve(root, 'repository', release.productId, release.hardware, release.version);
    if (release.status === 'pending') {
      await Promise.all(release.artifacts.map(artifact => readArtifact(root, release, artifact)));
      const stagedDirectory = resolve(root, 'staging', release.productId, release.hardware, release.version);
      await mkdir(dirname(targetDirectory), { recursive: true });
      await rename(stagedDirectory, targetDirectory);
    }
    release.engineeringApproval = { validatedBy: request.user!.username, validatedAt: new Date().toISOString() };
    if (release.status === 'pending') release.status = 'published';
    store.update(release);
    await writeFileAsync(join(targetDirectory, 'release.json'), JSON.stringify(release, null, 2));
    store.audit('release.engineering.approved', `${release.productName} • ${release.version} • validado por ${request.user!.username}`);
    return { release };
  });
  app.post('/api/releases/:id/channel', async (request, reply) => {
    const { id } = request.params as { id: string };
    const { channel } = z.object({ channel: z.enum(['stable', 'beta']) }).parse(request.body);
    const release = store.get(id);
    if (!release || release.status !== 'published') return reply.code(404).send({ error: 'Versão não encontrada ou retirada.' });
    if (channel === 'stable' && semver.prerelease(release.version)) throw new Error('Pré-lançamentos devem permanecer no canal beta.');
    if (channel === 'stable' && !release.engineeringApproval) throw new Error('Aprove o pacote na Gestão de firmwares antes de promovê-lo a estável.');
    release.channel = channel; store.update(release); store.audit('release.channel', `${release.productName} • ${release.version} → ${channel}`);
    return { release };
  });
  app.post('/api/releases/:id/withdraw', async (request, reply) => {
    const release = store.get((request.params as { id: string }).id);
    if (!release) return reply.code(404).send({ error: 'Versão não encontrada.' });
    if (release.status === 'pending') await rm(resolve(root, 'staging', release.productId, release.hardware, release.version), { recursive: true, force: true });
    release.status = 'withdrawn'; store.update(release); store.audit('release.withdrawn', `${release.productName} • ${release.version}`);
    return { release };
  });
  app.get('/api/releases/:id/files/:key', async (request, reply) => {
    const { id, key } = request.params as { id: string; key: string };
    const release = store.get(id);
    if (!release || release.status !== 'published') return reply.code(404).send({ error: 'Versão indisponível.' });
    const artifact = release.artifacts.find(item => item.key === key);
    if (!artifact) return reply.code(404).send({ error: 'Arquivo não encontrado.' });
    const bytes = await readArtifact(root, release, artifact);
    reply.type('application/octet-stream');
    reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(artifact.name)}`);
    reply.header('X-Firmware-SHA256', artifact.sha256);
    store.audit('artifact.downloaded', `${release.productName} • ${release.version} • ${artifact.name}`);
    return bytes;
  });
  app.post('/api/device-events', async request => {
    const data = z.object({ action: z.enum(['flash.started', 'flash.completed', 'flash.failed', 'flash.preflight_failed']), releaseId: z.string().uuid(), message: z.string().max(500).default('') }).parse(request.body);
    const release = store.get(data.releaseId);
    if (!release || release.status !== 'published') throw new Error('Versão indisponível.');
    store.audit(data.action, `${release.productName} • ${release.version} • relato do navegador: ${data.message}`);
    return { ok: true };
  });
  const dist = join(root, 'dist');
  if (existsSync(dist)) {
    await app.register(staticFiles, { root: dist, prefix: '/', cacheControl: false, preCompressed: true, dotfiles: 'deny', index: false,
      setHeaders: (res, path) => { res.header('Cache-Control', /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache'); } });
    app.get('/', (_request, reply) => reply.sendFile('index.html'));
    app.setNotFoundHandler((request, reply) => request.url.startsWith('/api/') ? reply.code(404).send({ error: 'Rota não encontrada.' }) : reply.sendFile('index.html'));
  }
  app.addHook('preClose', async () => { hub.close(); });
  app.addHook('onClose', async () => { folder.stop(); store.close(); });
  return { app, store, folder, hub };
}
