import { S3Client } from "@aws-sdk/client-s3";
import { secretKey } from "@fluxwren/config";

export function env(name: string): string {
  const v = process.env[name];
  if (!v) {
    process.stderr.write(`${name} is not set\n`);
    process.exit(1);
  }
  return v;
}

// Credentials come from the standard AWS variables.
export function s3FromEnv(): S3Client {
  return new S3Client({
    ...(process.env["S3_ENDPOINT"] ? { endpoint: process.env["S3_ENDPOINT"], forcePathStyle: true } : {}),
    region: process.env["S3_REGION"] ?? "us-east-1",
  });
}

export function secretKeyFromEnv(): Buffer {
  try {
    return secretKey(process.env["FW_SECRET_KEY"]);
  } catch (err) {
    process.stderr.write(`${(err as Error).message}\n`);
    process.exit(1);
  }
}
