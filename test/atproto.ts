/**
 * A small atproto network on this machine: a directory of accounts, and the server they sign in at. It answers what
 * the login library asks and leaves out what a real server checks (proofs of possession, scopes).
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { Network } from "../src/server/atproto.ts";
import type { Browser } from "./browser.ts";

export interface FakeAtproto {
  network: Network;
  /** Makes an account and returns its DID. */
  account(handle: string): string;
  /** Another server that says it speaks for accounts it doesn't have. */
  tokensFor?: string;
  /** Paths asked for, to see what an app does. */
  asked: string[];
  revoked: number;
  /** Signs in like a person does: names an account, agrees on its server (as `as`, if given), and comes back. */
  signIn(browser: Browser, handle: string, options?: { as?: string; deny?: boolean; returnIn?: Browser }): Promise<Response>;
  close(): void;
}

export async function fakeAtproto(): Promise<FakeAtproto> {
  const dids = new Map<string, string>();
  const requests = new Map<string, URLSearchParams>();
  const codes = new Map<string, { did: string; challenge: string }>();
  let url = "";

  const server = createServer(async (request, response) => {
    const { pathname: path, searchParams } = new URL(request.url!, url);
    const pathname = decodeURIComponent(path);
    fake.asked.push(pathname);
    let text = "";
    for await (const chunk of request) text += chunk;
    const form = new URLSearchParams(text);
    const answer = (body: unknown, status = 200) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

    if (pathname === "/xrpc/com.atproto.identity.resolveHandle") {
      const did = dids.get(searchParams.get("handle")!);
      return did ? answer({ did }) : answer({ error: "InvalidRequest", message: "Unable to resolve handle" }, 400);
    }
    if (pathname.startsWith("/did:plc:")) {
      const did = pathname.slice(1);
      const handle = [...dids].find(([, known]) => known === did)?.[0];
      if (!handle) return answer({}, 404);
      return answer({ id: did, alsoKnownAs: [`at://${handle}`], service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: url }] });
    }
    if (pathname === "/.well-known/oauth-protected-resource") return answer({ resource: url, authorization_servers: [url] });
    if (pathname === "/.well-known/oauth-authorization-server") {
      return answer({
        issuer: url,
        authorization_endpoint: `${url}/authorize`,
        token_endpoint: `${url}/token`,
        revocation_endpoint: `${url}/revoke`,
        pushed_authorization_request_endpoint: `${url}/par`,
        require_pushed_authorization_requests: true,
        scopes_supported: ["atproto"],
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        token_endpoint_auth_methods_supported: ["none"],
        code_challenge_methods_supported: ["S256"],
        dpop_signing_alg_values_supported: ["ES256"],
        authorization_response_iss_parameter_supported: true,
        client_id_metadata_document_supported: true,
      });
    }
    if (pathname === "/par") {
      const request_uri = `urn:ietf:params:oauth:request_uri:${randomBytes(8).toString("hex")}`;
      requests.set(request_uri, form);
      return answer({ request_uri, expires_in: 90 }, 201);
    }
    if (pathname === "/token") {
      const code = codes.get(form.get("code")!);
      codes.delete(form.get("code")!);
      const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
      if (!code || code.challenge !== challenge) return answer({ error: "invalid_grant" }, 400);
      return answer({ access_token: "test", token_type: "DPoP", scope: "atproto", expires_in: 300, sub: fake.tokensFor ?? code.did });
    }
    if (pathname === "/revoke") fake.revoked++;
    return answer({});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://localhost:${(server.address() as { port: number }).port}`;

  const fake: FakeAtproto = {
    network: { plcDirectoryUrl: url, handleResolver: url },
    asked: [],
    revoked: 0,
    account(handle) {
      const did = `did:plc:${[...randomBytes(24)].map((byte) => "abcdefghijklmnopqrstuvwxyz234567"[byte % 32]).join("")}`;
      dids.set(handle, did);
      return did;
    },
    async signIn(browser, handle, { as = handle, deny = false, returnIn = browser } = {}) {
      const begun = await browser.send("POST", "/api/auth/login", { handle });
      if (!begun.ok) return begun;
      const { url: page } = (await begun.json()) as { url: string };
      const asked = requests.get(new URL(page).searchParams.get("request_uri")!)!;
      const back = new URLSearchParams({ iss: url, state: asked.get("state")! });
      if (deny) back.set("error", "access_denied");
      else {
        const code = randomBytes(8).toString("hex");
        codes.set(code, { did: dids.get(as.replace(/^@/, ""))!, challenge: asked.get("code_challenge")! });
        back.set("code", code);
      }
      return returnIn.fetch(`${new URL(asked.get("redirect_uri")!).pathname}?${back}`);
    },
    close() {
      server.close();
      // The login library keeps its connections open.
      server.closeAllConnections();
    },
  };
  return fake;
}
