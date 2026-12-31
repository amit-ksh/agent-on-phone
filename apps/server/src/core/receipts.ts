import { SignJWT, exportJWK, generateKeyPair, importJWK, jwtVerify, type JWK, type CryptoKey } from 'jose';
import { one, run } from '../db/index.ts';
import { publicUrl, config } from '../config.ts';

/**
 * Approval receipts: short-lived ES256 JWTs proving the user approved one exact action hash.
 * The key pair is generated on first boot and kept in the kv table; public keys are served at /.well-known/jwks.json.
 */
interface Keys { privateKey: CryptoKey; publicJwk: JWK; kid: string }
let keys: Promise<Keys> | undefined;
/** Made once, also when the first two approvals ever come at the same moment. */
const loadKeys = () => (keys ??= readOrMakeKeys().catch((e) => { keys = undefined; throw e; }));

async function readOrMakeKeys(): Promise<Keys> {
  const row = one<{ value: string }>("SELECT value FROM kv WHERE key = 'receipt_keys'");
  let priv: JWK, pub: JWK;
  if (row) ({ priv, pub } = JSON.parse(row.value));
  else {
    const kp = await generateKeyPair('ES256', { extractable: true });
    priv = await exportJWK(kp.privateKey);
    pub = await exportJWK(kp.publicKey);
    const kid = `k${Date.now().toString(36)}`;
    priv.kid = pub.kid = kid;
    run("INSERT INTO kv (key, value) VALUES ('receipt_keys', ?)", JSON.stringify({ priv, pub }));
  }
  return { privateKey: (await importJWK(priv, 'ES256')) as CryptoKey, publicJwk: { ...pub, alg: 'ES256', use: 'sig' }, kid: pub.kid! };
}

const issuer = () => (config.PUBLIC_BASE_URL ? publicUrl('') : 'Agent-O-Phone');

export async function issueReceipt(c: { userId: string; agentId: string | null; actionHash: string; tier: string; approvedVia: string[]; ttlSeconds?: number }) {
  const k = await loadKeys();
  return new SignJWT({ agent_id: c.agentId, action_hash: c.actionHash, tier: c.tier, approved_via: c.approvedVia })
    .setProtectedHeader({ alg: 'ES256', kid: k.kid, typ: 'JWT' })
    .setSubject(c.userId)
    .setIssuer(issuer())
    .setIssuedAt()
    .setExpirationTime(`${c.ttlSeconds ?? 900}s`)
    .sign(k.privateKey);
}

/** `standing`: a yes that counts for weeks (regular calls). The server's address may change meanwhile; its key doesn't. */
export async function verifyReceipt(token: string, expectedHash: string, o: { standing?: boolean } = {}) {
  const k = await loadKeys();
  const { payload } = await jwtVerify(token, await importJWK(k.publicJwk, 'ES256'), o.standing ? {} : { issuer: issuer() });
  if (payload.action_hash !== expectedHash) throw new Error('receipt does not match this action');
  return payload;
}

export async function jwks() {
  return { keys: [(await loadKeys()).publicJwk] };
}
