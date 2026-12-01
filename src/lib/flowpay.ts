import { publicFileUrl, uploadAttachment } from "@/features/drive/attachments";
import { supabase } from "@/integrations/supabase/client";
/* eslint-disable @typescript-eslint/no-explicit-any */

const db = supabase as any;

export type FlowPayInvoiceStatus = "pending" | "paid" | "failed" | "canceled";
export type FlowPayPaymentMethod = "card" | "mobile" | "qr" | "payment_link";

export interface FlowPayCompany {
  id: string;
  name: string;
  email: string;
  address: string | null;
  phone: string | null;
  website: string | null;
  logo_url: string | null;
  logo_has_dark_bg: boolean;
  payment_base_url: string | null;
  tax_id: string | null;
  stripe_account_id: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface FlowPayClient {
  id: string;
  user_id: string;
  name: string;
  email: string;
  company_name: string | null;
  phone: string | null;
  address: string | null;
  notes: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface FlowPayInvoiceService {
  id: string;
  name: string;
  description: string | null;
  default_rate: number;
  created_at: string;
  updated_at: string;
}

export interface FlowPayLineItem {
  id: string;
  serviceId?: string | null;
  serviceName?: string | null;
  description: string;
  quantity: number;
  rate: number;
  amount: number;
}

export interface FlowPayInvoiceMetadata {
  company?: Record<string, unknown>;
  client?: Record<string, unknown>;
  items?: FlowPayLineItem[];
  subtotal?: number;
  tax?: number;
  taxRate?: number;
  total?: number;
  notes?: string;
  paymentUrl?: string;
}

export interface FlowPayInvoice {
  id: string;
  invoice_number: string;
  seller_id: string;
  client_id: string | null;
  client_email: string;
  amount_in_cents: number;
  currency: string;
  description: string | null;
  due_date: string | null;
  status: FlowPayInvoiceStatus;
  stripe_payment_intent_id: string | null;
  metadata: FlowPayInvoiceMetadata;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface FlowPayTerminalTransaction {
  id: string;
  user_id: string;
  amount_in_cents: number;
  fee_in_cents: number;
  total_in_cents: number;
  currency: string;
  description: string | null;
  customer_email: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  payment_method: FlowPayPaymentMethod;
  status: "pending" | "completed" | "failed" | "canceled";
  provider_reference: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface FlowPayAccessCandidate {
  employee_id: string;
  user_id: string;
  employee_code: string;
  full_name: string;
  department_name: string | null;
  override_allowed: boolean | null;
  effective_access: boolean;
  allowed_company_ids: string[];
}

export interface FlowPayInvoiceCreator {
  user_id: string;
  full_name: string;
  email: string | null;
  employee_code: string | null;
}

export function centsToAmount(cents: number | null | undefined) {
  return Number(cents || 0) / 100;
}

export function amountToCents(amount: number) {
  return Math.round(Number(amount || 0) * 100);
}

export function formatFlowPayMoney(cents: number, currency = "GBP") {
  try {
    return new Intl.NumberFormat("en-GB", {
      style: "currency",
      currency: currency.toUpperCase(),
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(centsToAmount(cents));
  } catch {
    return `${currency.toUpperCase()} ${centsToAmount(cents).toFixed(2)}`;
  }
}

export function normalizePaymentBaseUrl(value: string | null | undefined) {
  const trimmed = String(value || "").trim();
  if (!trimmed) return "";
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return withProtocol.replace(/\/+$/, "");
}

export function getInvoicePaymentUrl(invoice: Pick<FlowPayInvoice, "id" | "metadata">) {
  const company = (invoice.metadata?.company || {}) as { paymentBaseUrl?: string | null; payment_base_url?: string | null };
  const baseUrl = normalizePaymentBaseUrl(company.paymentBaseUrl || company.payment_base_url);
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  return `${baseUrl || origin}/pay/${invoice.id}`;
}

export function getInvoiceClientPreviewUrl(invoice: Pick<FlowPayInvoice, "id">) {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  return `${origin}/flowpay/client-preview/${invoice.id}`;
}

export async function uploadFlowPayCompanyLogo(file: File, companyName: string) {
  if (!file.type.startsWith("image/")) {
    throw new Error("Please upload an image file.");
  }

  const { data } = await supabase.auth.getUser();
  if (!data.user) throw new Error("Please sign in again.");
  const extension = file.name.includes(".") ? file.name.slice(file.name.lastIndexOf(".")) : "";
  const named = new File([file], `${companyName.trim() || "company"} logo${extension}`, { type: file.type });
  const id = await uploadAttachment(named, { kind: "logo", scopeId: data.user.id });
  // Absolute, because invoices can be opened on a company's own payment domain.
  return new URL(publicFileUrl(id), window.location.origin).toString();
}

export async function canAccessFlowPay(userId: string | undefined | null) {
  if (!userId) return false;
  const { data, error } = await db.rpc("can_access_managepay", { _user_id: userId });
  if (error) throw error;
  return Boolean(data);
}

export async function listFlowPayAccessCandidates(): Promise<FlowPayAccessCandidate[]> {
  const { data, error } = await db.rpc("list_managepay_access_candidates");
  if (error) throw error;
  return (data ?? []) as FlowPayAccessCandidate[];
}

export async function saveFlowPayAccessOverride(employeeId: string, allowed: boolean) {
  const { error } = await db
    .from("managepay_access_overrides")
    .upsert({ employee_id: employeeId, allowed, reason: "Managed from FlowPay settings" }, { onConflict: "employee_id" });
  if (error) throw error;
}

export async function clearFlowPayAccessOverride(employeeId: string) {
  const { error } = await db.from("managepay_access_overrides").delete().eq("employee_id", employeeId);
  if (error) throw error;
}

export async function setFlowPayEmployeeCompanyAccess(employeeId: string, companyIds: string[]) {
  const { error } = await db.rpc("set_managepay_employee_company_access", {
    _employee_id: employeeId,
    _company_ids: companyIds,
  });
  if (error) throw error;
}

export async function listFlowPayCompanies(activeOnly = false): Promise<FlowPayCompany[]> {
  let query = db.from("managepay_companies").select("*").order("name");
  if (activeOnly) query = query.eq("is_active", true);
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as FlowPayCompany[];
}

export async function saveFlowPayCompany(payload: Partial<FlowPayCompany> & { name: string; email: string }, id?: string) {
  const query = id
    ? db.from("managepay_companies").update(payload).eq("id", id)
    : db.from("managepay_companies").insert(payload);
  const { error } = await query;
  if (error) throw error;
}

export async function deleteFlowPayCompany(id: string) {
  const { error } = await db.from("managepay_companies").delete().eq("id", id);
  if (error) throw error;
}

export async function listFlowPayClients(): Promise<FlowPayClient[]> {
  const { data, error } = await db.from("managepay_clients").select("*").order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as FlowPayClient[];
}

export async function saveFlowPayClient(payload: Partial<FlowPayClient> & { user_id: string; name: string; email: string }, id?: string) {
  const query = id
    ? db.from("managepay_clients").update(payload).eq("id", id).select("*").single()
    : db.from("managepay_clients").insert(payload).select("*").single();
  const { data, error } = await query;
  if (error) throw error;
  return data as FlowPayClient;
}

export async function deleteFlowPayClient(id: string) {
  const { error } = await db.from("managepay_clients").delete().eq("id", id);
  if (error) throw error;
}

export async function listFlowPayServices(): Promise<FlowPayInvoiceService[]> {
  const { data, error } = await db.from("managepay_invoice_services").select("*").order("name");
  if (error) throw error;
  return (data ?? []) as FlowPayInvoiceService[];
}

export async function saveFlowPayService(payload: Partial<FlowPayInvoiceService> & { name: string }, id?: string) {
  const query = id
    ? db.from("managepay_invoice_services").update(payload).eq("id", id)
    : db.from("managepay_invoice_services").insert(payload);
  const { error } = await query;
  if (error) throw error;
}

export async function deleteFlowPayService(id: string) {
  const { error } = await db.from("managepay_invoice_services").delete().eq("id", id);
  if (error) throw error;
}

export async function listFlowPayInvoices(): Promise<FlowPayInvoice[]> {
  const { data, error } = await db.from("managepay_invoices").select("*").order("created_at", { ascending: false });
  if (error) throw error;
  return Promise.all(((data ?? []) as FlowPayInvoice[]).map(hydrateInvoiceCompanyBranding));
}

export async function listFlowPayInvoiceCreators(userIds: string[]): Promise<Record<string, FlowPayInvoiceCreator>> {
  const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
  if (uniqueIds.length === 0) return {};

  const [{ data: profiles, error: profilesError }, { data: employees, error: employeesError }] = await Promise.all([
    db.from("profiles").select("id, full_name, email").in("id", uniqueIds),
    db.from("employees").select("user_id, employee_id").in("user_id", uniqueIds),
  ]);
  if (profilesError) throw profilesError;
  if (employeesError) throw employeesError;

  const employeeByUserId = new Map((employees ?? []).map((employee: any) => [employee.user_id, employee.employee_id]));
  return Object.fromEntries(
    uniqueIds.map((userId) => {
      const profile = (profiles ?? []).find((entry: any) => entry.id === userId);
      return [
        userId,
        {
          user_id: userId,
          full_name: profile?.full_name || employeeByUserId.get(userId) || "Unknown user",
          email: profile?.email ?? null,
          employee_code: employeeByUserId.get(userId) ?? null,
        },
      ];
    }),
  );
}

export async function createFlowPayInvoice(payload: {
  invoice_number: string;
  seller_id: string;
  client_id: string;
  client_email: string;
  amount_in_cents: number;
  currency: string;
  description: string;
  due_date?: string | null;
  metadata: FlowPayInvoiceMetadata;
}) {
  const { data, error } = await db.from("managepay_invoices").insert(payload).select("*").single();
  if (error) throw error;
  return hydrateInvoiceCompanyBranding(data as FlowPayInvoice);
}

export async function updateFlowPayInvoice(id: string, payload: Partial<FlowPayInvoice>) {
  const { data, error } = await db.from("managepay_invoices").update(payload).eq("id", id).select("*").single();
  if (error) throw error;
  return hydrateInvoiceCompanyBranding(data as FlowPayInvoice);
}

export async function deleteFlowPayInvoice(id: string) {
  const { data: invoice, error: fetchError } = await db
    .from("managepay_invoices")
    .select("status")
    .eq("id", id)
    .maybeSingle();
  if (fetchError) throw fetchError;
  if (invoice?.status === "paid") {
    throw new Error("Paid invoices cannot be deleted");
  }

  const { error } = await db.from("managepay_invoices").delete().eq("id", id).neq("status", "paid");
  if (error) throw error;
}

export async function getPublicFlowPayInvoice(invoiceRef: string): Promise<FlowPayInvoice | null> {
  const { data, error } = await db.rpc("get_managepay_public_invoice", { _invoice_ref: invoiceRef });
  if (error) throw error;
  const invoice = ((data ?? [])[0] ?? null) as FlowPayInvoice | null;
  return invoice ? hydrateInvoiceCompanyBranding(invoice) : null;
}

export async function listFlowPayTerminalTransactions(): Promise<FlowPayTerminalTransaction[]> {
  const { data, error } = await db.from("managepay_terminal_transactions").select("*").order("created_at", { ascending: false }).limit(100);
  if (error) throw error;
  return (data ?? []) as FlowPayTerminalTransaction[];
}

export async function createFlowPayTerminalTransaction(payload: Omit<FlowPayTerminalTransaction, "id" | "created_at">) {
  const { data, error } = await db.from("managepay_terminal_transactions").insert(payload).select("*").single();
  if (error) throw error;
  return data as FlowPayTerminalTransaction;
}

async function hydrateInvoiceCompanyBranding(invoice: FlowPayInvoice): Promise<FlowPayInvoice> {
  const company = (invoice.metadata?.company || {}) as {
    id?: string;
    logoUrl?: string | null;
    logo_url?: string | null;
    logoHasDarkBg?: boolean;
    logo_has_dark_bg?: boolean;
  };

  if (!company.id || company.logoUrl || company.logo_url) {
    return invoice;
  }

  const { data, error } = await db
    .from("managepay_companies")
    .select("logo_url,logo_has_dark_bg")
    .eq("id", company.id)
    .maybeSingle();

  if (error || !data?.logo_url) {
    return invoice;
  }

  return {
    ...invoice,
    metadata: {
      ...invoice.metadata,
      company: {
        ...company,
        logoUrl: data.logo_url,
        logo_url: data.logo_url,
        logoHasDarkBg: data.logo_has_dark_bg,
        logo_has_dark_bg: data.logo_has_dark_bg,
      },
    },
  };
}
