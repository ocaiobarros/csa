// Cliente da API nativa do CSA-Infra+ Money (frontend).
// Guarda o JWT em localStorage e notifica assinantes em mudanças de sessão.

const BASE = (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/$/, "") ?? "";
const TOKEN_KEY = "csa_infra_token";

let token: string | null = localStorage.getItem(TOKEN_KEY);
const listeners = new Set<(token: string | null) => void>();

function setToken(next: string | null): void {
  token = next;
  if (next) localStorage.setItem(TOKEN_KEY, next);
  else localStorage.removeItem(TOKEN_KEY);
  listeners.forEach((cb) => cb(next));
}

export function getToken(): string | null {
  return token;
}

export function onAuthChange(cb: (token: string | null) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export class ApiError extends Error {
  status: number;
  data: unknown;
  constructor(message: string, status: number, data: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.data = data;
  }
}

interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  auth?: boolean;
}

async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const { method = "GET", body, auth = true } = opts;
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (auth && token) headers["Authorization"] = `Bearer ${token}`;

  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const text = await res.text();
  const data = text ? JSON.parse(text) : null;

  if (!res.ok) {
    // Sessão expirada/ inválida → limpa token para forçar re-login.
    if (res.status === 401 && auth) setToken(null);
    const message = (data && (data.error as string)) || res.statusText || "Erro de rede";
    throw new ApiError(message, res.status, data);
  }
  return data as T;
}

// ---------- Tipos ----------
export interface AuthUser {
  id: string;
  email: string;
}
export type TaskStatus = "pending" | "doing" | "done";
export interface Task {
  id: string;
  project_id: string | null;
  project_name?: string | null;
  title: string;
  description: string | null;
  status: TaskStatus;
  due_at: string | null;
  created_at: string;
  updated_at: string;
}
/** Campos de compartilhamento (MF-012), presentes quando o recurso veio compartilhado. */
export interface SharedFields {
  is_owner?: boolean;
  role?: "owner" | "editor" | "viewer" | null;
  owner_name?: string | null;
}

export interface Project extends SharedFields {
  id: string;
  name: string;
  status: "active" | "archived";
  created_at: string;
  open_tasks?: string | number;
}

export type ChargeDirection = "receivable" | "payable";
export type ChargeStatus = "open" | "paid" | "overdue";
export interface Charge {
  id: string;
  direction: ChargeDirection;
  counterparty_name: string;
  /** numeric do pg chega como string — converta com Number() antes de somar. */
  amount: string;
  due_date: string | null;
  status: ChargeStatus;
  description: string | null;
  is_overdue?: boolean;
  created_at: string;
  updated_at: string;
}
export interface ChargeTotals {
  receivable_open: number;
  payable_open: number;
}

export interface CreditCard {
  id: string;
  name: string;
  closing_day: number;
  due_day: number;
  /** numeric do pg chega como string. */
  credit_limit: string | null;
  archived: boolean;
  /** total comprometido contabilizado = próxima fatura + parcelas futuras. */
  open_total?: string | number;
  /** só a próxima fatura (ciclo em aberto mais antigo). */
  next_invoice?: string | number;
  /** limite utilizado informado pelo banco (conciliação); null = não conciliado. */
  bank_used_limit?: string | null;
  created_at: string;
  updated_at: string;
}
export type InvoiceStatus = "open" | "closed" | "paid";
export interface CardInvoice {
  id: string;
  closing_date: string;
  due_date: string;
  status: InvoiceStatus;
  paid_at: string | null;
  paid_amount: string | null;
  /** total derivado das transações da fatura (string numeric). */
  total: string;
}

export interface Document {
  id: string;
  filename: string;
  mime: string;
  /** bigint do pg chega como string. */
  size: string;
  source: "app" | "whatsapp";
  created_at: string;
  /** Campos do arquivo financeiro (Fase 4/B) — vêm da listagem server-side. */
  type_family?: "image" | "pdf" | "sheet" | "doc" | "other";
  linked_tx?: number;
  sample_tx_id?: string | null;
  job_status?: "COMPLETED" | "REVIEW_REQUIRED" | "FAILED" | string | null;
}

export interface DocumentFilters {
  q?: string;
  from?: string;
  to?: string;
  type?: "image" | "pdf" | "sheet" | "doc" | "other";
  source?: "whatsapp" | "app";
  status?: "completed" | "review" | "failed" | "processing" | "none";
  linked?: "yes" | "no";
  sort?: "recent" | "oldest" | "name" | "largest";
  limit?: number;
  offset?: number;
}

