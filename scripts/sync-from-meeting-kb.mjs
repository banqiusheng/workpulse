#!/usr/bin/env node
/**
 * sync-from-meeting-kb.mjs
 * 将本地会议纪要/逐字稿（.txt / .md / .json，含腾讯会议、飞书妙记、钉钉闪记归档目录）
 * 一键推送至 WorkPulse 脉搏工坊 `/api/integrations/meetings/ingest`，
 * 自动提取项目进展并进入「三要素派单上甘特图」确认池。
 *
 * 用法示例：
 *   node scripts/sync-from-meeting-kb.mjs \
 *     --endpoint https://your-workpulse.example.com \
 *     --token mtg_xxxxxx \
 *     --platform wechat_tencent \
 *     --title "教师档案系统评审会" \
 *     --url "https://share.example.com/minutes-01" \
 *     --file ./transcript.txt
 */

import fs from "node:fs";
import path from "node:path";

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        out[key] = "true";
      } else {
        out[key] = next;
        i++;
      }
    }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv);
  const endpoint = (args.endpoint || process.env.WORKPULSE_URL || "").replace(/\/+$/, "");
  const token = args.token || process.env.WORKPULSE_MEETING_TOKEN || "";
  const filePath = args.file || "";

  if (!endpoint || !token || !filePath) {
    console.error(
      "用法: node scripts/sync-from-meeting-kb.mjs --endpoint <URL> --token <mtg_token> --file <transcript.txt|meeting.json> [--platform feishu|dingtalk|wechat_tencent|manual] [--title <会议名>] [--date YYYY-MM-DD] [--url <纪要或录制链接>]"
    );
    process.exit(1);
  }

  const absPath = path.resolve(filePath);
  const rawFile = fs.readFileSync(absPath, "utf8");

  let title = args.title || path.basename(absPath, path.extname(absPath));
  let platform = args.platform || "wechat_tencent";
  let meetingDate = args.date || undefined;
  let externalUrl = args.url || null;
  let rawTranscript = rawFile;

  if (absPath.endsWith(".json")) {
    const parsed = JSON.parse(rawFile);
    title = args.title || parsed.title || parsed.topic || title;
    meetingDate = args.date || parsed.date || parsed.meetingDate || meetingDate;
    externalUrl = args.url || parsed.shareUrl || parsed.externalUrl || parsed.recordingUrl || null;
    if (typeof parsed.rawTranscript === "string" && parsed.rawTranscript.length >= 10) {
      rawTranscript = parsed.rawTranscript;
    } else if (Array.isArray(parsed.transcript)) {
      rawTranscript = parsed.transcript
        .map((seg) => `${seg.speaker || "发言人"}: ${seg.text || ""}`)
        .join("\n");
    } else {
      rawTranscript = JSON.stringify(parsed, null, 2);
    }
  }

  const res = await fetch(`${endpoint}/api/integrations/meetings/ingest`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Meeting-Token": token,
    },
    body: JSON.stringify({
      platform,
      title,
      meetingDate,
      externalUrl,
      rawTranscript,
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(`[同步失败 HTTP ${res.status}]`, data.error || res.statusText);
    process.exit(1);
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        meetingId: data.meetingId,
        syncedProjectCount: data.syncedProjectCount,
        extractedActionCount: data.extractedActionCount,
        executiveOverview: data.summary?.executiveOverview,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
