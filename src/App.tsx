import React, { Suspense, lazy, useEffect, useState } from "react";
import {
  Activity,
  BarChart3,
  GitMerge,
  KeyRound,
  LayoutDashboard,
  LogOut,
  PenSquare,
  QrCode,
  Settings,
  TrendingUp,
  Users,
} from "lucide-react";
import { apiFetch, clearAllSwrCache, readSwrCache, writeSwrCache } from "./api";
import type { UserPublic, WorkspaceBrandSettings } from "../shared/types";
import { AvatarBadge } from "./components/VisualPrimitives";
import { SetupAndLogin } from "./pages/SetupAndLogin";
import { TodayWorkspace, type WorkspacePayload } from "./pages/TodayWorkspace";

// 路由级按需懒加载：首屏仅下载核心极简包，消除 8 个静态预加载脚本的跨洋并发阻塞！
const ProjectsPage = lazy(() =>
  import("./pages/ProjectsPage").then((m) => ({ default: m.ProjectsPage }))
);
const GrowthPortraitsPage = lazy(() =>
  import("./pages/GrowthPortraitsPage").then((m) => ({ default: m.GrowthPortraitsPage }))
);
const MeetingsHubPage = lazy(() =>
  import("./pages/MeetingsHubPage").then((m) => ({ default: m.MeetingsHubPage }))
);
const AdminDashboard = lazy(() =>
  import("./pages/AdminDashboard").then((m) => ({ default: m.AdminDashboard }))
);
const TeamMembersPage = lazy(() =>
  import("./pages/TeamAndSettings").then((m) => ({ default: m.TeamMembersPage }))
);
const SettingsPage = lazy(() =>
  import("./pages/TeamAndSettings").then((m) => ({ default: m.SettingsPage }))
);
const QrCodeModal = lazy(() =>
  import("./components/QrCodeModal").then((m) => ({ default: m.QrCodeModal }))
);
const StandaloneCheckin = lazy(() =>
  import("./pages/StandaloneCheckin").then((m) => ({ default: m.StandaloneCheckin }))
);

type NavTab =
  | "today"
  | "projects"
  | "growth"
  | "meetings"
  | "dashboard"
  | "team"
  | "settings";

interface BootstrapPayload {
  initialized: boolean;
  brand?: WorkspaceBrandSettings;
  user: UserPublic | null;
  workspace: WorkspacePayload | null;
}

const DEFAULT_BRAND: WorkspaceBrandSettings = {
  brandName: "脉搏工坊",
  brandSubtitle: "项目甘特 · 每日梳理 · 成长画像",
  publicBaseUrl: "",
};

