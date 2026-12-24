import { S3Client } from "@aws-sdk/client-s3";
import { createTransport } from "nodemailer";
import { address, days, secretKey } from "@olanva/config";
import { outgoing, type Outgoing } from "@olanva/outgoing";
import type { Mailer } from "./alerts.js";

export function env(name: string): string {
  const v = process.env[name];
  if (!v) {
    process.stderr.write(`${name} is not set\n`);
    process.exit(1);
  }
  return v;
}

// Where people open the console, or nothing when it isn't set.
export function publicUrlFromEnv(): string {
  const v = process.env["OLANVA_PUBLIC_URL"];
  try {
    return v ? address("OLANVA_PUBLIC_URL", v, true) : "";
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    process.exit(1);
  }
}

// Credentials come from the standard AWS variables.
export function s3FromEnv(): S3Client {
  return new S3Client({
    ...(process.env["S3_ENDPOINT"] ? { endpoint: process.env["S3_ENDPOINT"], forcePathStyle: true } : {}),
    region: process.env["S3_REGION"] ?? "us-east-1",
  });
}

// Alerts by email when OLANVA_SMTP_URL is set.
export function mailerFromEnv(): Mailer | undefined {
  const url = process.env["OLANVA_SMTP_URL"];
  if (!url) return undefined;
  const from = process.env["OLANVA_MAIL_FROM"];
  if (!from) {
    process.stderr.write("OLANVA_SMTP_URL is set but OLANVA_MAIL_FROM is not\n");
    process.exit(1);
  }
  // One that goes silent is given up on soon, as every alert waits its turn behind the one being sent.
  const transport = createTransport({
    url,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  return async (to, subject, text, html) => {
    await transport.sendMail({ from, to, subject, text, ...(html && { html }) });
  };
}

// How long events, the raw log and what audiences look at are kept. 0 keeps the first two for good.
export function retentionFromEnv() {
  const of = (name: string, least: 0 | 1) => days(name, process.env[name], least);
  try {
    return {
      events: of("OLANVA_EVENT_RETENTION_DAYS", 0),
      raw: of("OLANVA_RAW_RETENTION_DAYS", 0),
      rollups: of("OLANVA_ROLLUP_DAYS", 1),
    };
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    process.exit(1);
  }
}

// B390: how what was typed in the console is reached.
export function outgoingFromEnv(): Outgoing {
  try {
    return outgoing(process.env["OLANVA_PRIVATE_HOSTS"]);
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    process.exit(1);
  }
}

export function secretKeyFromEnv(): Buffer {
  try {
    return secretKey(process.env["OLANVA_SECRET_KEY"]);
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    process.exit(1);
  }
}
