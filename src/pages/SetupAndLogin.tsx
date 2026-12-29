import React, { useState } from "react";
import { Activity, ArrowRight, KeyRound, ShieldCheck } from "lucide-react";
import { apiFetch } from "../api";
import type { UserPublic } from "../../shared/types";

interface SetupAndLoginProps {
  initialized: boolean;
  brandName?: string;
  onAuthenticated: (user: UserPublic) => void;
}

export function SetupAndLogin({
  initialized,
  brandName = "脉搏工坊",
  onAuthenticated,
}: SetupAndLoginProps) {
  const [username, setUsername] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [jobTitle, setJobTitle] = useState("创始人 / 项目总负责");
  const [generalResp, setGeneralResp] = useState(
    "负责公司整体项目规划、核心需求决策、人员分工与交付质量验收"
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (!initialized) {
        const res = await apiFetch<{ user: UserPublic }>("/api/auth/setup", {
          method: "POST",
          body: JSON.stringify({
            username,
            name,
            password,
            jobTitle,
            generalResponsibilities: generalResp,
          }),
        });
        if (res.user) onAuthenticated(res.user);
      } else {
        const res = await apiFetch<{ user: UserPublic }>("/api/auth/login", {
          method: "POST",
          body: JSON.stringify({ username, password }),
        });
        if (res.user) onAuthenticated(res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "操作失败");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="auth-screen">
      <div className="auth-card">
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 20 }}>
          <div className="brand-mark">
            <Activity size={20} strokeWidth={2} />
          </div>
          <div>
            <h1 style={{ fontSize: 21, fontWeight: 800, margin: 0 }}>
              {initialized ? `${brandName} · 团队汇报登录` : "初始化管理员账号"}
            </h1>
            <p style={{ fontSize: 13.5, color: "var(--ink-secondary)", margin: "2px 0 0" }}>
              {initialized
                ? "极简记录每日进展，AI 自动对齐项目目标"
                : "首次启用系统，请创建您的主管理员账号"}
            </p>
          </div>
        </div>

        {error && (
          <div className="banner-error" style={{ marginBottom: 16 }} role="alert">
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="field-group">
            <label className="field-label" htmlFor="auth-username">
              登录账号
            </label>
            <input
              id="auth-username"
              className="input-control"
              type="text"
              autoComplete="username"
              placeholder={initialized ? "输入手机号或姓名拼音账号" : "例如：admin 或手机号"}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
            />
          </div>

          {!initialized && (
            <>
              <div className="field-group">
                <label className="field-label" htmlFor="auth-name">
                  您的姓名
                </label>
                <input
                  id="auth-name"
                  className="input-control"
                  type="text"
                  placeholder="例如：张总 / 王明"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor="auth-job">
                  岗位头衔
                </label>
                <input
                  id="auth-job"
                  className="input-control"
                  type="text"
                  value={jobTitle}
                  onChange={(e) => setJobTitle(e.target.value)}
                  required
                />
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor="auth-resp">
                  常态职责描述（供 AI 理解角色背景）
                </label>
                <textarea
                  id="auth-resp"
                  className="textarea-control"
                  style={{ minHeight: 78 }}
                  value={generalResp}
                  onChange={(e) => setGeneralResp(e.target.value)}
                  required
                />
              </div>
            </>
          )}

          <div className="field-group">
            <label className="field-label" htmlFor="auth-password">
              登录密码
            </label>
            <input
              id="auth-password"
              className="input-control"
              type="password"
              autoComplete={initialized ? "current-password" : "new-password"}
              placeholder={initialized ? "请输入登录密码" : "设置至少 6 位密码"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>

          <button
            type="submit"
            className="btn-primary"
            style={{ width: "100%", marginTop: 6 }}
            disabled={submitting}
          >
            {initialized ? (
              <>
                <KeyRound size={17} strokeWidth={1.9} />
                <span>{submitting ? "正在验证..." : "进入工作台"}</span>
              </>
            ) : (
              <>
                <ShieldCheck size={17} strokeWidth={1.9} />
                <span>{submitting ? "正在创建..." : "完成初始化并进入系统"}</span>
              </>
            )}
            <ArrowRight size={16} strokeWidth={2} />
          </button>
        </form>
      </div>
    </div>
  );
}
