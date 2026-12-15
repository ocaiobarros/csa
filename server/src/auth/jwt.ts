import jwt from "jsonwebtoken";
import { config } from "../config";

export interface TokenPayload {
  sub: string; // user id
  email: string;
  iat?: number; // emitido em (epoch s) — usado p/ revogação por troca de senha (TM-028)
}

export function signToken(payload: TokenPayload): string {
  return jwt.sign(payload, config.jwtSecret, {
    expiresIn: config.jwtExpiresIn as jwt.SignOptions["expiresIn"],
  });
}

export function verifyToken(token: string): TokenPayload | null {
  try {
    const decoded = jwt.verify(token, config.jwtSecret);
    if (typeof decoded === "object" && decoded && "sub" in decoded && "email" in decoded) {
      const p = decoded as jwt.JwtPayload;
      return { sub: String(decoded.sub), email: String(p.email), iat: typeof p.iat === "number" ? p.iat : undefined };
    }
    return null;
  } catch {
    return null;
  }
}
