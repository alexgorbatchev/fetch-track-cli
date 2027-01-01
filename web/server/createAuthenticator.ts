import { ADMIN_USERNAME } from "./constants.ts";
import type { IAuthenticator } from "./types.ts";

interface IBasicCredentials {
  username: string;
  password: string;
}

function digest(value: string): Uint8Array {
  return new Bun.CryptoHasher("sha256").update(value).digest();
}

function areEqualConstantTime(left: string, right: string): boolean {
  const leftDigest = digest(left);
  const rightDigest = digest(right);
  let difference = 0;
  for (let index = 0; index < leftDigest.length; index += 1) {
    const leftByte = leftDigest[index];
    const rightByte = rightDigest[index];
    if (leftByte === undefined || rightByte === undefined) {
      difference |= 1;
      continue;
    }
    difference |= leftByte ^ rightByte;
  }
  return difference === 0;
}

function decodeBasicCredentials(header: string): IBasicCredentials | null {
  const match = /^Basic\s+([A-Za-z0-9+/]+={0,2})$/i.exec(header.trim());
  if (match === null) return null;
  const encoded = match[1];
  if (encoded === undefined) return null;
  const decoded = Buffer.from(encoded, "base64").toString("utf8");
  const separatorIndex = decoded.indexOf(":");
  if (separatorIndex < 0) return null;
  return {
    username: decoded.slice(0, separatorIndex),
    password: decoded.slice(separatorIndex + 1),
  };
}

function authenticationChallenge(): Response {
  return Response.json(
    { error: "Authentication required" },
    {
      status: 401,
      headers: {
        "WWW-Authenticate": 'Basic realm="fetch-track", charset="UTF-8"',
        "Cache-Control": "no-store",
      },
    },
  );
}

export function createAuthenticator(password: string | undefined): IAuthenticator {
  const configuredPassword = password === undefined || password.length === 0 ? undefined : password;
  return {
    rejectUnauthorized(request: Request): Response | null {
      if (configuredPassword === undefined) return null;
      const header = request.headers.get("authorization");
      if (header === null) return authenticationChallenge();
      const credentials = decodeBasicCredentials(header);
      if (credentials === null) return authenticationChallenge();
      const isUsernameValid = areEqualConstantTime(credentials.username, ADMIN_USERNAME);
      const isPasswordValid = areEqualConstantTime(credentials.password, configuredPassword);
      if (isUsernameValid && isPasswordValid) return null;
      return authenticationChallenge();
    },
  };
}
