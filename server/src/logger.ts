import pino from "pino";
import { config } from "./config";

// Logger estruturado (JSON). Em produção o systemd/journald captura stdout.
export const logger = pino({
  level: process.env.LOG_LEVEL || (config.env === "production" ? "info" : "debug"),
  // Nunca logar segredos: redaction de campos sensíveis por caminho.
  redact: {
    paths: [
      "password",
      "password_hash",
      "*.password",
      "*.password_hash",
      "authorization",
      "headers.authorization",
      "req.headers.authorization",
      "*.access_token",
      "*.api_key",
    ],
    censor: "[REDACTED]",
  },
});
