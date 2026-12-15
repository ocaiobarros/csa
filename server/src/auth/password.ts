import bcrypt from "bcryptjs";

// bcryptjs é JS puro (sem compilação nativa) — instala sem build-essential,
// o que mantém o install.sh simples e robusto no Debian.
const ROUNDS = 12;

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, ROUNDS);
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  try {
    return await bcrypt.compare(plain, hash);
  } catch {
    return false;
  }
}
