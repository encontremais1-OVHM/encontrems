import { createFileRoute } from "@tanstack/react-router";
import {
  ArrowLeft, ArrowRight, Bell, BriefcaseBusiness, Check, ChevronRight, CircleUserRound,
  Compass, Eye, EyeOff, Handshake, Home, LockKeyhole, LogOut, MessageCircle, MoreHorizontal,
  Plus, Search, Send, ShieldCheck, Store, Users, UserRound, X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ANGOLA_PROVINCES } from "@/lib/angola";
import { clearMemberSession, getMemberAuthUser, consumeEmailConfirmation, signInWithEmailPassword, signOutMember, signUpWithEmail } from "@/lib/member-auth";
import {
  getConversations, getMessages, getPlatformBootstrap, joinCommunity, publishCommunityPost,
  registerMemberProfile, sendPlatformMessage, startConversation,
  type PlatformBootstrap, type PlatformCommunity, type PlatformConversation, type PlatformMessage, type PlatformPost,
} from "@/lib/member-platform-api";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/app")({
  head: () => ({
    meta: [
      { title: "A minha Encontre+ — Comunidade. Oportunidade. Conexão." },
      { name: "description", content: "Encontra comunidades, pessoas e oportunidades na Encontre+." },
    ],
  }),
  component: MemberApp,
});

type Mode = "checking" | "welcome" | "signup" | "otp" | "login" | "profile" | "app";
type Tab = "home" | "communities" | "publish" | "messages" | "profile";

const featureItems: Array<{ icon: LucideIcon; label: string }> = [
  { icon: Users, label: "Comunidades" },
  { icon: Store, label: "Negócios" },
  { icon: Handshake, label: "Parcerias" },
];

const navItems: Array<{ id: Tab; label: string; icon: LucideIcon }> = [
  { id: "home", label: "Início", icon: Home },
  { id: "communities", label: "Comunidades", icon: Users },
  { id: "publish", label: "Publicar", icon: Plus },
  { id: "messages", label: "Mensagens", icon: MessageCircle },
  { id: "profile", label: "Perfil", icon: UserRound },
];

function phoneDigits(value: string) {
  let digits = value.replace(/\D/g, "");
  if (digits.startsWith("00244")) digits = digits.slice(2);
  if (digits.startsWith("244")) return digits;
  if (digits.length === 9) return "244" + digits;
  return digits;
}