export interface AdminUser {
  id: string;
  email: string;
  full_name: string | null;
  phone_number: string | null;
  cpf: string | null;
  birth_date: string | null;
  subscription_status: string;
  next_billing_date: string | null;
  /** Dias até vencer (negativo = já venceu). Null quando não há vigência. */
  days_to_expiry: number | null;
  /** Dias até os dados serem apagados (fim da carência de 30 dias). */
  days_to_deletion: number | null;
  created_at: string;
}
export interface CreateUserInput {
  email: string;
  password: string;
  full_name: string;
  phone_number?: string;
  cpf?: string;
  birth_date?: string;
  plan: "trial" | "active";
  plan_days: number;
}
export interface PricingSettings {
  price: number;
  feePercent: number;
  feeFixed: number;
  net_per_sale: number;
}
export interface SecurityEvent {
  id: string;
  message: string;
  metadata: { phone_number?: string; kind?: string; snippet?: string };
  user_id: string | null;
  created_at: string;
}
export interface Birthday {
  full_name: string | null;
  birth_date: string;
  phone_number: string | null;
  email: string;
  subscription_status: string;
  day: number;
}
export interface SystemLog {
  id: string;
  level: "info" | "warn" | "error";
  source: string;
  message: string;
  metadata: Record<string, unknown> | null;
  user_id: string | null;
  created_at: string;
}
export interface AdminPayment {
  id: string;
  amount: number;
  currency: string;
  status: string;
  payment_method: string | null;
  mp_payment_id: string | null;
  created_at: string;
  approved_at: string | null;
  email: string;
  full_name: string | null;
}
export interface PaymentsResponse {
  payments: AdminPayment[];
  summary: { revenue_month: number; approved_month: number; pending_failed_30d: number };
  total: number;
}
export interface ConsentLog {
  id: string;
  created_at: string;
  anon_id: string | null;
  policy_version: number;
  choices: { necessary: boolean; analytics: boolean; marketing: boolean };
  ip: string | null;
  user_agent: string | null;
  email: string | null;
}
export interface ConsentLogsResponse {
  rows: ConsentLog[];
  summary: { total: number; analytics_yes: number; marketing_yes: number; last_30d: number };
  total: number;
}
type PlausibleAgg = Record<string, { value: number }>;
export interface AnalyticsResponse {
  configured: boolean;
  error?: string;
  today?: PlausibleAgg;
  last7?: PlausibleAgg;
  last30?: PlausibleAgg;
  series?: Array<{ date: string; visitors: number }>;
  topPages?: Array<{ page: string; visitors: number }>;
  topSources?: Array<{ source: string; visitors: number }>;
}
export interface QueueCount { status: string; n: number }
export interface QueueFailure {
  id: string;
  status: string;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  updated_at: string;
}
export interface QueueStuck {
  reminder_overdue: number;
  tx_failed: number;
  tx_overdue: number;
  tx_stuck_lock: number;
  total: number;
}
export interface QueuesResponse {
  reminder: QueueCount[];
  transaction: QueueCount[];
  transaction_failures: QueueFailure[];
  stuck: QueueStuck;
}
export interface RevenuePoint { month: string; revenue: number; count: number }
export interface GrowthPoint { month: string; count: number }
export interface UserDetail {
  profile: {
    email: string; full_name: string | null; phone_number: string | null; cpf: string | null;
    birth_date: string | null; subscription_status: string; next_billing_date: string | null;
    wa_jid: string | null; created_at: string;
  };
  counts: { transactions: number; open_tasks: number; open_charges: number; documents: number };
  transactions: { id: string; type: string; category: string; amount: number; description: string | null; transaction_date: string; status: string; created_at: string }[];
  payments: { id: string; amount: number; status: string; payment_method: string | null; created_at: string; approved_at: string | null }[];
  subscription_history: { event_type: string; amount: number | null; status: string | null; created_at: string }[];
  last_conversation: string | null;
}
export interface BotUsage {
  daily: { day: string; n: number }[];
  intents: { route: string; n: number }[];
  totals: { routed_30d: number; fallback_30d: number; ai_normalized_30d: number; ai_transcription_30d: number; unknown_30d: number };
  ai: { enabled: boolean; provider?: string; model: string };
}
export type AiProvider = "gemini" | "alternativa";
export type AiKeySource = "painel" | "env" | null;
export interface AiProviderInfo { configured: boolean; source?: AiKeySource; default_model: string }
export interface AiConfig {
  enabled: boolean;
  provider: AiProvider;
  model: string;
  providers: Record<AiProvider, AiProviderInfo>;
  stt: { provider: string; configured: boolean };
}
export interface RateLimitRow { identifier: string; hits: number; last_hit: string }
export interface OpsConfig { trial_days: number; grace_days: number }

// ---------------------------------------------------------------- Marketing
export type CouponStatus = "draft" | "scheduled" | "active" | "paused" | "expired" | "revoked" | "archived";
export interface AdminCoupon {
  id: string; code: string; name: string | null; status: CouponStatus; effective_status?: CouponStatus;
  channel: "own" | "influencer"; benefit_unit: "day" | "month"; benefit_amount: number;
  new_users_only: boolean; activation_starts_at: string | null; activation_ends_at: string | null;
  usage_limit_total: number | null; usage_limit_per_user: number;
  influencer_id: string | null; influencer_name?: string | null; internal_notes?: string | null;
  activations?: number;
}
export interface CouponFormInput {
  code: string; name: string; description?: string | null;
  benefit_unit: "day" | "month"; benefit_amount: number; new_users_only?: boolean;
  activation_starts_at?: string | null; activation_ends_at?: string | null;
  usage_limit_total?: number | null; influencer_id?: string | null; internal_notes?: string | null;
  status?: "draft" | "scheduled" | "active" | "paused";
}
export interface CouponMetrics {
  activations: number; unique_users: number; activations_today: number; activations_7d: number; activations_30d: number;
  trials_active: number; trials_ended: number; paid_conversions: number; conversion_rate: number | null;
  gross_revenue: number; refunds: number; chargebacks: number; net_revenue: number;
  conversion_numerator: number; conversion_denominator: number;
}
export interface RedemptionRow {
  id: string; user_id: string; activated_at: string; benefit_starts_at: string; benefit_ends_at: string;
  coupon_code_snapshot: string; channel_snapshot: string; benefit_unit_snapshot: string; benefit_amount_snapshot: number;
  trial_active: boolean; converted: boolean;
}
export interface AdminInfluencer {
  id: string; name: string; public_name: string | null; handle: string | null; platform: string;
  contact?: string | null; status: "active" | "paused" | "archived"; commercial_model: string;
  fixed_cost?: number | null; cpa_amount?: number | null; revshare_percent?: number | null;
  commission_period?: string | null; partnership_start?: string | null; partnership_end?: string | null;
  notes?: string | null; coupons_count?: number;
}
export interface InfluencerFormInput {
  name: string; public_name?: string | null; handle?: string | null; platform?: string;
  contact?: string | null; status?: string; partnership_start?: string | null; partnership_end?: string | null;
  notes?: string | null; commercial_model?: string; fixed_cost?: number | null; cpa_amount?: number | null;
  revshare_percent?: number | null; commission_period?: string | null;
}
export interface InfluencerMetrics extends CouponMetrics {
  cost: number | null; result: number | null; roi: number | null; cost_model: string;
}
export interface MarketingKpis {
  active_coupons: number; total_redemptions: number; trials_active: number; active_influencers: number;
}

export interface WhatsAppStatus {
  enabled: boolean;
  connected: boolean;
  /** Data URL (image/png) do QR. Null quando conectado ou ainda não gerado. */
  qr: string | null;
  /** Número do chip pareado (E.164) — o número que os clientes acionam. */
  bot_number: string | null;
}
export interface Profile {
  id: string;
  full_name: string | null;
  /** Nome próprio do assistente escolhido pelo usuário (ex.: "Valquíria"). Opcional. */
  assistant_name: string | null;
  phone_number: string | null;
  cpf: string | null;
  birth_date: string | null;
  avatar_url: string | null;
  subscription_status: string;
  next_billing_date: string | null;
  mp_subscription_id?: string | null;
  /** Saldo que o usuário já tinha antes do 1º lançamento registrado. */
  opening_balance?: number;
  created_at: string;
}
export interface MeResponse {
  user: AuthUser;
  profile: Profile | null;
  is_admin: boolean;
}
export interface Transaction {
  id: string;
  type: "income" | "expense";
  category: string;
  description: string | null;
  amount: number;
  transaction_date: string;
  status?: "realized" | "planned";
  due_date?: string | null;
  source?: string;
  /** cartão da compra (null = débito/caixa). */
  card_id?: string | null;
  /** false = compra de cartão com fatura ainda não paga (não conta no saldo em conta). */
  cash_counted?: boolean;
  /** Instante REAL da transação (data+hora quando conhecida). */
  occurred_at?: string | null;
  /** 'second' = hora conhecida; 'date' = só a data (hora desconhecida). */
  occurred_time_precision?: "second" | "date" | null;
  created_at: string;
  /** Fase 1 — classe de movimento (semântica de análise, distinta de type). */
  movement_class?: MovementClass | null;
  category_status?: "legacy" | "auto" | "needs_review" | "confirmed" | null;
}

