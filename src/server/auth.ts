import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import type { Passkey, Reader, ReaderStore } from "./readers.ts";

/** A sign-in that was turned down. The message is for the Reader. */
export class AuthError extends Error {
  readonly status: 400 | 401 | 409;
  constructor(message: string, status: 400 | 401 | 409 = 401) {
    super(message);
    this.status = status;
  }
}

/** Signing in with passkeys (docs/adr/0011). Nothing else opens a session. */
export interface Auth {
  /** The browser finds the passkey itself, so nobody types who they are. */
  loginOptions(): Promise<PublicKeyCredentialRequestOptionsJSON>;
  /** Returns the secret of the new session. */
  login(response: AuthenticationResponseJSON): Promise<string>;
  inviteOptions(token: string): Promise<{ name: string; options: PublicKeyCredentialCreationOptionsJSON }>;
  /** Adds the passkey, uses up the Invite, and returns the secret of the new session. */
  acceptInvite(token: string, response: RegistrationResponseJSON, label: string): Promise<string>;
  /** For a Reader who is signed in and wants another passkey. */
  passkeyOptions(reader: Reader): Promise<PublicKeyCredentialCreationOptionsJSON>;
  addPasskey(reader: Reader, response: RegistrationResponseJSON, label: string): Promise<void>;
}

const CHALLENGE_MS = 5 * 60_000;
/** EdDSA, ES256 and RS256: every device has one of them, and none needs an experimental part of Node. */
const ALGORITHMS = [-8, -7, -257];
/** Anyone can ask for a challenge, so the oldest ones make room. */
const CHALLENGES_KEPT = 10_000;
const NO_INVITE = "This invite was already used or has run out. Ask for a new one.";

export function passkeyAuth(readers: ReaderStore, publicUrl: string): Auth {
  const { origin, hostname } = new URL(publicUrl);
  /** Each answers once. `subject` is the Reader it was made for, null for a login. */
  const challenges = new Map<string, { subject: string | null; expires: number }>();

  function remember(challenge: string, subject: string | null): void {
    challenges.set(challenge, { subject, expires: Date.now() + CHALLENGE_MS });
    if (challenges.size > CHALLENGES_KEPT) challenges.delete(challenges.keys().next().value!);
  }

  /** The challenge a response answers, as long as this app asked it for this purpose. */
  function answered(response: { response?: { clientDataJSON?: string } }, subject: string | null): string {
    let challenge: unknown;
    try {
      challenge = JSON.parse(Buffer.from(response.response!.clientDataJSON!, "base64url").toString()).challenge;
    } catch {
      throw new AuthError("The browser sent something that isn't a passkey.", 400);
    }
    const known = challenges.get(challenge as string);
    challenges.delete(challenge as string);
    if (!known || known.expires < Date.now() || known.subject !== subject) throw new AuthError("That took too long. Try again.");
    return challenge as string;
  }

  async function registrationOptions(reader: Reader): Promise<PublicKeyCredentialCreationOptionsJSON> {
    const options = await generateRegistrationOptions({
      rpName: "Books",
      rpID: hostname,
      userName: reader.name,
      userDisplayName: reader.name,
      userID: new TextEncoder().encode(reader.id),
      timeout: CHALLENGE_MS,
      supportedAlgorithmIDs: ALGORITHMS,
      excludeCredentials: readers.passkeys(reader.id).map(({ id, transports }) => ({ id, transports })),
      // It is the only thing asked for at sign-in: it must be findable without a name, and locked by the device.
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    remember(options.challenge, reader.id);
    return options;
  }

  async function verified(reader: Reader, response: RegistrationResponseJSON, label: string): Promise<Omit<Passkey, "createdAt" | "lastUsedAt">> {
    const expectedChallenge = answered(response, reader.id);
    const { registrationInfo } = await verifyRegistrationResponse({
      response,
      expectedChallenge,
      expectedOrigin: origin,
      expectedRPID: hostname,
      requireUserVerification: true,
      supportedAlgorithmIDs: ALGORITHMS,
    }).catch(refuse);
    if (!registrationInfo) return refuse();
    const { id, publicKey, counter, transports = [] } = registrationInfo.credential;
    if (readers.passkey(id)) throw new AuthError("This passkey was already added.", 409);
    return { id, readerId: reader.id, publicKey, counter, transports, label };
  }

  return {
    async loginOptions() {
      const options = await generateAuthenticationOptions({ rpID: hostname, userVerification: "required", timeout: CHALLENGE_MS });
      remember(options.challenge, null);
      return options;
    },

    async login(response) {
      const expectedChallenge = answered(response, null);
      const passkey = readers.passkey(String(response.id));
      if (!passkey) throw new AuthError("This passkey isn't known here. It may have been removed.");
      const { verified, authenticationInfo } = await verifyAuthenticationResponse({
        response,
        expectedChallenge,
        expectedOrigin: origin,
        expectedRPID: hostname,
        credential: { id: passkey.id, publicKey: passkey.publicKey, counter: passkey.counter },
        requireUserVerification: true,
      }).catch(refuse);
      if (!verified) return refuse();
      readers.usedPasskey(passkey.id, authenticationInfo.newCounter);
      return readers.startSession(passkey.id);
    },

    async inviteOptions(token) {
      const reader = readers.invited(token);
      if (!reader) throw new AuthError(NO_INVITE);
      return { name: reader.name, options: await registrationOptions(reader) };
    },

    async acceptInvite(token, response, label) {
      const reader = readers.invited(token);
      if (!reader) throw new AuthError(NO_INVITE);
      const passkey = await verified(reader, response, label);
      if (!readers.redeem(token)) throw new AuthError(NO_INVITE);
      readers.addPasskey(passkey);
      return readers.startSession(passkey.id);
    },

    passkeyOptions: registrationOptions,
    async addPasskey(reader, response, label) {
      readers.addPasskey(await verified(reader, response, label));
    },
  };
}

function refuse(error?: unknown): never {
  if (error) console.error(`Passkey refused: ${error instanceof Error ? error.message : error}`);
  throw new AuthError("The passkey could not be checked. Try again.");
}
