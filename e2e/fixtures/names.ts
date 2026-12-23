import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer as createHttps } from "node:https";
import { connect, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";

// Real names over https, all answered here, for what a browser treats differently on localhost, such as
// cookies shared between two names. Give proxy to a browser context with ignoreHTTPSErrors.
export async function underNames(
  names: string[],
  fetch: (req: Request, host: string) => Response | Promise<Response>,
): Promise<{ proxy: { server: string }; close: () => Promise<void> }> {
  const dir = mkdtempSync(join(tmpdir(), "olanva-names-"));
  const [key, cert] = [join(dir, "key.pem"), join(dir, "cert.pem")];
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "2",
      "-subj",
      `/CN=${names[0]}`,
      "-addext",
      `subjectAltName=${names.map((n) => `DNS:${n}`).join(",")}`,
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "ignore" },
  );
  const tls = { key: readFileSync(key), cert: readFileSync(cert) };
  rmSync(dir, { recursive: true });
  const site = serve({
    fetch: (req) => fetch(req, (req.headers.get("host") ?? "").replace(/:\d+$/, "")),
    port: 0,
    hostname: "127.0.0.1",
    createServer: createHttps,
    serverOptions: tls,
  });
  await new Promise((r) => site.once("listening", r));
  const open = new Set<Socket>();
  const proxy = createHttp((_, res) => res.writeHead(502).end());
  proxy.on("connect", (req, from: Socket) => {
    // Nothing but these names gets anywhere.
    if (!names.includes((req.url ?? "").replace(/:\d+$/, "")))
      return void from.end("HTTP/1.1 502 Unknown name\r\n\r\n");
    const to = connect((site.address() as AddressInfo).port, "127.0.0.1", () => {
      from.write("HTTP/1.1 200 OK\r\n\r\n");
      from.pipe(to).pipe(from);
    });
    for (const s of [from, to]) {
      open.add(s);
      s.on("error", () => s.destroy()).on("close", () => open.delete(s));
    }
  });
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
  return {
    proxy: { server: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}` },
    close: async () => {
      for (const s of open) s.destroy();
      await Promise.all([new Promise((r) => proxy.close(r)), new Promise((r) => site.close(r))]);
    },
  };
}
