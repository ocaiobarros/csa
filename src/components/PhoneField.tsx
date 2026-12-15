import PhoneInput, { getCountryCallingCode } from "react-phone-number-input";
import flags from "react-phone-number-input/flags";
import ptBR from "react-phone-number-input/locale/pt-BR.json";
import "react-phone-number-input/style.css";
import { ChevronDown, Globe } from "lucide-react";
import { cn } from "@/lib/utils";

// Campo de telefone internacional (react-phone-number-input + libphonenumber-js).
// - Seletor de país com BANDEIRA + código DDI (ex.: 🇧🇷 +55).
// - Busca/rolagem pela lista via <select> nativo (typeahead do SO).
// - Campo limpo: mostra só DDD + número no formato do país (máscara dinâmica).
// - Valor controlado já em E.164 (ex.: +5567999999999).
// As bandeiras são empacotadas localmente (flags), sem CDN externo.

type CountryCode = Parameters<typeof getCountryCallingCode>[0];

interface CountrySelectProps {
  value?: CountryCode;
  onChange: (value?: CountryCode) => void;
  options: Array<{ value?: CountryCode; label: string }>;
  iconComponent: React.ComponentType<{ country?: string; label?: string }>;
  disabled?: boolean;
}

// Seletor customizado: bandeira + "+DDI" + chevron, com <select> nativo
// transparente por cima (mantém acessibilidade, rolagem e busca por digitação).
function CountrySelect({ value, onChange, options, iconComponent: Icon, disabled }: CountrySelectProps) {
  const callingCode = value ? `+${getCountryCallingCode(value)}` : "";
  return (
    <div className="relative flex items-center gap-1.5 border-r border-input pr-2">
      <span className="flex h-4 w-6 items-center justify-center overflow-hidden rounded-[2px]">
        {value ? <Icon country={value} label={value} /> : <Globe className="h-4 w-4 text-muted-foreground" />}
      </span>
      <span className="text-sm font-semibold tabular-nums text-foreground">{callingCode || "Intl"}</span>
      <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden />
      <select
        aria-label="País"
        disabled={disabled}
        value={value ?? ""}
        onChange={(e) => onChange((e.target.value || undefined) as CountryCode | undefined)}
        className="absolute inset-0 cursor-pointer opacity-0"
      >
        {options.map((o) => (
          <option key={o.value ?? "ZZ"} value={o.value ?? ""}>
            {o.label}
            {o.value ? ` +${getCountryCallingCode(o.value)}` : ""}
          </option>
        ))}
      </select>
    </div>
  );
}

interface PhoneFieldProps {
  id?: string;
  value?: string;
  onChange: (value?: string) => void;
  invalid?: boolean;
  disabled?: boolean;
}

export function PhoneField({ id, value, onChange, invalid, disabled }: PhoneFieldProps) {
  return (
    <PhoneInput
      id={id}
      value={value}
      onChange={onChange}
      defaultCountry="BR"
      labels={ptBR}
      flags={flags}
      countrySelectComponent={CountrySelect}
      disabled={disabled}
      placeholder="11 99999-9999"
      className={cn(
        "tm-phone flex h-10 w-full items-center gap-2 rounded-md border bg-background px-3 text-sm transition-colors",
        "focus-within:outline-none focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2",
        invalid ? "border-destructive focus-within:ring-destructive" : "border-input",
        disabled && "cursor-not-allowed opacity-60",
      )}
    />
  );
}
