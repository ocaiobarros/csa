import { useState } from "react";

/**
 * Banner de marca na home: exibe a arte publicitária (capivara, app,
 * ecobag, skyline de Campo Grande) em formato panorâmico 16:9.
 *
 * O arquivo deve ficar em `public/hero-home.png` (ou .webp/.jpg — ajuste o src).
 * Enquanto ele não existir, o `onError` esconde o banner por completo: a home
 * nunca mostra uma imagem quebrada. Assim que o arquivo for adicionado e o site
 * recompilado, o banner aparece automaticamente.
 */
export function BrandHeroBanner() {
  const [failed, setFailed] = useState(false);
  if (failed) return null;

  return (
    <div className="mx-auto mt-10 w-full max-w-5xl overflow-hidden rounded-2xl border border-border/60 shadow-lg">
      {/* WebP (leve) com fallback PNG; onError esconde tudo se faltar o arquivo */}
      <picture>
        <source srcSet="/hero-home.webp" type="image/webp" />
        <img
          src="/hero-home.png"
          alt="CSA-Infra+ Money — seu assessor financeiro no WhatsApp"
          className="aspect-video w-full object-cover"
          loading="lazy"
          onError={() => setFailed(true)}
        />
      </picture>
    </div>
  );
}
