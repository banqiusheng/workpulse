import React, { Suspense, lazy, useEffect, useState } from "react";
import {
  Activity,
  BarChart3,
  ClipboardList,
  GitMerge,
  KeyRound,
  LogOut,
  PenSquare,
  QrCode,
  Settings,
  Users,
} from "lucide-react";
import { apiFetch, clearAllSwrCache, readSwrCache, writeSwrCache } from "./api";
import type { UserPublic, WorkspaceBrandSettings } from "../shared/types";
import { AvatarBadge } from "./components/VisualPrimitives";
import { SetupAndLogin } from "./pages/SetupAndLogin";
import { HomeDailyOverview, type DailyOverviewPayload } from "./pages/HomeDailyOverview";
import type { WorkspacePayload } from "./pages/TodayWorkspace";

// 路由级按需懒加载：首页「今日日报总览」直出，次级工作区空闲静默预热
const TodayWorkspace = lazy(() =>
  import("./pages/TodayWorkspace").then((m) => ({ default: m.TodayWorkspace }))
);
const ProjectsPage = lazy(() =>
  import("./pages/ProjectsPage").then((m) => ({ default: m.ProjectsPage }))
);
const MeetingsHubPage = lazy(() =>
  import("./pages/MeetingsHubPage").then((m) => ({ default: m.MeetingsHubPage }))
);
const GrowthPortraitsPage = lazy(() =>
  import("./pages/GrowthPortraitsPage").then((m) => ({ default: m.GrowthPortraitsPage }))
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

type NavTab = "home" | "write" | "projects" | "meetings" | "team_growth" | "settings";

interface BootstrapPayload {
  initialized: boolean;
  brand?: WorkspaceBrandSettings;
  user: UserPublic | null;
  workspace: WorkspacePayload | null;
  overview?: DailyOverviewPayload | null;
}

const DEFAULT_BRAND: WorkspaceBrandSettings = {
  brandName: "脉搏工坊",
  brandSubtitle: "日报 · 甘特 · 成长画像",
  publicBaseUrl: "",
};

export function App() {
  const [isStandaloneCheckin, setIsStandaloneCheckin] = useState(() =>
    window.location.pathname.startsWith("/checkin")
  );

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
  const [bootOverview, setBootOverview] = useState<DailyOverviewPayload | null>(
    cachedBoot?.overview ?? null
  );
  const [mySubmittedToday, setMySubmittedToday] = useState<boolean>(
    Boolean(cachedBoot?.overview?.mySubmittedToday ?? cachedBoot?.workspace?.dailyReport)
  );

  // 默认首页直达「今日日报总览」（多少人写了、多少人没写、写了的人折叠浏览）
  const [activeTab, setActiveTab] = useState<NavTab>("home");
  const [teamSubTab, setTeamSubTab] = useState<"portraits" | "roster">("portraits");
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
    apiFetch<BootstrapPayload>("/api/bootstrap")
      .then((res) => {
        setInitialized(res.initialized);
        if (res.brand) setBrand(res.brand);
        setUser(res.user);
        setBootWorkspace(res.workspace);
        setBootOverview(res.overview ?? null);
        if (res.user) {
          const submitted = Boolean(
            res.overview?.mySubmittedToday ?? res.workspace?.dailyReport
          );
          setMySubmittedToday(submitted);
          writeSwrCache("boot", res);
          if (res.workspace) {
            writeSwrCache(`workspace_${res.user.id}`, res.workspace);
          }
          if (res.overview) {
            writeSwrCache(`home_overview_${res.user.id}`, res.overview);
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

  useEffect(() => {
    if (!user || isStandaloneCheckin) return;
    const timer = window.setTimeout(() => {
      void import("./pages/TodayWorkspace");
      void import("./pages/ProjectsPage");
    }, 400);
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
    if (tab === "today" || tab === "write") {
      setActiveTab("write");
    } else if (tab === "dashboard" || tab === "home") {
      setActiveTab("home");
    } else if (tab === "team") {
      setTeamSubTab("roster");
      setActiveTab("team_growth");
    } else if (tab === "growth" || tab === "team_growth") {
      setTeamSubTab("portraits");
      setActiveTab("team_growth");
    } else {
      setActiveTab(tab as NavTab);
    }
    if (projectId) {
      setJumpProjectId(projectId);
    }
  }

  async function handleLogout() {
    clearAllSwrCache();
    await apiFetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    setUser(null);
    setBootWorkspace(null);
    setBootOverview(null);
    setActiveTab("home");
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
        <div className="sidebar-rail" />
        <div className="main-stage">
          <div className="bento-card" style={{ height: 76 }} />
          <div className="bento-card" style={{ height: 340 }} />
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
          setBootOverview(null);
          writeSwrCache("boot", { initialized: true, brand, user: u, workspace: null });
          setActiveTab("home");
        }}
      />
    );
  }

  const dailyWorkNav: Array<{
    key: NavTab;
    label: string;
    icon: React.ReactNode;
    badge?: { text: string; cls: string };
  }> = [
    {
      key: "home",
      label: "今日日报",
      icon: <ClipboardList size={17} strokeWidth={1.85} />,
    },
    {
      key: "write",
      label: "写日报 · 周报",
      icon: <PenSquare size={17} strokeWidth={1.85} />,
      badge: mySubmittedToday
        ? { text: "已写", cls: "nav-status-pill done" }
        : { text: "待写", cls: "nav-status-pill todo" },
    },
    {
      key: "projects",
      label: "项目甘特图",
      icon: <BarChart3 size={17} strokeWidth={1.85} />,
    },
    {
      key: "meetings",
      label: "会议转待办",
      icon: <GitMerge size={17} strokeWidth={1.85} />,
    },
  ];

  const orgNav: Array<{ key: NavTab; label: string; icon: React.ReactNode }> = [
    {
      key: "team_growth",
      label: user.systemRole === "admin" ? "团队与画像" : "成长画像",
      icon: <Users size={17} strokeWidth={1.85} />,
    },
    ...(user.systemRole === "admin"
      ? [
          {
            key: "settings" as NavTab,
            label: "系统设置",
            icon: <Settings size={17} strokeWidth={1.85} />,
          },
        ]
      : []),
  ];

  const mobileNav = [...dailyWorkNav.slice(0, 3), orgNav[0]];

  return (
    <>
      <div className="mobile-topbar">
        <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
          <div className="brand-mark" style={{ width: 28, height: 28, borderRadius: 8 }}>
            <Activity size={15} />
          </div>
          <strong style={{ fontSize: 15 }}>{brand.brandName}</strong>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            className="dock-mini-btn"
            style={{ padding: "5px 9px" }}
            onClick={() => setShowQrModal(true)}
          >
            <QrCode size={13} />
            <span>扫码</span>
          </button>
          <button
            type="button"
            className="dock-mini-btn"
            style={{ padding: "5px 9px" }}
            onClick={() => void handleLogout()}
          >
            退出
          </button>
        </div>
      </div>

      <div className="app-shell">
        <aside className="sidebar-rail" aria-label="主导航栏">
          <div>
            <div className="brand-block">
              <div className="brand-mark">
                <Activity size={17} strokeWidth={2.1} />
              </div>
              <div style={{ minWidth: 0 }}>
                <p className="brand-title">{brand.brandName}</p>
                <p className="brand-sub">{brand.brandSubtitle}</p>
              </div>
            </div>

            <div className="nav-group">
              <div className="nav-group-label">日常工作</div>
              <nav className="nav-list">
                {dailyWorkNav.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={`nav-btn ${activeTab === item.key ? "active" : ""}`}
                    onMouseEnter={() => {
                      if (item.key === "write") void import("./pages/TodayWorkspace");
                      if (item.key === "projects") void import("./pages/ProjectsPage");
                      if (item.key === "meetings") void import("./pages/MeetingsHubPage");
                    }}
                    onClick={() => setActiveTab(item.key)}
                  >
                    <span className="nav-btn-left">
                      {item.icon}
                      <span>{item.label}</span>
                    </span>
                    {item.badge && <span className={item.badge.cls}>{item.badge.text}</span>}
                  </button>
                ))}
              </nav>
            </div>

            <div className="nav-group">
              <div className="nav-group-label">团队与设置</div>
              <nav className="nav-list">
                {orgNav.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={`nav-btn ${activeTab === item.key ? "active" : ""}`}
                    onMouseEnter={() => {
                      if (item.key === "team_growth") void import("./pages/GrowthPortraitsPage");
                      if (item.key === "settings") void import("./pages/TeamAndSettings");
                    }}
                    onClick={() => setActiveTab(item.key)}
                  >
                    <span className="nav-btn-left">
                      {item.icon}
                      <span>{item.label}</span>
                    </span>
                  </button>
                ))}
              </nav>
            </div>
          </div>

          <div className="sidebar-footer">
            <div className="sidebar-user-row">
              <AvatarBadge name={user.name} size={32} />
              <div style={{ minWidth: 0 }}>
                <div className="sidebar-user-name">{user.name}</div>
                <div className="sidebar-user-role">
                  {user.jobTitle || (user.systemRole === "admin" ? "管理员" : "成员")}
                </div>
              </div>
            </div>

            <div className="sidebar-quick-actions">
              <button
                type="button"
                className="dock-mini-btn"
                title="生成工位扫码填报码"
                onMouseEnter={() => void import("./components/QrCodeModal")}
                onClick={() => setShowQrModal(true)}
              >
                <QrCode size={13} />
                <span>填报码</span>
              </button>
              <button
                type="button"
                className="dock-mini-btn"
                onClick={() => {
                  setPwdMsg(null);
                  setShowPwdModal(true);
                }}
              >
                <KeyRound size={13} />
                <span>密码</span>
              </button>
              <button
                type="button"
                className="dock-mini-btn"
                onClick={() => void handleLogout()}
              >
                <LogOut size={13} />
                <span>退出</span>
              </button>
            </div>
          </div>
        </aside>

        <main className="main-stage">
          {activeTab === "home" && (
            <HomeDailyOverview
              currentUser={user}
              initialOverview={bootOverview}
              onNavigate={handleNavigate}
              onMySubmitStatusChange={setMySubmittedToday}
            />
          )}

          <Suspense fallback={<div className="bento-card" style={{ minHeight: 240 }} />}>
            {activeTab === "write" && (
              <TodayWorkspace
                currentUser={user}
                initialWorkspace={bootWorkspace}
                onNavigate={handleNavigate}
                onOpenQrModal={() => setShowQrModal(true)}
                onSubmittedToday={() => {
                  setMySubmittedToday(true);
                  setBootOverview(null);
                }}
              />
            )}
            {activeTab === "projects" && (
              <ProjectsPage
                currentUser={user}
                initialProjectId={jumpProjectId}
                onClearInitialProject={() => setJumpProjectId(null)}
              />
            )}
            {activeTab === "meetings" && (
              <MeetingsHubPage currentUser={user} onNavigate={handleNavigate} />
            )}
            {activeTab === "team_growth" && (
              <GrowthPortraitsPage
                currentUser={user}
                initialSubTab={teamSubTab}
                onSubTabChange={setTeamSubTab}
              />
            )}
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
          <div className="modal-card" style={{ maxWidth: 400 }}>
            <h3 style={{ margin: "0 0 14px", fontSize: 17, fontWeight: 800 }}>修改登录密码</h3>
            {pwdMsg && (
              <div className="banner-error" style={{ marginBottom: 12 }}>
                {pwdMsg}
              </div>
            )}
            <form
              onSubmit={handleChangePassword}
              style={{ display: "flex", flexDirection: "column", gap: 12 }}
            >
              <div className="field-group">
                <label className="field-label" htmlFor="cp-old">
                  当前密码
                </label>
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
                <label className="field-label" htmlFor="cp-new">
                  新密码（至少 6 位）
                </label>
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
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setShowPwdModal(false)}
                >
                  取消
                </button>
                <button type="submit" className="btn-primary">
                  保存
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
