import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Check, Copy, Download, ExternalLink, QrCode, RefreshCw, X } from "lucide-react";
import { apiFetch } from "../api";
import type { UserPublic } from "../../shared/types";

interface QrCodeModalProps {
  currentUser: UserPublic;
  onClose: () => void;
}

export function QrCodeModal({ currentUser, onClose }: QrCodeModalProps) {
  const [mode, setMode] = useState<"team" | "personal">("team");
  const [personalToken, setPersonalToken] = useState<string>("");
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [copied, setCopied] = useState(false);
  const [loadingToken, setLoadingToken] = useState(false);

  const baseOrigin = window.location.origin;
  const targetUrl =
    mode === "team"
      ? `${baseOrigin}/checkin`
      : personalToken
        ? `${baseOrigin}/checkin?token=${encodeURIComponent(personalToken)}`
        : `${baseOrigin}/checkin`;

  async function ensurePersonalToken(rotate = false) {
    setLoadingToken(true);
    try {
      const res = await apiFetch<{ token: string }>("/api/checkin/my-token", {
        method: "POST",
        body: JSON.stringify({ rotate }),
      });
      setPersonalToken(res.token);
    } finally {
      setLoadingToken(false);
    }
  }

  useEffect(() => {
    if (mode === "personal" && !personalToken) {
      void ensurePersonalToken(false);
    }
  }, [mode]);

  useEffect(() => {
    QRCode.toDataURL(targetUrl, {
      width: 280,
      margin: 2,
      color: {
        dark: "#16120e",
        light: "#ffffff",
      },
    })
      .then((url) => setQrDataUrl(url))
      .catch(() => {});
  }, [targetUrl]);

  async function handleCopy() {
    await navigator.clipboard.writeText(targetUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  function handleDownloadPng() {
    if (!qrDataUrl) return;
    const a = document.createElement("a");
    a.href = qrDataUrl;
    a.download = mode === "team" ? "团队扫码写日报台卡.png" : `${currentUser.name}-专属日报打卡码.png`;
    a.click();
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="扫码与群推送填报入口">
      <div className="modal-card" style={{ maxWidth: 480 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <QrCode size={20} color="var(--terra)" />
            <h2 style={{ margin: 0, fontSize: 19, fontWeight: 800 }}>日报快捷填报二维码与入口</h2>
          </div>
          <button type="button" className="btn-ghost" onClick={onClose} aria-label="关闭弹窗">
            <X size={18} />
          </button>
        </div>

        <div style={{ display: "flex", justifyContent: "center", marginBottom: 16 }}>
          <div className="seg-bar">
            <button
              type="button"
              className={`seg-btn ${mode === "team" ? "active" : ""}`}
              onClick={() => setMode("team")}
            >
              团队通用扫码台卡
            </button>
            <button
              type="button"
              className={`seg-btn ${mode === "personal" ? "active" : ""}`}
              onClick={() => setMode("personal")}
            >
              我的免登专属打卡码
            </button>
          </div>
        </div>

        <div
          className="sand-well"
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            textAlign: "center",
            padding: "22px 18px",
            gap: 12,
          }}
        >
          <div
            style={{
              background: "#ffffff",
              padding: 14,
              borderRadius: 18,
              border: "1px solid var(--hairline)",
              boxShadow: "0 6px 20px rgba(16,18,23,0.06)",
            }}
          >
            {qrDataUrl ? (
              <img
                src={qrDataUrl}
                alt="日报填报二维码"
                width={220}
                height={220}
                style={{ display: "block" }}
              />
            ) : (
              <div style={{ width: 220, height: 220, display: "grid", placeItems: "center" }}>
                生成中...
              </div>
            )}
          </div>

          <div>
            <strong style={{ fontSize: 15.5, display: "block" }}>
              {mode === "team"
                ? "微信 / 飞书 / 钉钉扫一扫 · 60 秒梳理今日工作"
                : `${currentUser.name} 的个人免输密码直达码`}
            </strong>
            <p className="field-hint" style={{ marginTop: 4 }}>
              {mode === "team"
                ? "可打印贴在办公区或发到团队群；机器人每日提醒卡片也会自动附带此填报入口。"
                : "仅限本人手机扫码或添加微信收藏，点开即自动识别您的身份与负责事项（请勿转发他人）。"}
            </p>
          </div>

          <code
            style={{
              fontSize: 12,
              background: "var(--surface)",
              padding: "7px 12px",
              borderRadius: 8,
              width: "100%",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              border: "1px solid var(--hairline)",
            }}
          >
            {targetUrl}
          </code>
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginTop: 16, flexWrap: "wrap" }}>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="btn-primary" onClick={() => void handleCopy()}>
              {copied ? <Check size={15} /> : <Copy size={15} />}
              <span>{copied ? "已复制填报链接" : "复制直达链接"}</span>
            </button>
            <button type="button" className="btn-secondary" onClick={handleDownloadPng}>
              <Download size={15} />
              <span>下载二维码</span>
            </button>
          </div>

          {mode === "personal" ? (
            <button
              type="button"
              className="btn-ghost"
              disabled={loadingToken}
              onClick={() => void ensurePersonalToken(true)}
            >
              <RefreshCw size={14} />
              <span>重置专属码</span>
            </button>
          ) : (
            <a
              href="/checkin"
              target="_blank"
              rel="noreferrer"
              className="btn-ghost"
              style={{ textDecoration: "none" }}
            >
              <ExternalLink size={14} />
              <span>预览填报页</span>
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
