import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';

export interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: Buffer;
}

type SigningKey = Parameters<SignJWT['sign']>[0];

type Handler = (req: IncomingMessage, res: ServerResponse, body: Buffer) => void | Promise<void>;

/**
 * A stand-in for the hosted auth service on 127.0.0.1: it publishes a JWKS of P-256 keys made
 * here, signs ES256 tokens with them, counts key reads, and answers other paths with `handler`
 * after recording each request.
 */
export class FakeIssuer {
  readonly tenant = 'tn_test';
  issuer = '';
  jwksReads = 0;
  readonly requests: RecordedRequest[] = [];
  handler: Handler = (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  };
  private server?: Server;
  private keys: Array<{ kid: string; privateKey: SigningKey; jwk: JWK }> = [];

  async start(): Promise<this> {
    await this.addKey('key-1');
    this.server = createServer(async (req, res) => {
      if (req.url === `/t/${this.tenant}/.well-known/jwks.json`) {
        this.jwksReads++;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ keys: this.keys.map((k) => k.jwk) }));
        return;
      }
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = Buffer.concat(chunks);
        this.requests.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
        await this.handler(req, res, body);
      } catch {
        // The proxy cut the request off (a body over its limit, a visitor gone): as a real service, drop it
        res.destroy();
      }
    });
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    this.issuer = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/t/${this.tenant}`;
    return this;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }

  /** Publishes a new signing key. */
  async addKey(kid: string): Promise<void> {
    const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
    this.keys.push({ kid, privateKey: privateKey as SigningKey, jwk: { ...(await exportJWK(publicKey)), kid, alg: 'ES256', use: 'sig' } });
  }

  /** An ES256 access token as the service issues one. `kid` may name a key that isn't published (`unpublished`). */
  async token(claims: Record<string, unknown> = {}, options: { kid?: string; sub?: string; expiresIn?: string; unpublished?: boolean } = {}): Promise<string> {
    let key = this.keys.find((k) => k.kid === (options.kid ?? this.keys[this.keys.length - 1].kid));
    if (options.unpublished || !key) {
      const { privateKey } = await generateKeyPair('ES256');
      key = { kid: options.kid ?? 'unpublished', privateKey: privateKey as SigningKey, jwk: {} };
    }
    const jwt = new SignJWT({ role: 'authenticated', session_id: 'session-1', email: 'ada@example.com', aal: 'aal1', ...claims })
      .setProtectedHeader({ alg: 'ES256', kid: key.kid, typ: 'JWT' })
      .setIssuer(this.issuer)
      .setAudience(this.tenant)
      .setSubject(options.sub ?? 'user-1')
      .setIssuedAt();
    if (claims.exp === undefined) jwt.setExpirationTime(options.expiresIn ?? '1h');
    return jwt.sign(key.privateKey);
  }
}

/** A JWT signed with HS256 (a shared secret), or with no signature at all (`alg: none`). */
export function unsafeToken(alg: 'HS256' | 'none', payload: Record<string, unknown>, kid = 'key-1'): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const head = `${encode({ alg, kid, typ: 'JWT' })}.${encode(payload)}`;
  if (alg === 'none') return `${head}.`;
  return `${head}.${createHmac('sha256', 'a-shared-secret-anyone-could-know').update(head).digest('base64url')}`;
}