function MemberApp() {
  const [mode, setMode] = useState<Mode>("checking");
  const [tab, setTab] = useState<Tab>("home");
  const [bootstrap, setBootstrap] = useState<PlatformBootstrap | null>(null);
  const [conversations, setConversations] = useState<PlatformConversation[]>([]);
  const [activeConversation, setActiveConversation] = useState<string | null>(null);
  const [messages, setMessages] = useState<PlatformMessage[]>([]);
  const [search, setSearch] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [fullName, setFullName] = useState("");
  const [otp, setOtp] = useState("");
  const [city, setCity] = useState("");
  const [province, setProvince] = useState("");
  const [postText, setPostText] = useState("");
  const [postCommunity, setPostCommunity] = useState("");
  const [messageText, setMessageText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refresh = useCallback(async () => {
    const data = await getPlatformBootstrap();
    setBootstrap(data);
    const chats = await getConversations().catch(() => ({ conversations: [] }));
    setConversations(chats.conversations);
    setMode("app");
    return data;
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        await consumeEmailConfirmation();
        const user = await getMemberAuthUser();
        if (!alive) return;
        if (!user) { const auth = new URLSearchParams(window.location.search).get("auth"); setMode(auth === "signup" ? "signup" : auth === "login" ? "login" : "welcome"); return; }
        try {
          await refresh();
        } catch (e) {
          if (!alive) return;
          if ((e as { code?: string }).code === "PROFILE_REQUIRED" && user.email_confirmed_at) {
            try {
              const metadata = user.user_metadata || {};
              const profileName = String(metadata.full_name || "").trim();
              const profilePhone = phoneDigits(String(metadata.phone || ""));
              setFullName(profileName);
              setPhone(profilePhone);
              if (profileName.length >= 3 && /^244\d{9}$/.test(profilePhone)) {
                await registerMemberProfile({ full_name: profileName, phone: profilePhone, city: "", province: "", accepted_terms: true });
                await refresh();
              } else setMode("profile");
            } catch { setMode("profile"); }
          } else if ((e as { code?: string }).code === "PROFILE_REQUIRED") setMode("profile");
          else { clearMemberSession(); setMode("welcome"); }
        }
      } catch {
        if (alive) setMode("welcome");
      }
    })();
    return () => { alive = false; };
  }, [refresh]);

  useEffect(() => {
    if (!activeConversation || mode !== "app") return;
    let alive = true;
    const loadMessages = () => {
      getMessages(activeConversation).then((result) => { if (alive) setMessages(result.messages); })
        .catch((e) => { if (alive) setError(e instanceof Error ? e.message : "Não foi possível carregar as mensagens."); });
    };
    loadMessages();
    const interval = window.setInterval(loadMessages, 5000);
    return () => { alive = false; window.clearInterval(interval); };
  }, [activeConversation, mode]);

  useEffect(() => {
    if (tab !== "messages" || mode !== "app") return;
    let alive = true;
    const loadConversations = () => {
      getConversations().then((result) => { if (alive) setConversations(result.conversations); }).catch(() => undefined);
    };
    const interval = window.setInterval(loadConversations, 10000);
    return () => { alive = false; window.clearInterval(interval); };
  }, [tab, mode]);

  const joined = useMemo(() => bootstrap?.communities.filter((community) => community.membership?.status === "active") ?? [], [bootstrap]);
  const filteredCommunities = useMemo(() => {
    const term = search.trim().toLocaleLowerCase("pt-AO");
    const list = bootstrap?.communities ?? [];
    return term ? list.filter((item) => (item.name + " " + (item.description || "")).toLocaleLowerCase("pt-AO").includes(term)) : list;
  }, [bootstrap, search]);

  async function run(action: () => Promise<unknown>, success?: string) {
    setBusy(true); setError(""); setNotice("");
    try {
      await action();
      if (success) setNotice(success);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível concluir a operação.");
    } finally { setBusy(false); }
  }

  async function handleSignup(e: FormEvent) {
    e.preventDefault();
    const normalized = phoneDigits(phone);
    if (!/^244\d{9}$/.test(normalized)) { setError("Indica um número angolano válido, por exemplo 923 000 000."); return; }
    if (!email.trim() || !/^[^\s@]+@[^\s@]+\\.[^\s@]+$/.test(email.trim())) { setError("Indica um endereço de e-mail válido."); return; }
    if (password.length < 8) { setError("A palavra-passe deve ter pelo menos 8 caracteres."); return; }
    if (!acceptedTerms) { setError("Tens de aceitar os termos de utilização e a política de privacidade."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await signUpWithEmail(email, normalized, password, fullName.trim());
      setPhone(normalized);
      if (result.needsEmailConfirmation) {
        setMode("otp");
        setNotice("Enviámos um link de confirmação para o teu e-mail. Abre a mensagem e confirma a conta. Depois serás encaminhado para o teu painel.");
      } else {
        setMode("profile");
        setNotice("Conta criada. Vamos completar o teu perfil.");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível criar a conta.");
    } finally { setBusy(false); }
  }

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    if (!email.trim() || !/^[^\s@]+@[^\s@]+\\.[^\s@]+$/.test(email.trim())) { setError("Indica um endereço de e-mail válido."); return; }
    setBusy(true); setError("");
    try {
      await signInWithEmailPassword(email, password);
      try { await refresh(); }
      catch (e) {
        if ((e as { code?: string }).code === "PROFILE_REQUIRED") setMode("profile");
        else throw e;
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível iniciar sessão.");
    } finally { setBusy(false); }
  }

  async function handleProfile(e: FormEvent) {
    e.preventDefault();
    if (!acceptedTerms) { setError("Tens de aceitar os termos de utilização e a política de privacidade."); return; }
    await run(async () => {
      await registerMemberProfile({ full_name: fullName.trim(), phone: phoneDigits(phone), city: city.trim(), province, accepted_terms: true });
      await refresh();
    }, "Perfil criado com sucesso.");
  }

  async function handleJoin(community: PlatformCommunity) {
    await run(async () => {
      await joinCommunity(community.id);
      await refresh();
    }, "Já fazes parte desta comunidade!");
  }

  async function handlePublish(e: FormEvent) {
    e.preventDefault();
    if (!postCommunity) { setError("Escolhe primeiro a comunidade onde pretendes publicar."); return; }
    await run(async () => {
      await publishCommunityPost(postCommunity, postText);
      setPostText("");
      await refresh();
      setTab("home");
    }, "Publicação partilhada com a comunidade.");
  }

  async function openConversation(memberId: string) {
    await run(async () => {
      const result = await startConversation(memberId);
      setActiveConversation(result.conversation_id);
      const chats = await getConversations();
      setConversations(chats.conversations);
      setTab("messages");
    });
  }

  async function handleSendMessage(e: FormEvent) {
    e.preventDefault();
    if (!activeConversation || !messageText.trim()) return;
    await run(async () => {
      await sendPlatformMessage(activeConversation, messageText.trim());
      setMessageText("");
      const result = await getMessages(activeConversation);
      setMessages(result.messages);
      const chats = await getConversations();
      setConversations(chats.conversations);
    });
  }

  async function handleSignOut() {
    await signOutMember();
    setBootstrap(null); setConversations([]); setMessages([]); setActiveConversation(null);
    setPassword(""); setMode("welcome"); setTab("home");
  }

  if (mode === "checking") return <div className="flex min-h-screen items-center justify-center bg-slate-50"><div className="text-center"><div className="mx-auto size-10 animate-spin rounded-full border-4 border-blue-100 border-t-blue-700"/><p className="mt-4 text-sm text-slate-500">A preparar a tua Encontre+…</p></div></div>;

  if (mode !== "app") {
    return <AuthScreen mode={mode} setMode={setMode} phone={phone} setPhone={setPhone} email={email} setEmail={setEmail} password={password} setPassword={setPassword} acceptedTerms={acceptedTerms} setAcceptedTerms={setAcceptedTerms} fullName={fullName} setFullName={setFullName} otp={otp} setOtp={setOtp} city={city} setCity={setCity} province={province} setProvince={setProvince} busy={busy} error={error} notice={notice} onSignup={handleSignup} onLogin={handleLogin} onProfile={handleProfile}/>;
  }

  const profile = bootstrap?.profile;
  const posts = bootstrap?.posts ?? [];
  const activeChat = conversations.find((item) => item.id === activeConversation) ?? null;

  return (
    <div className="min-h-screen bg-[#f4f7fc] text-slate-900">
      <div className="mx-auto flex min-h-screen max-w-[1600px]">
        <aside className="sticky top-0 hidden h-screen w-[248px] shrink-0 flex-col bg-[#102c5c] px-4 py-6 text-white lg:flex">
          <Brand dark/>
          <div className="mt-9 flex items-center gap-3 rounded-2xl bg-white/10 p-3">
            <Avatar name={profile?.full_name || "Membro"}/>
            <div className="min-w-0"><p className="truncate text-sm font-bold">{profile?.full_name}</p><p className="text-xs text-blue-200">Membro Encontre+</p></div>
          </div>
          <nav className="mt-7 space-y-1">
            {navItems.map((item) => <NavButton key={item.id} item={item} active={tab === item.id} onClick={() => setTab(item.id)} dark/>)}
          </nav>
          <div className="mt-auto rounded-2xl border border-white/10 bg-white/5 p-4">
            <p className="text-sm font-bold">Juntos encontramos mais.</p>
            <p className="mt-1 text-xs leading-relaxed text-blue-200">Comunidade. Oportunidade. Conexão.</p>
          </div>
          <button onClick={handleSignOut} className="mt-4 flex items-center gap-3 rounded-xl px-3 py-2 text-sm text-blue-100 hover:bg-white/10"><LogOut size={18}/> Terminar sessão</button>
        </aside>

        <div className="min-w-0 flex-1">
          <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/90 backdrop-blur-xl">
            <div className="flex h-[72px] items-center gap-3 px-4 sm:px-7">
              <div className="lg:hidden"><Brand/></div>
              <div className="relative ml-auto hidden max-w-xl flex-1 md:block">
                <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400"/>
                <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Pesquisar comunidades, pessoas e oportunidades…" className="h-11 rounded-full border-slate-200 bg-slate-50 pl-10"/>
              </div>
              <button onClick={() => setTab("messages")} className="relative rounded-full p-2.5 text-slate-600 hover:bg-slate-100" aria-label="Mensagens"><MessageCircle size={21}/>{conversations.length > 0 && <span className="absolute right-1 top-1 size-2 rounded-full bg-orange-500"/>}</button>
              <button onClick={() => setTab("profile")} className="flex items-center gap-2 rounded-full p-1.5 hover:bg-slate-50"><Avatar name={profile?.full_name || "Membro"} small/><span className="hidden max-w-32 truncate text-sm font-semibold sm:block">{profile?.full_name}</span><ChevronRight className="hidden size-4 text-slate-400 sm:block"/></button>
            </div>
          </header>

          <main className="mx-auto max-w-[1240px] px-4 pb-28 pt-6 sm:px-7 lg:pb-10">
            {error && <Notice tone="error" onClose={() => setError("")}>{error}</Notice>}
            {notice && <Notice tone="success" onClose={() => setNotice("")}>{notice}</Notice>}
            {tab === "home" && <HomeTab profile={profile} joined={joined} communities={bootstrap?.communities ?? []} posts={posts} onTab={setTab} onJoin={handleJoin} onMessage={openConversation} busy={busy}/>}
            {tab === "communities" && <CommunitiesTab communities={filteredCommunities} search={search} setSearch={setSearch} onJoin={handleJoin} busy={busy}/>}
            {tab === "publish" && <PublishTab joined={joined} selected={postCommunity} setSelected={setPostCommunity} body={postText} setBody={setPostText} onSubmit={handlePublish} busy={busy}/>}
            {tab === "messages" && <MessagesTab conversations={conversations} active={activeChat} messages={messages} currentMemberId={profile?.id || ""} text={messageText} setText={setMessageText} onSelect={setActiveConversation} onSend={handleSendMessage}/>}
            {tab === "profile" && <ProfileTab profile={profile} joined={joined} onSignOut={handleSignOut}/>}
          </main>
        </div>
      </div>
      <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200 bg-white/95 px-2 pb-[max(env(safe-area-inset-bottom),8px)] pt-2 backdrop-blur-xl lg:hidden">
        <div className="mx-auto grid max-w-xl grid-cols-5 gap-1">
          {navItems.map((item) => <NavButton key={item.id} item={item} active={tab === item.id} onClick={() => setTab(item.id)}/>)}
        </div>
      </nav>
    </div>
  );
}

function AuthScreen(props: {
  mode: Exclude<Mode, "checking" | "app">; setMode: (mode: Mode) => void; phone: string; setPhone: (v: string) => void; email: string; setEmail: (v: string) => void;
  password: string; setPassword: (v: string) => void; acceptedTerms: boolean; setAcceptedTerms: (v: boolean) => void; fullName: string; setFullName: (v: string) => void;
  otp: string; setOtp: (v: string) => void; city: string; setCity: (v: string) => void; province: string; setProvince: (v: string) => void;
  busy: boolean; error: string; notice: string; onSignup: (e: FormEvent) => void;
  onLogin: (e: FormEvent) => void; onProfile: (e: FormEvent) => void;
}) {
  const signup = props.mode === "signup";
  const login = props.mode === "login";
  const otp = props.mode === "otp";
  const profile = props.mode === "profile";
  return (
    <div className="min-h-screen bg-[#f4f7fc]">
      <header className="mx-auto flex max-w-7xl items-center justify-between px-5 py-5"><Brand/><a href="/" className="text-sm font-semibold text-blue-800 hover:underline">Voltar ao site</a></header>
      <div className="mx-auto grid min-h-[calc(100vh-88px)] max-w-6xl items-center gap-10 px-5 pb-12 pt-4 lg:grid-cols-[1fr_440px]">
        <div className="hidden lg:block">
          <div className="inline-flex items-center gap-2 rounded-full bg-blue-100 px-4 py-2 text-sm font-bold text-blue-800"><Handshake size={17}/> Comunidade. Oportunidade. Conexão.</div>
          <h1 className="mt-6 max-w-2xl text-5xl font-black leading-[1.08] tracking-tight text-[#102c5c]">Encontra pessoas. Descobre oportunidades. <span className="text-blue-700">Cresce em conjunto.</span></h1>
          <p className="mt-5 max-w-xl text-lg leading-relaxed text-slate-600">Entra em comunidades organizadas por setor, conhece comerciantes, encontra fornecedores e cria relações que podem transformar-se em negócios.</p>
          <div className="mt-9 grid max-w-xl grid-cols-3 gap-3">
            {featureItems.map(({ icon: Icon, label }) => <div key={label} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"><Icon size={22} className="text-blue-700"/><p className="mt-3 text-sm font-bold text-slate-800">{label}</p></div>)}
          </div>
        </div>
        <div className="mx-auto w-full max-w-[440px] rounded-[28px] border border-slate-200 bg-white p-6 shadow-[0_24px_70px_-30px_rgba(16,44,92,.28)] sm:p-8">
          <div className="mb-7 lg:hidden"><Brand/></div>
          <div className="mb-6">
            <p className="text-xs font-bold uppercase tracking-[.15em] text-orange-500">{profile ? "Quase a terminar" : otp ? "Confirmação por e-mail" : "Bem-vindo à Encontre+"}</p>
            <h2 className="mt-2 text-2xl font-black text-[#102c5c]">{profile ? "Completa o teu perfil" : otp ? "Confirma o teu e-mail" : login ? "Entrar na tua conta" : signup ? "Criar a minha conta" : "Faz parte da Encontre+"}</h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-500">{profile ? "Confirma o teu nome e indica a tua localização para te aproximarmos de oportunidades relevantes." : otp ? "Enviámos um link para o endereço indicado. Abre o teu e-mail e clica no link para activar a conta. Depois volta aqui para entrar." : login ? "Acede às tuas comunidades, conversas e oportunidades." : "Cria uma conta gratuita e começa a descobrir comunidades e pessoas."}</p>
          </div>
          {props.error && <Notice tone="error">{props.error}</Notice>}
          {props.notice && <Notice tone="success">{props.notice}</Notice>}
          {profile ? (
            <form onSubmit={props.onProfile} className="space-y-4">
              <Field label="Nome completo"><Input required minLength={3} value={props.fullName} onChange={(e) => props.setFullName(e.target.value)} placeholder="O teu nome completo"/></Field>
              <Field label="Província"><select required value={props.province} onChange={(e) => props.setProvince(e.target.value)} className="h-11 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm"><option value="">Seleciona a província</option>{ANGOLA_PROVINCES.map((item) => <option key={item} value={item}>{item}</option>)}</select></Field>
              <Field label="Cidade / Município"><Input required value={props.city} onChange={(e) => props.setCity(e.target.value)} placeholder="Ex.: Luanda, Viana"/></Field>
              <label className="flex items-start gap-2 text-xs leading-relaxed text-slate-500"><input type="checkbox" required checked={props.acceptedTerms} onChange={(e) => props.setAcceptedTerms(e.target.checked)} className="mt-0.5 size-4 rounded border-slate-300 accent-blue-700"/> <span>Li e aceito os termos de utilização e a política de privacidade da Encontre+.</span></label>
              <Button disabled={props.busy} className="h-12 w-full rounded-xl bg-blue-700 font-bold hover:bg-blue-800">{props.busy ? "A guardar…" : "Concluir e entrar"} <ArrowRight className="ml-2 size-4"/></Button>
            </form>
          ) : otp ? (
            <div className="space-y-4">
              <div className="rounded-xl bg-blue-50 p-4 text-sm leading-relaxed text-blue-900">Confirma o endereço de e-mail através do link que enviámos. Se não encontrares a mensagem, verifica também a pasta de spam ou correio não solicitado.</div>
              <Button onClick={() => props.setMode("login")} className="h-12 w-full rounded-xl bg-blue-700 font-bold hover:bg-blue-800">Já confirmei — entrar</Button>
              <button type="button" onClick={() => props.setMode("signup")} className="w-full text-sm font-semibold text-blue-700">Voltar ao registo</button>
            </div>
          ) : login ? (
            <form onSubmit={props.onLogin} className="space-y-4">
              <Field label="Endereço de e-mail"><Input required type="email" value={props.email} onChange={(e) => props.setEmail(e.target.value)} placeholder="nome@exemplo.com" autoComplete="email"/></Field>
              <Field label="Palavra-passe"><Input required type="password" value={props.password} onChange={(e) => props.setPassword(e.target.value)} placeholder="A tua palavra-passe" autoComplete="current-password"/></Field>
              <Button disabled={props.busy} className="h-12 w-full rounded-xl bg-blue-700 font-bold hover:bg-blue-800">{props.busy ? "A entrar…" : "Entrar"}</Button>
              <button type="button" onClick={() => props.setMode("signup")} className="w-full text-sm font-semibold text-blue-700">Ainda não tens conta? Criar conta</button>
            </form>
          ) : signup ? (
            <form onSubmit={props.onSignup} className="space-y-4">
              <Field label="Nome completo"><Input required minLength={3} value={props.fullName} onChange={(e) => props.setFullName(e.target.value)} placeholder="Como te chamas?" autoComplete="name"/></Field>
              <Field label="Endereço de e-mail"><Input required type="email" value={props.email} onChange={(e) => props.setEmail(e.target.value)} placeholder="nome@exemplo.com" autoComplete="email"/></Field>
              <Field label="Número de WhatsApp"><Input required value={props.phone} onChange={(e) => props.setPhone(e.target.value)} placeholder="923 000 000" autoComplete="tel"/></Field>
              <Field label="Criar palavra-passe"><Input required minLength={8} type="password" value={props.password} onChange={(e) => props.setPassword(e.target.value)} placeholder="Mínimo de 8 caracteres" autoComplete="new-password"/></Field>
              <label className="flex items-start gap-2 text-xs leading-relaxed text-slate-500"><input type="checkbox" required checked={props.acceptedTerms} onChange={(e) => props.setAcceptedTerms(e.target.checked)} className="mt-0.5 size-4 rounded border-slate-300 accent-blue-700"/> <span>Li e aceito os termos de utilização e a política de privacidade da Encontre+.</span></label>
              <Button disabled={props.busy} className="h-12 w-full rounded-xl bg-blue-700 font-bold hover:bg-blue-800">{props.busy ? "A criar conta…" : "Criar conta gratuita"} <ArrowRight className="ml-2 size-4"/></Button>
              <button type="button" onClick={() => props.setMode("login")} className="w-full text-sm font-semibold text-blue-700">Já tens conta? Entrar</button>
            </form>
          ) : (
            <div className="space-y-3">
              <Button onClick={() => props.setMode("signup")} className="h-12 w-full rounded-xl bg-orange-500 font-bold text-white hover:bg-orange-600">Criar conta gratuita <ArrowRight className="ml-2 size-4"/></Button>
              <Button onClick={() => props.setMode("login")} variant="outline" className="h-12 w-full rounded-xl border-slate-200 font-bold text-slate-800">Já tenho conta</Button>
              <div className="mt-5 flex items-center justify-center gap-2 text-xs text-slate-400"><ShieldCheck size={15}/> A tua conta é protegida pelo Supabase Auth e confirmada por e-mail</div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function HomeTab({ profile, joined, communities, posts, onTab, onJoin, onMessage, busy }: {
  profile?: PlatformBootstrap["profile"]; joined: PlatformCommunity[]; communities: PlatformCommunity[]; posts: PlatformPost[];
  onTab: (tab: Tab) => void; onJoin: (community: PlatformCommunity) => void; onMessage: (id: string) => void; busy: boolean;
}) {
  const suggestions = communities.filter((item) => !item.membership);
  return <div className="space-y-7">
    <div className="relative overflow-hidden rounded-[26px] bg-gradient-to-r from-[#102c5c] via-[#174d9b] to-[#2679cf] p-6 text-white sm:p-8">
      <div className="relative z-10 max-w-2xl"><p className="text-sm font-semibold text-blue-100">Bem-vindo à tua comunidade digital</p><h1 className="mt-2 text-3xl font-black leading-tight sm:text-4xl">Olá, {profile?.full_name?.split(" ")[0] || "bem-vindo"}! Encontra novas oportunidades.</h1><p className="mt-3 max-w-xl text-sm leading-relaxed text-blue-100 sm:text-base">Descobre pessoas, fornecedores e profissionais nos setores que te interessam.</p><Button onClick={() => onTab("communities")} className="mt-5 rounded-xl bg-orange-500 font-bold text-white hover:bg-orange-600">Explorar comunidades <ArrowRight className="ml-2 size-4"/></Button></div>
      <div className="pointer-events-none absolute -right-8 -top-14 size-64 rounded-full border-[34px] border-white/10"/>
      <div className="pointer-events-none absolute -bottom-20 right-28 size-48 rounded-full bg-orange-400/20 blur-2xl"/>
    </div>
    <section>
      <SectionHeading title="As minhas comunidades" action="Ver todas" onAction={() => onTab("communities")}/>
      {joined.length ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">{joined.slice(0,4).map((community) => <CommunityCard key={community.id} community={community} joined onJoin={() => onTab("communities")}/>)}</div> : <EmptyPanel title="Ainda não participas numa comunidade" text="Descobre os setores disponíveis e entra nos espaços que fazem sentido para ti." action="Descobrir comunidades" onClick={() => onTab("communities")}/>}
    </section>
    {suggestions.length > 0 && <section><SectionHeading title="Comunidades para descobrir" action="Explorar" onAction={() => onTab("communities")}/><div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">{suggestions.slice(0,3).map((community) => <CommunityCard key={community.id} community={community} onJoin={() => onJoin(community)} busy={busy}/>)}</div></section>}
    <section><SectionHeading title="Novidades e publicações" subtitle="Acompanha o mural oficial e a atividade das tuas comunidades."/><div className="space-y-4">{posts.length ? posts.map((post) => <PostCard key={post.id} post={post} onMessage={onMessage}/>) : <EmptyPanel title="Ainda não há publicações" text="As novidades oficiais e as conversas das tuas comunidades vão aparecer aqui."/>}</div></section>
  </div>;
}

function CommunitiesTab({ communities, search, setSearch, onJoin, busy }: {
  communities: PlatformCommunity[]; search: string; setSearch: (v: string) => void; onJoin: (community: PlatformCommunity) => void; busy: boolean;
}) {
  return <div className="space-y-6"><div><p className="text-sm font-semibold text-blue-700">Descoberta</p><h1 className="mt-1 text-3xl font-black text-[#102c5c]">Comunidades</h1><p className="mt-2 text-sm text-slate-500">Entra nos setores que te aproximam das pessoas e oportunidades que procuras.</p></div><div className="relative max-w-xl"><Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400"/><Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Pesquisar comunidades…" className="h-12 rounded-xl bg-white pl-10"/></div>{communities.length ? <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{communities.map((community) => <CommunityCard key={community.id} community={community} joined={community.membership?.status === "active"} onJoin={() => onJoin(community)} busy={busy}/>)}</div> : <EmptyPanel title="Não encontrámos comunidades" text="Tenta outra pesquisa ou volta mais tarde."/ >}</div>;
}

function PublishTab({ joined, selected, setSelected, body, setBody, onSubmit, busy }: {
  joined: PlatformCommunity[]; selected: string; setSelected: (v: string) => void; body: string; setBody: (v: string) => void; onSubmit: (e: FormEvent) => void; busy: boolean;
}) {
  return <div className="mx-auto max-w-2xl space-y-6"><div><p className="text-sm font-semibold text-blue-700">Partilha com a comunidade</p><h1 className="mt-1 text-3xl font-black text-[#102c5c]">Criar publicação</h1><p className="mt-2 text-sm text-slate-500">Os membros publicam dentro das comunidades de que fazem parte. O mural geral é reservado à comunicação oficial da Encontre+.</p></div>{joined.length ? <form onSubmit={onSubmit} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7"><Field label="Onde queres publicar?"><select required value={selected} onChange={(e) => setSelected(e.target.value)} className="h-11 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm"><option value="">Seleciona uma comunidade</option>{joined.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field><Field label="A tua publicação"><Textarea required maxLength={5000} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Partilha uma oferta, procura um fornecedor, apresenta um serviço ou propõe uma parceria…" className="min-h-40 resize-y"/></Field><div className="mt-4 flex items-center justify-between gap-3"><span className="text-xs text-slate-400">{body.length}/5000 caracteres</span><Button disabled={busy || !selected || !body.trim()} className="rounded-xl bg-blue-700 font-bold hover:bg-blue-800"><Plus className="mr-2 size-4"/> Publicar</Button></div></form> : <EmptyPanel title="Primeiro, entra numa comunidade" text="Só podes publicar nos setores de que fazes parte."/>}</div>;
}

function MessagesTab({ conversations, active, messages, currentMemberId, text, setText, onSelect, onSend }: {
  conversations: PlatformConversation[]; active: PlatformConversation | null; messages: PlatformMessage[]; currentMemberId: string; text: string; setText: (v: string) => void;
  onSelect: (id: string | null) => void; onSend: (e: FormEvent) => void;
}) {
  return <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"><div className="grid min-h-[560px] md:grid-cols-[300px_1fr]"><aside className={cn("border-r border-slate-100",active && "hidden md:block")}><div className="border-b border-slate-100 p-5"><h1 className="text-xl font-black text-[#102c5c]">Mensagens</h1><p className="mt-1 text-xs text-slate-500">As tuas conversas privadas.</p></div>{conversations.length ? conversations.map((item) => <button key={item.id} onClick={() => onSelect(item.id)} className={cn("flex w-full items-center gap-3 border-b border-slate-50 p-4 text-left hover:bg-slate-50",active?.id === item.id && "bg-blue-50")}><Avatar name={item.other_member?.full_name || "Membro"}/><div className="min-w-0 flex-1"><p className="truncate text-sm font-bold">{item.other_member?.full_name || "Membro Encontre+"}</p><p className="truncate text-xs text-slate-500">{item.last_message?.body || "Inicia a tua conversa"}</p></div></button>) : <div className="p-6 text-center text-sm text-slate-500">Ainda não tens conversas. Encontra alguém numa comunidade para começar.</div>}</aside><section className={cn("flex min-h-[560px] flex-col",!active && "hidden md:flex")}>{active ? <><div className="flex items-center gap-3 border-b border-slate-100 p-4"><button className="md:hidden" onClick={() => onSelect(null)} aria-label="Voltar"><ArrowLeft size={18}/></button><Avatar name={active.other_member?.full_name || "Membro"}/><div><p className="text-sm font-bold">{active.other_member?.full_name || "Membro Encontre+"}</p><p className="text-xs text-slate-500">Conversa privada</p></div></div><div className="flex-1 space-y-3 overflow-y-auto bg-[#f7f9fc] p-4">{messages.map((message) => <div key={message.id} className={cn("flex",message.sender_member_id === currentMemberId ? "justify-end" : "justify-start")}><div className={cn("max-w-[82%] rounded-2xl px-4 py-2.5 text-sm shadow-sm",message.sender_member_id === currentMemberId ? "rounded-br-md bg-blue-700 text-white" : "rounded-bl-md border border-slate-100 bg-white text-slate-800")}>{message.body}<p className={cn("mt-1 text-right text-[10px]",message.sender_member_id === currentMemberId ? "text-blue-100" : "text-slate-400")}>{new Date(message.created_at).toLocaleTimeString("pt-AO",{hour:"2-digit",minute:"2-digit"})}</p></div></div>)}</div><form onSubmit={onSend} className="flex gap-2 border-t border-slate-100 p-3"><Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Escreve uma mensagem…" className="h-11 rounded-full bg-slate-50"/><Button disabled={!text.trim()} size="icon" className="size-11 shrink-0 rounded-full bg-blue-700"><Send size={17}/></Button></form></> : <div className="flex flex-1 flex-col items-center justify-center p-8 text-center"><div className="flex size-16 items-center justify-center rounded-full bg-blue-50 text-blue-700"><MessageCircle size={28}/></div><h2 className="mt-4 text-lg font-bold text-slate-800">As tuas conversas</h2><p className="mt-2 max-w-sm text-sm text-slate-500">Escolhe uma conversa ou conhece alguém numa comunidade para iniciar uma nova mensagem.</p></div>}</section></div></div>;
}

function ProfileTab({ profile, joined, onSignOut }: { profile?: PlatformBootstrap["profile"]; joined: PlatformCommunity[]; onSignOut: () => void }) {
  return <div className="mx-auto max-w-3xl space-y-6"><div><p className="text-sm font-semibold text-blue-700">A tua identidade</p><h1 className="mt-1 text-3xl font-black text-[#102c5c]">O meu perfil</h1></div><div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"><div className="flex items-center gap-4"><Avatar name={profile?.full_name || "Membro"} large/><div><h2 className="text-xl font-black text-slate-900">{profile?.full_name}</h2><p className="mt-1 text-sm text-slate-500">{profile?.city}{profile?.province ? ", " + profile.province : ""}</p><span className="mt-2 inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700"><Check size={13}/> Conta ativa</span></div></div><div className="mt-6 grid gap-3 border-t border-slate-100 pt-5 sm:grid-cols-2"><div><p className="text-xs text-slate-400">Telefone confirmado</p><p className="mt-1 font-semibold text-slate-800">{profile?.phone}</p></div><div><p className="text-xs text-slate-400">Comunidades</p><p className="mt-1 font-semibold text-slate-800">{joined.length} comunidades</p></div></div></div><div className="rounded-2xl border border-slate-200 bg-white p-5"><h3 className="font-bold text-slate-900">As minhas comunidades</h3><div className="mt-3 space-y-2">{joined.length ? joined.map((item) => <div key={item.id} className="flex items-center gap-3 rounded-xl bg-slate-50 p-3"><CommunityImage community={item}/><span className="text-sm font-semibold">{item.name}</span></div>) : <p className="text-sm text-slate-500">Ainda não participas em comunidades.</p>}</div></div><Button variant="outline" onClick={onSignOut} className="rounded-xl border-slate-200 text-slate-700"><LogOut className="mr-2 size-4"/> Terminar sessão</Button></div>;
}

function PostCard({ post, onMessage }: { post: PlatformPost; onMessage: (id: string) => void }) {
  return <article className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"><div className="flex items-center gap-3 p-4"><Avatar name={post.is_official ? "Encontre+" : post.author?.full_name || "Membro"}/><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><p className="text-sm font-bold text-slate-900">{post.is_official ? "Encontre+" : post.author?.full_name || "Membro Encontre+"}</p>{post.is_official && <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-bold text-blue-700">OFICIAL</span>}</div><p className="text-xs text-slate-500">{post.is_official ? "Mural geral Encontre+" : post.community?.name || "Comunidade"} · {new Date(post.published_at).toLocaleDateString("pt-AO")}</p></div><button className="rounded-full p-2 text-slate-400 hover:bg-slate-50" aria-label="Mais opções"><MoreHorizontal size={18}/></button></div><div className="px-4 pb-4"><p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-700">{post.body}</p>{post.media_url && <img src={post.media_url} alt="" className="mt-3 max-h-80 w-full rounded-xl object-cover"/>}<div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-xs font-semibold text-slate-500"><span>Publicação {post.is_official ? "institucional" : "da comunidade"}</span>{post.author_member_id && post.author && <button onClick={() => onMessage(post.author!.id)} className="inline-flex items-center gap-1 text-blue-700 hover:underline"><MessageCircle size={14}/> Conversar</button>}</div></div></article>;
}

function CommunityCard({ community, joined = false, onJoin, busy = false }: { community: PlatformCommunity; joined?: boolean; onJoin: () => void; busy?: boolean }) {
  return <article className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"><CommunityImage community={community} wide/><div className="p-4"><h3 className="font-bold text-slate-900">{community.name}</h3><p className="mt-1 line-clamp-2 min-h-10 text-xs leading-relaxed text-slate-500">{community.description || "Um espaço para conhecer pessoas, partilhar experiências e descobrir oportunidades neste setor."}</p><Button disabled={busy || joined} onClick={onJoin} variant={joined ? "outline" : "default"} className={cn("mt-4 w-full rounded-xl font-bold",!joined && "bg-blue-700 hover:bg-blue-800")}>{joined ? "Já participas" : "Entrar na comunidade"}{!joined && <ArrowRight className="ml-2 size-4"/>}</Button></div></article>;
}

function CommunityImage({ community, wide = false }: { community: PlatformCommunity; wide?: boolean }) {
  return community.image_url ? <img src={community.image_url} alt="" className={cn("w-full object-cover",wide ? "h-32" : "size-11 rounded-xl")}/> : <div className={cn("flex items-center justify-center bg-gradient-to-br from-blue-100 to-indigo-100 font-black text-blue-800",wide ? "h-32 w-full text-3xl" : "size-11 rounded-xl text-lg")}>{community.name.slice(0,1).toUpperCase()}</div>;
}

function Brand({ dark = false }: { dark?: boolean }) {
  return <div className="flex items-center gap-2"><div className={cn("flex size-10 items-center justify-center rounded-xl text-lg font-black",dark ? "bg-white text-blue-900" : "bg-[#102c5c] text-white")}>E<span className="text-orange-500">+</span></div><div><p className={cn("text-xl font-black leading-none",dark ? "text-white" : "text-[#102c5c]")}>Encontre<span className="text-orange-500">+</span></p><p className={cn("mt-1 text-[9px] font-semibold",dark ? "text-blue-200" : "text-slate-500")}>Comunidade. Oportunidade. Conexão.</p></div></div>;
}

function Avatar({ name, small = false, large = false }: { name: string; small?: boolean; large?: boolean }) {
  const initials = name.split(/\s+/).slice(0,2).map((part) => part[0]).join("").toUpperCase();
  return <div className={cn("flex shrink-0 items-center justify-center rounded-full bg-blue-100 font-black text-blue-800",large ? "size-20 text-2xl" : small ? "size-9 text-xs" : "size-11 text-sm")}>{initials || "E+"}</div>;
}

function NavButton({ item, active, onClick, dark = false }: { item: { id: Tab; label: string; icon: typeof Home }; active: boolean; onClick: () => void; dark?: boolean }) {
  const Icon = item.icon;
  return <button onClick={onClick} className={cn("flex items-center gap-3 rounded-xl px-3 py-3 text-sm font-semibold transition-colors",dark ? active ? "bg-blue-600 text-white shadow-lg shadow-blue-950/20" : "text-blue-100 hover:bg-white/10" : "flex-col justify-center gap-1 px-1 py-1.5 text-[10px] sm:text-xs",!dark && (active ? "text-blue-700" : "text-slate-400 hover:text-slate-700"))}><Icon className={cn(dark ? "size-5" : "size-5 sm:size-[21px]",item.id === "publish" && !dark && "rounded-full bg-orange-500 p-1 text-white size-8")}/><span>{item.label}</span></button>;
}

function SectionHeading({ title, subtitle, action, onAction }: { title: string; subtitle?: string; action?: string; onAction?: () => void }) {
  return <div className="mb-3 flex items-end justify-between gap-3"><div><h2 className="text-lg font-black text-[#102c5c]">{title}</h2>{subtitle && <p className="mt-1 text-xs text-slate-500">{subtitle}</p>}</div>{action && <button onClick={onAction} className="shrink-0 text-xs font-bold text-blue-700 hover:underline">{action} <ChevronRight className="inline size-3"/></button>}</div>;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="space-y-1.5"><Label className="text-sm font-semibold text-slate-700">{label}</Label>{children}</div>;
}

function Notice({ tone, children, onClose }: { tone: "error" | "success"; children: React.ReactNode; onClose?: () => void }) {
  return <div className={cn("mb-4 flex items-start justify-between gap-3 rounded-xl border px-3 py-2.5 text-sm",tone === "error" ? "border-red-200 bg-red-50 text-red-700" : "border-emerald-200 bg-emerald-50 text-emerald-700")}>{children}{onClose && <button onClick={onClose} aria-label="Fechar"><X size={15}/></button>}</div>;
}

function EmptyPanel({ title, text, action, onClick }: { title: string; text: string; action?: string; onClick?: () => void }) {
  return <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center"><div className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-blue-50 text-blue-700"><Compass size={23}/></div><h3 className="mt-3 font-bold text-slate-800">{title}</h3><p className="mx-auto mt-1 max-w-md text-sm text-slate-500">{text}</p>{action && onClick && <Button onClick={onClick} className="mt-4 rounded-xl bg-blue-700">{action}</Button>}</div>;
}