export type MovementClass = "expense" | "income" | "transfer" | "needs_review";

export interface TransactionFilters {
  from?: string; to?: string;
  type?: "income" | "expense";
  status?: "realized" | "planned";
  category?: string;
  account_id?: string;
  card_id?: string;
  movement_class?: MovementClass;
  overdue?: "1";
  q?: string;
  limit?: number;
  offset?: number;
}

export interface Note {
  id: string;
  title: string;
  content: string;
  document_id: string | null;
  document_filename?: string | null;
  created_at: string;
  updated_at: string;
  /** Compartilhamento (MF-012): quando a nota veio compartilhada comigo. */
  is_owner?: boolean;
  role?: "owner" | "editor" | "viewer" | null;
  owner_name?: string | null;
}

export type ShareRole = "viewer" | "editor";
export interface ShareMember { id: string; role: ShareRole; email: string; full_name: string | null; created_at: string }

export type CommitmentStatus = "pending" | "done" | "canceled";
export interface Commitment extends SharedFields {
  id: string;
  title: string;
  description: string | null;
  commitment_type: "appointment" | "task" | "bill";
  due_at: string;
  status: CommitmentStatus;
  source: string;
  person_id: string | null;
  task_id: string | null;
  charge_id: string | null;
  recurring_id: string | null;
  created_at: string;
}
export interface CommitmentReminder {
  reminder_kind: string;
  status: string;
  attempts: number;
  next_attempt_at: string;
  sent_at: string | null;
  created_at: string;
}

export type AccountType = "checking" | "savings" | "wallet" | "cash" | "other";
export interface Account extends SharedFields {
  id: string;
  name: string;
  institution: string | null;
  type: AccountType;
  opening_balance: number;
  color: string;
  balance?: number;
  tx_count?: number;
  created_at: string;
}

export interface UserCategory {
  id: string;
  name: string;
  type: "income" | "expense";
  color: string | null;
  keywords: string[] | null;
  is_default: boolean;
  usage_count?: number;
}

export interface Budget {
  id: string;
  category: string;
  amount: number;
  spent: number;
  pct: number;
  level: "ok" | "warning" | "over";
  remaining: number;
}
export interface BudgetInput { id: string; category: string; amount: number }
export interface BudgetsResponse {
  budgets: Budget[];
  totals: { amount: number; spent: number };
  period: { from: string; to: string };
}

export type PersonRole = "payer" | "payee" | "both" | "contact";
export interface Person {
  id: string;
  name: string;
  role: PersonRole;
  is_company: boolean;
  document: string | null;
  phone: string | null;
  notes: string | null;
  created_at: string;
  charges_count?: number;
}

export interface Recurring {
  id: string;
  type: "income" | "expense";
  amount: number;
  category: string | null;
  day_of_month: number;
  description: string | null;
  recurrence_rule: string;
  next_run_at: string;
  active: boolean;
  last_generated_ym: string | null;
  created_at: string;
}

export interface DashboardData {
  period: { from: string | null; to: string | null };
  saldo_conta: number;
  consumo: {
    total: number; count: number;
    by_category: { category: string; total: number; n: number }[];
    by_payee: { payee: string; total: number; n: number }[];
    series: { month: string; total: number }[];
  };
  receita: { total: number; count: number };
  // NÍVEL 1 — Fluxo de Caixa Real (bruto, fecha por identidade contábil)
  fluxo_caixa: {
    saldo_inicial: number; entradas_brutas: number; entradas_count: number;
    saidas_brutas: number; saidas_count: number; variacao: number; saldo_final: number;
  };
  // barras mensais: brutas (verde/vermelho) + composição para o tooltip
  fluxo: {
    month: string; entradas_brutas: number; saidas_brutas: number;
    receita: number; transf_receb: number; pend_cred: number;
    consumo: number; transf_env: number; pend_deb: number;
  }[];
  transferencias: {
    total: number; count: number;
    recebidas: { total: number; count: number };
    enviadas: { total: number; count: number };
  };
  pendencias: {
    count: number; total: number; pct: number;
    credito: { total: number; count: number };
    debito: { total: number; count: number };
  };
  cobertura: { total: number; classificado: number; pendente: number; pendente_valor: number; classificado_pct: number };
}

export interface ReviewGroup {
  groupkey: string;
  n: number;
  total: number;
  type: "income" | "expense";
  sample_id: string;
  sample_desc: string | null;
  has_doc: boolean;
  /** Categoria SUGERIDA pela IA (quando o usuário rodou "sugerir com IA"). null = sem sugestão. */
  ai_category: string | null;
  ids: string[];
}

// Fase 2 — proveniência do lançamento.
export interface TransactionDetail {
  transaction: Transaction & {
    normalized_description?: string | null;
    category_confidence?: number | null;
    category_source?: string | null;
    direction_evidence?: string | null;
    source_direction_raw?: string | null;
    source_datetime_raw?: string | null;
    imported_at?: string | null;
    reconciliation_status?: string | null;
    document_id?: string | null;
    document_filename?: string | null;
    document_mime?: string | null;
    document_size?: number | null;
    document_source?: string | null;
    document_received_at?: string | null;
  };
  provenance: {
    origin: { key: string; label: string; icon: string };
    review_reason: { key: string; label: string } | null;
    has_document: boolean;
  };
  audit: { field: string; old_value: string | null; new_value: string | null; changed_by: string; created_at: string }[];
}

