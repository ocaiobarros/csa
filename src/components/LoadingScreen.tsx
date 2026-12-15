import { Logo } from "@/components/Logo";

export const LoadingScreen = () => {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background">
      <div className="flex flex-col items-center gap-6">
        <div className="relative">
          <div className="h-16 w-16 rounded-full border-4 border-muted animate-spin border-t-primary" />
          <div className="absolute inset-0 flex items-center justify-center">
            <img src="/brand/capivara-mark.png" alt="CSA-Infra+ Money" className="h-8 w-8" />
          </div>
        </div>
        <div className="flex flex-col items-center gap-1 text-center">
          <Logo variant="inline" size="sm" />
          <p className="text-sm text-muted-foreground">Carregando...</p>
        </div>
      </div>
    </div>
  );
};
