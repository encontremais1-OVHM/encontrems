import { config, isSupabaseConfigured } from "@/lib/config";

const SESSION_KEY = "encontre.member.session";

export interface MemberAuthUser {
  id: string;
  phone?: string;
  phone_confirmed_at?: string | null;
  email?: string;
  user_metadata?: Record<string, unknown>;
}

export interface MemberAuthSession {
  access_token: string;
  refresh_token: string;
  expires_at?: number;
  user?: MemberAuthUser;
}

function readSession(): MemberAuthSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) as MemberAuthSession : null;
  } catch {
    window.localStorage.removeItem(SESSION_KEY);
    return null;
  }
}

function saveSession(session: MemberAuthSession) {
  if (typeof window !== "undefined") window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearMemberSession() {
  if (typeof window !== "undefined") window.localStorage.removeItem(SESSION_KEY);
}

async function authRequest<T>(path: string, body?: unknown, token?: string): Promise<T> {
  if (!isSupabaseConfigured()) throw new Error("A autenticação da Encontre+ ainda não está configurada.");
  const response = await fetch(`${config.supabaseUrl}/auth/v1/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      apikey: config.supabaseAnonKey,
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message = payload && typeof payload === "object"
      ? String(payload.msg || payload.message || payload.error_description || payload.error || "Não foi possível autenticar.")
      : "Não foi possível autenticar.";
    throw new Error(message);
  }
  return payload as T;
}

export async function signUpWithPhone(phoneDigits: string, password: string, fullName: string) {
  const phone = `+${phoneDigits}`;
  const result = await authRequest<{ user: MemberAuthUser | null; session: MemberAuthSession | null }>("signup", {
    phone,
    password,
    data: { full_name: fullName },
  });
  if (result.session) saveSession(result.session);
  if (result.session && !result.user?.phone_confirmed_at) {
    clearMemberSession();
    throw new Error("A confirmação de telefone está desativada no Supabase. Ativa a confirmação por SMS e configura um fornecedor de mensagens antes de abrir o registo.");
  }
  return { phone, needsOtp: !result.session, user: result.user };
}

export async function verifyPhoneOtp(phoneDigits: string, token: string) {
  const result = await authRequest<{ user: MemberAuthUser; session: MemberAuthSession }>("verify", {
    type: "sms",
    phone: `+${phoneDigits}`,
    token: token.trim(),
  });
  if (!result.session?.access_token || !result.session.refresh_token) throw new Error("O código não gerou uma sessão válida.");
  saveSession(result.session);
  return result.user;
}

export async function signInWithPhonePassword(phoneDigits: string, password: string) {
  const result = await authRequest<MemberAuthSession>("token?grant_type=password", {
    phone: `+${phoneDigits}`,
    password,
  });
  if (!result.access_token || !result.refresh_token) throw new Error("O Supabase não devolveu uma sessão válida.");
  saveSession(result);
  return result.user || null;
}

let refreshPromise: Promise<MemberAuthSession> | null = null;

async function refreshSession() {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    const current = readSession();
    if (!current?.refresh_token) throw new Error("A sessão terminou. Inicia sessão novamente.");
    const next = await authRequest<MemberAuthSession>("token?grant_type=refresh_token", {
      refresh_token: current.refresh_token,
    });
    if (!next.access_token || !next.refresh_token) throw new Error("A sessão terminou. Inicia sessão novamente.");
    saveSession(next);
    return next;
  })();
  try {
    return await refreshPromise;
  } finally {
    refreshPromise = null;
  }
}

export async function getMemberAccessToken(forceRefresh = false): Promise<string | null> {
  let session = readSession();
  if (!session?.access_token) return null;
  const expiresSoon = typeof session.expires_at === "number" && session.expires_at <= Math.floor(Date.now() / 1000) + 60;
  if (forceRefresh || expiresSoon) {
    try {
      session = await refreshSession();
    } catch {
      clearMemberSession();
      return null;
    }
  }
  return session.access_token;
}

export async function getMemberAuthUser(): Promise<MemberAuthUser | null> {
  let token = await getMemberAccessToken();
  if (!token) return null;
  try {
    return await authRequest<MemberAuthUser>("user", undefined, token);
  } catch {
    token = await getMemberAccessToken(true);
    if (!token) return null;
    try {
      return await authRequest<MemberAuthUser>("user", undefined, token);
    } catch {
      clearMemberSession();
      return null;
    }
  }
}

export async function signOutMember() {
  const token = await getMemberAccessToken();
  try {
    if (token) await authRequest("logout", {}, token);
  } finally {
    clearMemberSession();
  }
}
