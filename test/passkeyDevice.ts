/** A passkey device in software: just enough WebAuthn to sign up and sign in the way a browser does. */
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest();
const base64url = (data: Buffer) => data.toString("base64url");

const PRESENT = 0x01;
const VERIFIED = 0x04;
const NEW_KEY = 0x40;

export class PasskeyDevice {
  readonly id = randomBytes(16);
  readonly origin: string;
  /** Off to act like a device that didn't ask for a finger, a face or a PIN. */
  verifies = true;
  private readonly keys: { publicKey: KeyObject; privateKey: KeyObject } = generateKeyPairSync("ec", { namedCurve: "P-256" });

  constructor(origin: string) {
    this.origin = origin;
  }

  private flags = (more = 0) => PRESENT | (this.verifies ? VERIFIED : 0) | more;
  private clientData = (type: string, challenge: string) => Buffer.from(JSON.stringify({ type, challenge, origin: this.origin, crossOrigin: false }));
  private authData(rpId: string, flags: number): Buffer {
    return Buffer.concat([sha256(rpId), Buffer.from([flags]), Buffer.alloc(4)]);
  }
  private answer = (response: object) => ({ id: base64url(this.id), rawId: base64url(this.id), type: "public-key", clientExtensionResults: {}, response });

  create({ challenge, rp }: { challenge: string; rp: { id?: string } }): object {
    const { x, y } = this.keys.publicKey.export({ format: "jwk" });
    const cose = Buffer.concat([Buffer.from("a5010203262001215820", "hex"), Buffer.from(x!, "base64url"), Buffer.from("225820", "hex"), Buffer.from(y!, "base64url")]);
    const authData = Buffer.concat([this.authData(rp.id!, this.flags(NEW_KEY)), Buffer.alloc(16), Buffer.from([0, this.id.length]), this.id, cose]);
    const text = (value: string) => Buffer.concat([Buffer.from([0x60 + value.length]), Buffer.from(value)]);
    const attestation = Buffer.concat([
      Buffer.from([0xa3]), text("fmt"), text("none"), text("attStmt"), Buffer.from([0xa0]), text("authData"), Buffer.from([0x58, authData.length]), authData,
    ]);
    return this.answer({ clientDataJSON: base64url(this.clientData("webauthn.create", challenge)), attestationObject: base64url(attestation), transports: ["internal"] });
  }

  get({ challenge, rpId }: { challenge: string; rpId?: string }): object {
    const clientData = this.clientData("webauthn.get", challenge);
    const authData = this.authData(rpId!, this.flags());
    const signature = sign("sha256", Buffer.concat([authData, sha256(clientData)]), this.keys.privateKey);
    return this.answer({ clientDataJSON: base64url(clientData), authenticatorData: base64url(authData), signature: base64url(signature) });
  }
}

/** One browser: keeps its session cookie and says which page it is on. */
export class Browser {
  readonly base: string;
  readonly origin: string;
  cookie = "";

  constructor(base: string, origin: string) {
    this.base = base;
    this.origin = origin;
  }

  fetch = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const response = await fetch(this.base + path, { ...init, headers: { origin: this.origin, cookie: this.cookie, ...(init.headers as Record<string, string>) } });
    const [set] = response.headers.getSetCookie();
    if (set) this.cookie = set.split(";")[0]!;
    return response;
  };
  send = (method: string, path: string, body?: unknown) =>
    this.fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

  async acceptInvite(invite: string, device: PasskeyDevice): Promise<Response> {
    const asked = await this.send("POST", "/api/auth/invite/options", { invite });
    if (!asked.ok) return asked;
    const { options } = (await asked.json()) as { options: Parameters<PasskeyDevice["create"]>[0] };
    return this.send("POST", "/api/auth/invite", { invite, response: device.create(options) });
  }

  async signIn(device: PasskeyDevice): Promise<Response> {
    const options = (await (await this.send("POST", "/api/auth/login/options")).json()) as Parameters<PasskeyDevice["get"]>[0];
    return this.send("POST", "/api/auth/login", { response: device.get(options) });
  }
}