export function App() {
  const [isStandaloneCheckin, setIsStandaloneCheckin] = useState(() =>
    window.location.pathname.startsWith("/checkin")
  );

  // 0ms 本地 SWR 缓存同步水合：二次打开无需等待网络，第一帧直接渲染完整工作台！
  const cachedBoot = readSwrCache<BootstrapPayload>("boot");
  const [booting, setBooting] = useState(!cachedBoot?.user);
  const [initialized, setInitialized] = useState(cachedBoot?.initialized ?? true);
  const [brand, setBrand] = useState<WorkspaceBrandSettings>(
    cachedBoot?.brand ?? DEFAULT_BRAND
  );
  const [user, setUser] = useState<UserPublic | null>(cachedBoot?.user ?? null);
  const [bootWorkspace, setBootWorkspace] = useState<WorkspacePayload | null>(
    cachedBoot?.workspace ?? null
  );

  const [activeTab, setActiveTab] = useState<NavTab>("today");
  const [jumpProjectId, setJumpProjectId] = useState<string | null>(null);
  const [showQrModal, setShowQrModal] = useState(false);

  const [showPwdModal, setShowPwdModal] = useState(false);
  const [curPwd, setCurPwd] = useState("");
  const [newPwd, setNewPwd] = useState("");
  const [pwdMsg, setPwdMsg] = useState<string | null>(null);

  useEffect(() => {
    document.title = `${brand.brandName} · ${brand.brandSubtitle}`;
  }, [brand.brandName, brand.brandSubtitle]);

  useEffect(() => {
    if (isStandaloneCheckin) return;
    // 直接消费 index.html <head> 中已提前并发预加载的 /api/bootstrap 响应
    apiFetch<BootstrapPayload>("/api/bootstrap")
      .then((res) => {
        setInitialized(res.initialized);
        if (res.brand) setBrand(res.brand);
        setUser(res.user);
        setBootWorkspace(res.workspace);
        if (res.user) {
          writeSwrCache("boot", res);
          if (res.workspace) {
            writeSwrCache(`workspace_${res.user.id}`, res.workspace);
          }
        } else {
          clearAllSwrCache();
        }
      })
      .catch(() => {
        if (!cachedBoot?.user) {
          setInitialized(true);
          setUser(null);
        }
      })
      .finally(() => setBooting(false));
  }, [isStandaloneCheckin]);

  // 首屏渲染完成后空闲时间静默预热次级页面脚本，保证点击任意左侧菜单也是 0ms 瞬开
  useEffect(() => {
    if (!user || isStandaloneCheckin) return;
    const timer = window.setTimeout(() => {
      void import("./pages/ProjectsPage");
      void import("./pages/GrowthPortraitsPage");
      if (user.systemRole === "admin") {
        void import("./pages/AdminDashboard");
      }
    }, 450);
    return () => window.clearTimeout(timer);
  }, [user, isStandaloneCheckin]);

  if (isStandaloneCheckin) {
    return (
      <Suspense
        fallback={
          <div className="checkin-standalone-bg">
            <div className="checkin-container">
              <div className="bento-card">正在打开快捷填报卡...</div>
            </div>
          </div>
        }
      >
        <StandaloneCheckin
          onExitToFullApp={() => {
            window.history.pushState({}, "", "/");
            setIsStandaloneCheckin(false);
          }}
        />
      </Suspense>
    );
  }

  function handleNavigate(tab: string, projectId?: string) {
    setActiveTab(tab as NavTab);
    if (projectId) {
      setJumpProjectId(projectId);
    }
  }

  async function handleLogout() {
    clearAllSwrCache();
    await apiFetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    setUser(null);
    setBootWorkspace(null);
    setActiveTab("today");
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setPwdMsg(null);
    try {
      await apiFetch("/api/auth/change-password", {
        method: "POST",
        body: JSON.stringify({ currentPassword: curPwd, newPassword: newPwd }),
      });
      setShowPwdModal(false);
      setCurPwd("");
      setNewPwd("");
    } catch (err) {
      setPwdMsg(err instanceof Error ? err.message : "密码修改失败");
    }
  }

  if (booting) {
    return (
      <div className="app-shell" aria-busy="true">
        <div className="charcoal-dock" />
        <div className="main-stage">
          <div className="bento-card" style={{ height: 88 }} />
          <div className="bento-card" style={{ height: 380 }} />
        </div>
      </div>
    );
  }

  if (!initialized || !user) {
    return (
      <SetupAndLogin
        initialized={initialized}
        brandName={brand.brandName}
        onAuthenticated={(u) => {
          setInitialized(true);
          setUser(u);
          setBootWorkspace(null);
          writeSwrCache("boot", { initialized: true, brand, user: u, workspace: null });
          setActiveTab(u.systemRole === "admin" && !initialized ? "dashboard" : "today");
        }}
      />
    );
  }

  const coreNav: Array<{ key: NavTab; label: string; icon: React.ReactNode }> = [
    { key: "today", label: "每日梳理", icon: <PenSquare size={18} strokeWidth={1.9} /> },
    { key: "projects", label: "人物甘特看板", icon: <BarChart3 size={18} strokeWidth={1.9} /> },
    { key: "growth", label: "全员成长画像", icon: <TrendingUp size={18} strokeWidth={1.9} /> },
    { key: "meetings", label: "会议识别归并", icon: <GitMerge size={18} strokeWidth={1.9} /> },
  ];

  const adminNav: Array<{ key: NavTab; label: string; icon: React.ReactNode }> = [
    { key: "dashboard", label: "管理驾驶舱", icon: <LayoutDashboard size={18} strokeWidth={1.9} /> },
    { key: "team", label: "人员与职责", icon: <Users size={18} strokeWidth={1.9} /> },
    { key: "settings", label: "系统配置", icon: <Settings size={18} strokeWidth={1.9} /> },
  ];

  const mobileNav =
    user.systemRole === "admin"
      ? [coreNav[0], coreNav[1], coreNav[2], adminNav[0], adminNav[1]]
      : coreNav;

  return (
    <>
      <div className="mobile-topbar">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div className="brand-mark" style={{ width: 30, height: 30, borderRadius: 8 }}>
            <Activity size={16} />
          </div>
          <strong style={{ fontSize: 15 }}>{brand.brandName}</strong>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <button
            type="button"
            className="dock-mini-btn"
            style={{ padding: "4px 9px" }}
            onClick={() => setShowQrModal(true)}
          >
            <QrCode size={14} />
            <span>扫码码</span>
          </button>
          <button
            type="button"
            className="dock-mini-btn"
            style={{ padding: "4px 9px" }}
            onClick={() => void handleLogout()}
          >
            退出
          </button>
        </div>
      </div>

      <div className="app-shell">
        <aside className="charcoal-dock" aria-label="主导航栏">
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="brand-block">
              <div className="brand-mark">
                <Activity size={20} strokeWidth={2.2} />
              </div>
              <div>
                <p className="brand-title">{brand.brandName}</p>
                <p className="brand-sub">{brand.brandSubtitle}</p>
              </div>
            </div>

            <div>
              <div className="nav-group-label">工作协同与成长</div>
              <nav className="nav-list">
                {coreNav.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={`nav-btn ${activeTab === item.key ? "active" : ""}`}
                    onMouseEnter={() => {
                      if (item.key === "projects") void import("./pages/ProjectsPage");
                      if (item.key === "growth") void import("./pages/GrowthPortraitsPage");
                      if (item.key === "meetings") void import("./pages/MeetingsHubPage");
                    }}
                    onClick={() => setActiveTab(item.key)}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                  </button>
                ))}
              </nav>
            </div>

            {user.systemRole === "admin" && (
              <div>
                <div className="nav-group-label">组织与管理</div>
                <nav className="nav-list">
                  {adminNav.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      className={`nav-btn ${activeTab === item.key ? "active" : ""}`}
                      onMouseEnter={() => {
                        if (item.key === "dashboard") void import("./pages/AdminDashboard");
                        if (item.key === "team" || item.key === "settings") {
                          void import("./pages/TeamAndSettings");
                        }
                      }}
                      onClick={() => setActiveTab(item.key)}
                    >
                      {item.icon}
                      <span>{item.label}</span>
                    </button>
                  ))}
                </nav>
              </div>
            )}
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <button
              type="button"
              className="dock-qr-cta"
              onMouseEnter={() => void import("./components/QrCodeModal")}
              onClick={() => setShowQrModal(true)}
            >
              <div>
                <strong style={{ fontSize: 13, display: "block", color: "var(--amber)" }}>
                  扫码 / 群卡片填报入口
                </strong>
                <span style={{ fontSize: 11.5, color: "var(--charcoal-muted)" }}>
                  生成工位二维码或免登链接
                </span>
              </div>
              <QrCode size={22} color="var(--amber)" />
            </button>

            <div className="dock-user-card">
              <div className="dock-user-row">
                <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                  <AvatarBadge name={user.name} size={34} />
                  <div style={{ minWidth: 0 }}>
                    <div className="dock-user-name">{user.name}</div>
                    <div
                      className="dock-user-role"
                      style={{
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {user.jobTitle || (user.systemRole === "admin" ? "管理员" : "成员")}
                    </div>
                  </div>
                </div>
              </div>

              <div className="dock-actions">
                <button
                  type="button"
                  className="dock-mini-btn"
                  onClick={() => {
                    setPwdMsg(null);
                    setShowPwdModal(true);
                  }}
                >
                  <KeyRound size={13} />
                  <span>改密码</span>
                </button>
                <button type="button" className="dock-mini-btn" onClick={() => void handleLogout()}>
                  <LogOut size={13} />
                  <span>退出</span>
                </button>
              </div>
            </div>
          </div>
        </aside>

        <main className="main-stage">
          {activeTab === "today" && (
            <TodayWorkspace
              currentUser={user}
              initialWorkspace={bootWorkspace}
              onNavigate={handleNavigate}
              onOpenQrModal={() => setShowQrModal(true)}
            />
          )}
          <Suspense fallback={<div className="bento-card" style={{ minHeight: 280 }} />}>
            {activeTab === "projects" && (
              <ProjectsPage
                currentUser={user}
                initialProjectId={jumpProjectId}
                onClearInitialProject={() => setJumpProjectId(null)}
              />
            )}
            {activeTab === "growth" && <GrowthPortraitsPage currentUser={user} />}
            {activeTab === "meetings" && (
              <MeetingsHubPage currentUser={user} onNavigate={handleNavigate} />
            )}
            {activeTab === "dashboard" && user.systemRole === "admin" && (
              <AdminDashboard onNavigate={handleNavigate} />
            )}
            {activeTab === "team" && user.systemRole === "admin" && <TeamMembersPage />}
            {activeTab === "settings" && user.systemRole === "admin" && <SettingsPage />}
          </Suspense>
        </main>
      </div>

      <nav className="mobile-bottom-nav" aria-label="移动端底部导航">
        {mobileNav.map((item) => (
          <button
            key={item.key}
            type="button"
            className={`mobile-nav-btn ${activeTab === item.key ? "active" : ""}`}
            onClick={() => setActiveTab(item.key)}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      {showQrModal && (
        <Suspense fallback={null}>
          <QrCodeModal currentUser={user} onClose={() => setShowQrModal(false)} />
        </Suspense>
      )}

      {showPwdModal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="修改个人密码">
          <div className="modal-card" style={{ maxWidth: 420 }}>
            <h3 style={{ margin: "0 0 14px", fontSize: 18, fontWeight: 800 }}>修改个人登录密码</h3>
            {pwdMsg && (
              <div className="banner-error" style={{ marginBottom: 12 }}>
                {pwdMsg}
              </div>
            )}
            <form onSubmit={handleChangePassword} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div className="field-group">
                <label className="field-label" htmlFor="cp-old">当前密码</label>
                <input
                  id="cp-old"
                  type="password"
                  className="input-control"
                  value={curPwd}
                  onChange={(e) => setCurPwd(e.target.value)}
                  required
                />
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="cp-new">新密码（至少 6 位）</label>
                <input
                  id="cp-new"
                  type="password"
                  className="input-control"
                  value={newPwd}
                  onChange={(e) => setNewPwd(e.target.value)}
                  minLength={6}
                  required
                />
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 4 }}>
                <button type="button" className="btn-secondary" onClick={() => setShowPwdModal(false)}>
                  取消
                </button>
                <button type="submit" className="btn-primary">
                  保存新密码
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