// ---------- API ----------
export const api = {
  // Auth
  async register(input: {
    email: string;
    password: string;
    full_name: string;
    cpf: string;
    birth_date: string;
    phone_number: string;
  }): Promise<{ token: string; user: AuthUser }> {
    const r = await request<{ token: string; user: AuthUser }>("/api/auth/register", {
      method: "POST",
      body: input,
      auth: false,
    });
    setToken(r.token);
    return r;
  },

  async login(email: string, password: string): Promise<{ token: string; user: AuthUser }> {
    const r = await request<{ token: string; user: AuthUser }>("/api/auth/login", {
      method: "POST",
      body: { email, password },
      auth: false,
    });
    setToken(r.token);
    return r;
  },

  logout(): void {
    setToken(null);
  },

  me(): Promise<MeResponse> {
    return request<MeResponse>("/api/auth/me");
  },

  // Perfil
  forgotPassword(identifier: string): Promise<{ ok: boolean; message: string; sent?: boolean; hint?: string }> {
    return request("/api/auth/forgot-password", { method: "POST", body: { identifier } });
  },
  resetPassword(identifier: string, code: string, new_password: string): Promise<{ ok: boolean }> {
    return request("/api/auth/reset-password", { method: "POST", body: { identifier, code, new_password } });
  },
  changePassword(current_password: string, new_password: string): Promise<{ ok: boolean }> {
    return request("/api/auth/change-password", { method: "POST", body: { current_password, new_password } });
  },
  deleteAccount(password: string): Promise<{ ok: boolean }> {
    return request("/api/profile", { method: "DELETE", body: { password } });
  },
  updateProfile(patch: Partial<Pick<Profile, "full_name" | "phone_number" | "avatar_url" | "cpf" | "birth_date" | "opening_balance">>): Promise<{ profile: Profile }> {
    return request<{ profile: Profile }>("/api/profile", { method: "PATCH", body: patch });
  },

  // Transações. Pede um teto alto para o dashboard enxergar o histórico inteiro
  // (o default do backend era 200 e escondia os meses mais antigos).
  listTransactions(): Promise<{ transactions: Transaction[] }> {
    return request<{ transactions: Transaction[] }>("/api/transactions?limit=10000");
  },
  // Filtros avançados server-side (MF-003).
  searchTransactions(filters: TransactionFilters = {}): Promise<{ transactions: Transaction[]; total: number; summary: { income: number; expense: number; result: number } }> {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v !== undefined && v !== "" && v !== null) q.set(k, String(v));
    const qs = q.toString();
    return request(`/api/transactions${qs ? `?${qs}` : ""}`);
  },
  // Saldo agregado sobre TODO o histórico (não só as 200 carregadas na lista).
  transactionsSummary(): Promise<{ saldo_conta: number; fatura_aberta: number; count: number; has_card: boolean }> {
    return request("/api/transactions/summary");
  },
  createTransaction(tx: {
    type: "income" | "expense";
    category: string;
    description?: string;
    amount: number;
    transaction_date?: string;
    status?: "realized" | "planned";
    due_date?: string | null;
    card_id?: string | null;
  }): Promise<{ transaction: Transaction; card_alert?: string | null }> {
    return request<{ transaction: Transaction; card_alert?: string | null }>("/api/transactions", { method: "POST", body: tx });
  },
  deleteTransaction(id: string): Promise<void> {
    return request<void>(`/api/transactions/${id}`, { method: "DELETE" });
  },
  // Fase 2 — detalhe com PROVENIÊNCIA (origem, documento, descrição normalizada, motivo de revisão, histórico).
  transactionDetail(id: string): Promise<TransactionDetail> {
    return request<TransactionDetail>(`/api/transactions/${id}`);
  },
  updateTransaction(id: string, patch: Partial<{ category: string; movement_class: MovementClass; description: string }>): Promise<{ transaction: Transaction }> {
    return request(`/api/transactions/${id}`, { method: "PATCH", body: patch });
  },
  // URL autenticada do preview do documento (o token vai no header via fetch dedicado no componente).
  transactionDocumentPath(id: string): string {
    return `/api/transactions/${id}/document`;
  },
  // Notas
  listNotes(q?: string): Promise<{ notes: Note[] }> {
    return request(`/api/notes${q ? `?q=${encodeURIComponent(q)}` : ""}`);
  },
  createNote(input: { title?: string; content?: string; document_id?: string | null }): Promise<{ note: Note }> {
    return request("/api/notes", { method: "POST", body: input });
  },
  updateNote(id: string, patch: Partial<{ title: string; content: string; document_id: string | null }>): Promise<{ note: Note }> {
    return request(`/api/notes/${id}`, { method: "PATCH", body: patch });
  },
  archiveNote(id: string): Promise<{ ok: boolean }> {
    return request(`/api/notes/${id}`, { method: "DELETE" });
  },
  // Compartilhamento granular (MF-012)
  listShareMembers(resource_type: string, resource_id: string): Promise<{ members: ShareMember[] }> {
    return request(`/api/shares?resource_type=${encodeURIComponent(resource_type)}&resource_id=${resource_id}`);
  },
  shareResource(input: { resource_type: string; resource_id: string; email: string; role: ShareRole }): Promise<{ share: { id: string; role: ShareRole } }> {
    return request("/api/shares", { method: "POST", body: input });
  },
  updateShareRole(id: string, role: ShareRole): Promise<{ ok: boolean; role: ShareRole }> {
    return request(`/api/shares/${id}`, { method: "PATCH", body: { role } });
  },
  revokeShare(id: string): Promise<{ ok: boolean }> {
    return request(`/api/shares/${id}`, { method: "DELETE" });
  },
  // Agenda / compromissos
  listCommitments(status?: string): Promise<{ commitments: Commitment[] }> {
    return request(`/api/commitments${status ? `?status=${status}` : ""}`);
  },
  createCommitment(input: { title: string; description?: string | null; commitment_type: "appointment" | "task" | "bill"; due_at: string; person_id?: string | null; task_id?: string | null; charge_id?: string | null }): Promise<{ commitment: Commitment }> {
    return request("/api/commitments", { method: "POST", body: input });
  },
  updateCommitment(id: string, patch: Partial<{ title: string; description: string | null; commitment_type: "appointment" | "task" | "bill"; due_at: string; status: CommitmentStatus }>): Promise<{ commitment: Commitment }> {
    return request(`/api/commitments/${id}`, { method: "PATCH", body: patch });
  },
  deleteCommitment(id: string): Promise<void> {
    return request(`/api/commitments/${id}`, { method: "DELETE" });
  },
  commitmentReminders(id: string): Promise<{ reminders: CommitmentReminder[] }> {
    return request(`/api/commitments/${id}/reminders`);
  },
  // Contas manuais
  listAccounts(): Promise<{ accounts: Account[]; consolidated: number }> {
    return request("/api/accounts");
  },
  createAccount(input: { name: string; institution?: string; type?: AccountType; opening_balance?: number; color?: string }): Promise<{ account: Account }> {
    return request("/api/accounts", { method: "POST", body: input });
  },
  updateAccount(id: string, patch: Partial<{ name: string; institution: string; type: AccountType; opening_balance: number; color: string }>): Promise<{ account: Account }> {
    return request(`/api/accounts/${id}`, { method: "PATCH", body: patch });
  },
  archiveAccount(id: string): Promise<{ ok: boolean; archived: boolean; linked_transactions: number }> {
    return request(`/api/accounts/${id}`, { method: "DELETE" });
  },
  transferBetweenAccounts(input: { from_account_id: string; to_account_id: string; amount: number; date?: string; description?: string }): Promise<{ ok: boolean }> {
    return request("/api/accounts/transfer", { method: "POST", body: input });
  },
  // Categorias (gestão)
  listCategories(): Promise<{ categories: UserCategory[] }> {
    return request("/api/categories");
  },
  createCategory(input: { name: string; type?: "income" | "expense"; color?: string; keywords?: string[] }): Promise<{ category: UserCategory }> {
    return request("/api/categories", { method: "POST", body: input });
  },
  updateCategory(id: string, patch: Partial<{ name: string; type: "income" | "expense"; color: string; keywords: string[] }>): Promise<{ category: UserCategory }> {
    return request(`/api/categories/${id}`, { method: "PATCH", body: patch });
  },
  deleteCategory(id: string): Promise<void> {
    return request(`/api/categories/${id}`, { method: "DELETE" });
  },
  listBudgets(): Promise<BudgetsResponse> {
    return request("/api/budgets");
  },
  createBudget(input: { category: string; amount: number }): Promise<{ budget: BudgetInput }> {
    return request("/api/budgets", { method: "POST", body: input });
  },
  updateBudget(id: string, patch: { category?: string; amount?: number }): Promise<{ budget: BudgetInput }> {
    return request(`/api/budgets/${id}`, { method: "PATCH", body: patch });
  },
  deleteBudget(id: string): Promise<void> {
    return request(`/api/budgets/${id}`, { method: "DELETE" });
  },
  // Pessoas / Contatos
  listPeople(q?: string): Promise<{ people: Person[] }> {
    return request(`/api/people${q ? `?q=${encodeURIComponent(q)}` : ""}`);
  },
  createPerson(input: { name: string; role?: PersonRole; is_company?: boolean; document?: string; phone?: string; notes?: string }): Promise<{ person: Person }> {
    return request("/api/people", { method: "POST", body: input });
  },
  updatePerson(id: string, patch: Partial<{ name: string; role: PersonRole; is_company: boolean; document: string; phone: string; notes: string }>): Promise<{ person: Person }> {
    return request(`/api/people/${id}`, { method: "PATCH", body: patch });
  },
  deletePerson(id: string): Promise<void> {
    return request(`/api/people/${id}`, { method: "DELETE" });
  },
  // Recorrências (contas fixas)
  listRecurring(): Promise<{ recurring: Recurring[] }> {
    return request("/api/recurring");
  },
  createRecurring(input: { type: "income" | "expense"; amount: number; category?: string; description?: string; day_of_month: number }): Promise<{ recurring: Recurring }> {
    return request("/api/recurring", { method: "POST", body: input });
  },
  updateRecurring(id: string, patch: Partial<{ type: "income" | "expense"; amount: number; category: string; description: string; day_of_month: number; active: boolean }>): Promise<{ recurring: Recurring }> {
    return request(`/api/recurring/${id}`, { method: "PATCH", body: patch });
  },
  deleteRecurring(id: string): Promise<void> {
    return request(`/api/recurring/${id}`, { method: "DELETE" });
  },
  // Fase 3 — dashboard com métricas SEPARADAS, calculadas no servidor.
  dashboard(from?: string, to?: string, account_id?: string): Promise<DashboardData> {
    const q = new URLSearchParams();
    if (from) q.set("from", from);
    if (to) q.set("to", to);
    if (account_id) q.set("account_id", account_id);
    const qs = q.toString();
    return request<DashboardData>(`/api/dashboard${qs ? `?${qs}` : ""}`);
  },
  // Fase 2.5 — fila de revisão dos pendentes, agrupada por favorecido.
  reviewQueue(): Promise<{ total_pending: number; groups: ReviewGroup[] }> {
    return request("/api/transactions/review");
  },
  aiCategorize(): Promise<{ suggested: number; pending: number }> {
    return request("/api/transactions/ai-categorize", { method: "POST", body: {} });
  },
  // Integrações
  getIntegrations(): Promise<{ google: { configured: boolean; connected: boolean; email: string | null; last_sync_at: string | null; connected_at: string | null } }> {
    return request("/api/integrations");
  },
  googleConnect(): Promise<{ url: string }> { return request("/api/integrations/google/connect"); },
  googleSync(): Promise<{ ok: boolean; created: number; updated: number; deleted: number; skipped: number }> {
    return request("/api/integrations/google/sync", { method: "POST", body: {} });
  },
  googleDisconnect(): Promise<{ ok: boolean }> { return request("/api/integrations/google", { method: "DELETE" }); },
  reviewApply(input: { ids: string[]; category: string; movement_class: MovementClass; create_rule?: { pattern: string } }): Promise<{ updated: number; rule: unknown }> {
    return request("/api/transactions/review/apply", { method: "POST", body: input });
  },
  reviewUndo(ids: string[]): Promise<{ reverted: number }> {
    return request("/api/transactions/review/undo", { method: "POST", body: { ids } });
  },

  // Pagamentos
  createPix(amount: number, description: string): Promise<{
    payment_order_id: string;
    status: string;
    qr_code: string;
    qr_code_base64: string;
    expires_at: string;
  }> {
    return request("/api/payments/pix", { method: "POST", body: { amount, description } });
  },
  getOrder(id: string): Promise<{ order: { id: string; status: string; qr_code: string | null; qr_code_base64: string | null; expires_at: string | null } }> {
    return request(`/api/payments/orders/${id}`);
  },

  // Tarefas
  listTasks(params: { status?: TaskStatus; project_id?: string } = {}): Promise<{ tasks: Task[] }> {
    const qs = new URLSearchParams(params as Record<string, string>).toString();
    return request<{ tasks: Task[] }>(`/api/tasks${qs ? `?${qs}` : ""}`);
  },
  createTask(body: {
    title: string;
    description?: string | null;
    project_id?: string | null;
    due_at?: string | null;
    status?: TaskStatus;
  }): Promise<{ task: Task }> {
    return request<{ task: Task }>("/api/tasks", { method: "POST", body });
  },
  updateTask(id: string, body: Partial<Pick<Task, "title" | "description" | "project_id" | "status" | "due_at">>): Promise<{ task: Task }> {
    return request<{ task: Task }>(`/api/tasks/${id}`, { method: "PATCH", body });
  },
  completeTask(id: string): Promise<{ task: Task }> {
    return request<{ task: Task }>(`/api/tasks/${id}/done`, { method: "POST" });
  },
  deleteTask(id: string): Promise<{ ok: boolean }> {
    return request(`/api/tasks/${id}`, { method: "DELETE" });
  },

  // Projetos
  listProjects(): Promise<{ projects: Project[] }> {
    return request<{ projects: Project[] }>("/api/projects");
  },
  createProject(body: { name: string }): Promise<{ project: Project }> {
    return request<{ project: Project }>("/api/projects", { method: "POST", body });
  },
  deleteProject(id: string): Promise<{ ok: boolean }> {
    return request(`/api/projects/${id}`, { method: "DELETE" });
  },

  // Cobranças
  listCharges(params: { direction?: ChargeDirection; status?: ChargeStatus } = {}): Promise<{ charges: Charge[]; totals: ChargeTotals }> {
    const qs = new URLSearchParams(params as Record<string, string>).toString();
    return request(`/api/charges${qs ? `?${qs}` : ""}`);
  },
  createCharge(body: {
    direction: ChargeDirection;
    counterparty_name: string;
    amount: number;
    due_date?: string | null;
    description?: string | null;
  }): Promise<{ charge: Charge }> {
    return request("/api/charges", { method: "POST", body });
  },
  markChargePaid(id: string): Promise<{ charge: Charge }> {
    return request(`/api/charges/${id}/paid`, { method: "POST" });
  },
  deleteCharge(id: string): Promise<{ ok: boolean }> {
    return request(`/api/charges/${id}`, { method: "DELETE" });
  },

  listCards(params: { archived?: boolean } = {}): Promise<{ cards: CreditCard[] }> {
    return request(`/api/cards${params.archived ? "?archived=true" : ""}`);
  },
  createCard(body: {
    name: string;
    closing_day: number;
    due_day: number;
    credit_limit?: number | null;
    current_invoice?: number;
    installments?: { amount: number; count: number }[];
  }): Promise<{ card: CreditCard }> {
    return request("/api/cards", { method: "POST", body });
  },
  updateCard(
    id: string,
    body: Partial<{ name: string; closing_day: number; due_day: number; credit_limit: number | null; archived: boolean; bank_used_limit: number | null }>,
  ): Promise<{ card: CreditCard }> {
    return request(`/api/cards/${id}`, { method: "PATCH", body });
  },
  deleteCard(id: string): Promise<{ ok: boolean }> {
    return request(`/api/cards/${id}`, { method: "DELETE" });
  },
  listCardInvoices(id: string): Promise<{ invoices: CardInvoice[] }> {
    return request(`/api/cards/${id}/invoices`);
  },
  payInvoice(id: string, paidAmount?: number): Promise<{ ok: boolean; paid_amount: number; adjustment: number }> {
    return request(`/api/invoices/${id}/pay`, { method: "POST", body: paidAmount != null ? { paid_amount: paidAmount } : {} });
  },

  // Documentos
  listDocuments(filters: DocumentFilters = {}): Promise<{ documents: Document[]; total: number; limit: number; offset: number }> {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v !== undefined && v !== "" && v !== null) q.set(k, String(v));
    const qs = q.toString();
    return request(`/api/documents${qs ? `?${qs}` : ""}`);
  },
  documentPreviewPath(id: string): string {
    return `/api/documents/${id}/preview`;
  },
  documentDetail(id: string): Promise<{
    document: { id: string; filename: string; mime: string; size: string; source: string; created_at: string; extract_parser: string | null; extract_parser_version: string | null; extract_evidence: { recon_conflict?: number; recon_pass?: number; items_written?: number; opening_balance?: number | null; granularity?: string } | null };
    job: { status: string; error_code: string | null; error_detail: string | null; rows_detected: number | null; rows_written: number | null; layout_id: string | null; created_at: string; started_at: string | null; finished_at: string | null } | null;
    summary: { count: number; income: number; expense: number; from: string | null; to: string | null };
    txns: { id: string; type: "income" | "expense"; category: string; description: string | null; amount: number | string; transaction_date: string; movement_class: string | null; category_status: string | null }[];
  }> {
    return request(`/api/documents/${id}/detail`);
  },
  // Upload não passa pelo request(): o corpo é FormData, e definir
  // Content-Type na mão apagaria o boundary que o browser gera.
  async uploadDocument(file: File): Promise<{ document: Document; processing?: boolean; duplicate?: boolean }> {
    const form = new FormData();
    form.append("file", file);
    const res = await fetch(`${BASE}/api/documents`, {
      method: "POST",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) throw new ApiError(data?.error || res.statusText, res.status, data);
    return data as { document: Document; processing?: boolean; duplicate?: boolean };
  },
  // Download precisa do header de auth, então busca como blob e salva daqui —
  // um <a href> simples chegaria sem o JWT e tomaria 401.
  async downloadDocument(id: string, filename: string): Promise<void> {
    const res = await fetch(`${BASE}/api/documents/${id}/download`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new ApiError("Falha ao baixar", res.status, null);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  },
  deleteDocument(id: string): Promise<{ ok: boolean }> {
    return request(`/api/documents/${id}`, { method: "DELETE" });
  },

  // Admin
  adminStats<T = unknown>(): Promise<T> {
    return request<T>("/api/admin/stats");
  },
  adminUsers(params: { status?: string; q?: string; limit?: number; offset?: number } = {}): Promise<{ users: AdminUser[]; total: number }> {
    const qs = new URLSearchParams();
    if (params.status && params.status !== "all") qs.set("status", params.status);
    if (params.q) qs.set("q", params.q);
    if (params.limit != null) qs.set("limit", String(params.limit));
    if (params.offset != null) qs.set("offset", String(params.offset));
    const s = qs.toString();
    return request<{ users: AdminUser[]; total: number }>(`/api/admin/users${s ? `?${s}` : ""}`);
  },
  adminBirthdays(month: number): Promise<{ month: number; birthdays: Birthday[] }> {
    return request(`/api/admin/birthdays?month=${month}`);
  },
  adminCreateUser(input: CreateUserInput): Promise<{ user: { id: string; email: string } }> {
    return request("/api/admin/users", { method: "POST", body: input });
  },
  adminResetPassword(userId: string, password: string): Promise<{ ok: boolean }> {
    return request(`/api/admin/users/${userId}/password`, { method: "POST", body: { password } });
  },
  adminUpdateUser(userId: string, patch: Partial<{
    full_name: string; phone_number: string | null; cpf: string | null;
    birth_date: string | null; subscription_status: string; next_billing_date: string | null;
  }>): Promise<{ user: AdminUser }> {
    return request(`/api/admin/users/${userId}`, { method: "PATCH", body: patch });
  },
  adminDeleteUser(userId: string): Promise<{ ok: boolean }> {
    return request(`/api/admin/users/${userId}`, { method: "DELETE" });
  },
  adminSecurity(): Promise<{ events: SecurityEvent[] }> {
    return request<{ events: SecurityEvent[] }>("/api/admin/security");
  },
  adminSettings(): Promise<PricingSettings> {
    return request<PricingSettings>("/api/admin/settings");
  },
  updateAdminSettings(patch: Partial<Pick<PricingSettings, "price" | "feePercent" | "feeFixed">>): Promise<PricingSettings> {
    return request<PricingSettings>("/api/admin/settings", { method: "PATCH", body: patch });
  },

  // Telefone que recebe alertas de saúde do sistema (watchdog + resumo de falhas). Admin.
  operatorPhone(): Promise<{ phone: string }> {
    return request<{ phone: string }>("/api/admin/operator-phone");
  },
  updateOperatorPhone(body: { phone: string }): Promise<{ phone: string }> {
    return request<{ phone: string }>("/api/admin/operator-phone", { method: "PATCH", body });
  },

  // Logs recentes do sistema (filtro por nível + paginação). Admin.
  adminLogs(opts: { level?: "info" | "warn" | "error"; limit?: number; offset?: number } = {}): Promise<{ logs: SystemLog[]; total: number }> {
    const qs = new URLSearchParams();
    if (opts.level) qs.set("level", opts.level);
    if (opts.limit != null) qs.set("limit", String(opts.limit));
    if (opts.offset != null) qs.set("offset", String(opts.offset));
    const s = qs.toString();
    return request<{ logs: SystemLog[]; total: number }>(`/api/admin/logs${s ? `?${s}` : ""}`);
  },
  // Pagamentos (payment_orders) + resumo do mês (paginado). Admin.
  adminPayments(opts: { limit?: number; offset?: number } = {}): Promise<PaymentsResponse> {
    const qs = new URLSearchParams();
    if (opts.limit != null) qs.set("limit", String(opts.limit));
    if (opts.offset != null) qs.set("offset", String(opts.offset));
    const s = qs.toString();
    return request<PaymentsResponse>(`/api/admin/payments${s ? `?${s}` : ""}`);
  },
  adminConsentLogs(opts: { limit?: number; offset?: number } = {}): Promise<ConsentLogsResponse> {
    const qs = new URLSearchParams();
    if (opts.limit != null) qs.set("limit", String(opts.limit));
    if (opts.offset != null) qs.set("offset", String(opts.offset));
    const s = qs.toString();
    return request<ConsentLogsResponse>(`/api/admin/consent-logs${s ? `?${s}` : ""}`);
  },
  adminAnalytics(): Promise<AnalyticsResponse> {
    return request<AnalyticsResponse>("/api/admin/analytics");
  },
  // Saúde das filas (lembretes/transações). Admin.
  adminQueues(): Promise<QueuesResponse> {
    return request<QueuesResponse>("/api/admin/queues");
  },
  // Reprocessa itens travados (dead-letters → pending). Admin.
  adminReprocessQueues(): Promise<{ transactions: number; reminders: number }> {
    return request("/api/admin/queues/reprocess", { method: "POST" });
  },
  // Tendência de receita por mês (últimos N meses). Admin.
  adminRevenueTrend(months = 12): Promise<{ trend: RevenuePoint[] }> {
    return request<{ trend: RevenuePoint[] }>(`/api/admin/revenue-trend?months=${months}`);
  },
  // Crescimento de usuários (novos por mês). Admin.
  adminUserGrowth(months = 12): Promise<{ trend: GrowthPoint[] }> {
    return request<{ trend: GrowthPoint[] }>(`/api/admin/user-growth?months=${months}`);
  },
  // Raio-x de um usuário (perfil + contadores + recentes). Admin.
  adminUserDetail(id: string): Promise<UserDetail> {
    return request<UserDetail>(`/api/admin/users/${id}/detail`);
  },
  // Exporta todos os dados do usuário (LGPD) — retorna o JSON completo. Admin.
  adminUserExport(id: string): Promise<unknown> {
    return request<unknown>(`/api/admin/users/${id}/export`);
  },
  // Estende a vigência em N dias. Admin.
  adminExtend(id: string, days: number): Promise<{ next_billing_date: string }> {
    return request(`/api/admin/users/${id}/extend`, { method: "POST", body: { days } });
  },
  // Registra pagamento manual (PIX na mão) e estende a vigência. Admin.
  adminRegisterPayment(id: string, body: { amount: number; method?: string; days: number }): Promise<{ ok: boolean; next_billing_date: string }> {
    return request(`/api/admin/users/${id}/register-payment`, { method: "POST", body });
  },
  // Reenvia a mensagem de boas-vindas. Admin.
  adminResendWelcome(id: string): Promise<{ ok: boolean }> {
    return request(`/api/admin/users/${id}/resend-welcome`, { method: "POST" });
  },
  // Uso do bot no WhatsApp + saúde da IA. Admin.
  adminBotUsage(): Promise<BotUsage> {
    return request<BotUsage>("/api/admin/bot-usage");
  },
  // Config de IA (provedor / modelo / liga-desliga). Admin.
  adminAiConfig(): Promise<AiConfig> {
    return request<AiConfig>("/api/admin/ai-config");
  },
  updateAiConfig(patch: Partial<{ enabled: boolean; provider: AiProvider; model: string; gemini_key: string; alternativa_key: string }>): Promise<AiConfig> {
    return request<AiConfig>("/api/admin/ai-config", { method: "PATCH", body: patch });
  },
  testAiKey(body: { provider: AiProvider; key?: string }): Promise<{ ok: boolean; error?: string; models?: number }> {
    return request("/api/admin/ai-config/test", { method: "POST", body });
  },
  // Rate limit (flood) por identificador na última hora. Admin.
  adminRateLimits(): Promise<{ rate_limits: RateLimitRow[] }> {
    return request<{ rate_limits: RateLimitRow[] }>("/api/admin/rate-limits");
  },
  adminClearRateLimit(identifier: string): Promise<{ cleared: number }> {
    return request("/api/admin/rate-limits/clear", { method: "POST", body: { identifier } });
  },
  // Config operacional (trial / carência). Admin.
  adminOpsConfig(): Promise<OpsConfig> {
    return request<OpsConfig>("/api/admin/ops-config");
  },
  adminUpdateOpsConfig(patch: Partial<OpsConfig>): Promise<OpsConfig> {
    return request<OpsConfig>("/api/admin/ops-config", { method: "PATCH", body: patch });
  },
  // Envia uma mensagem de teste pelo bot (usa o wa_jid do destinatário). Admin.
  whatsappTestSend(body: { phone: string; text: string }): Promise<{ ok: boolean; sent_to: string }> {
    return request<{ ok: boolean; sent_to: string }>("/api/whatsapp/test-send", { method: "POST", body });
  },
  paymentsPricing(): Promise<{ price: number }> {
    return request<{ price: number }>("/api/payments/pricing");
  },
  publicPricing(): Promise<{ price: number }> {
    return request<{ price: number }>("/api/public/pricing");
  },
  // Cupom promocional — validate só mostra prévia (não concede); redeem ativa o benefício.
  validateCoupon(code: string): Promise<{
    valid: boolean; message?: string; code?: string; description?: string | null;
    benefit_months?: number; benefit_unit?: "day" | "month"; benefit_amount?: number;
    preview_starts_at?: string; preview_ends_at?: string;
  }> {
    return request("/api/coupons/validate", { method: "POST", body: { code } });
  },
  redeemCoupon(code: string): Promise<{
    ok: boolean; message?: string; benefit_starts_at?: string; benefit_ends_at?: string;
    benefit_months?: number; benefit_unit?: "day" | "month"; benefit_amount?: number;
  }> {
    return request("/api/coupons/redeem", { method: "POST", body: { code } });
  },
  recordConsent(body: {
    policy_version: number;
    anon_id?: string;
    choices: { necessary: boolean; analytics: boolean; marketing: boolean };
  }): Promise<{ ok: boolean }> {
    return request("/api/consent", { method: "POST", body });
  },

  // Status da ponte WhatsApp (Baileys) + QR de pareamento. Admin.
  whatsappStatus(): Promise<WhatsAppStatus> {
    return request<WhatsAppStatus>("/api/whatsapp/status");
  },

  // Encerra a sessão do número pareado e gera um QR novo. Admin.
  whatsappLogout(): Promise<{ ok: boolean; message: string }> {
    return request("/api/whatsapp/logout", { method: "POST" });
  },

  // ---------------------------------------------------------------- Marketing (admin)
  adminCoupons(f: Record<string, string | number | undefined> = {}): Promise<{ coupons: AdminCoupon[]; total: number }> {
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v != null && v !== "").map(([k, v]) => [k, String(v)])).toString();
    return request(`/api/admin/coupons${qs ? `?${qs}` : ""}`);
  },
  adminCreateCoupon(body: CouponFormInput): Promise<{ id: string }> {
    return request("/api/admin/coupons", { method: "POST", body });
  },
  adminCoupon(id: string, period: { from?: string; to?: string } = {}): Promise<{ coupon: AdminCoupon; metrics: CouponMetrics }> {
    const qs = new URLSearchParams(Object.entries(period).filter(([, v]) => v).map(([k, v]) => [k, String(v)])).toString();
    return request(`/api/admin/coupons/${id}${qs ? `?${qs}` : ""}`);
  },
  adminUpdateCoupon(id: string, body: Partial<CouponFormInput>): Promise<{ ok: boolean }> {
    return request(`/api/admin/coupons/${id}`, { method: "PATCH", body });
  },
  adminCouponAction(id: string, action: "pause" | "resume" | "revoke" | "archive", reason?: string): Promise<{ ok: boolean }> {
    return request(`/api/admin/coupons/${id}/${action}`, { method: "POST", body: reason ? { reason } : {} });
  },
  adminDuplicateCoupon(id: string, code: string): Promise<{ id: string }> {
    return request(`/api/admin/coupons/${id}/duplicate`, { method: "POST", body: { code } });
  },
  adminDeleteCoupon(id: string): Promise<{ ok: boolean; deleted: boolean; archived: boolean }> {
    return request(`/api/admin/coupons/${id}`, { method: "DELETE" });
  },
  adminCouponRedemptions(id: string, limit = 50, offset = 0): Promise<{ rows: RedemptionRow[]; total: number }> {
    return request(`/api/admin/coupons/${id}/redemptions?limit=${limit}&offset=${offset}`);
  },
  adminInfluencers(f: Record<string, string | undefined> = {}): Promise<{ influencers: AdminInfluencer[] }> {
    const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v).map(([k, v]) => [k, String(v)])).toString();
    return request(`/api/admin/influencers${qs ? `?${qs}` : ""}`);
  },
  adminCreateInfluencer(body: InfluencerFormInput): Promise<{ id: string }> {
    return request("/api/admin/influencers", { method: "POST", body });
  },
  adminInfluencer(id: string, period: { from?: string; to?: string } = {}): Promise<{ influencer: AdminInfluencer; metrics: InfluencerMetrics; coupons: AdminCoupon[] }> {
    const qs = new URLSearchParams(Object.entries(period).filter(([, v]) => v).map(([k, v]) => [k, String(v)])).toString();
    return request(`/api/admin/influencers/${id}${qs ? `?${qs}` : ""}`);
  },
  adminUpdateInfluencer(id: string, body: Partial<InfluencerFormInput>): Promise<{ ok: boolean }> {
    return request(`/api/admin/influencers/${id}`, { method: "PATCH", body });
  },
  adminArchiveInfluencer(id: string): Promise<{ ok: boolean }> {
    return request(`/api/admin/influencers/${id}`, { method: "DELETE" });
  },
  adminMarketingOverview(): Promise<{ kpis: MarketingKpis; anomalies: unknown[] }> {
    return request("/api/admin/marketing/overview");
  },
  adminInfluencersComparison(): Promise<{ rows: (InfluencerMetrics & { id: string; name: string })[] }> {
    return request("/api/admin/marketing/influencers-comparison");
  },
};
