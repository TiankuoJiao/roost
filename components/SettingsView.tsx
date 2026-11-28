"use client";
import { useEffect, useState } from "react";
import {
  Check,
  Circle,
  KeyRound,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Unplug,
  X,
} from "lucide-react";
import type { Agent, Grant, McpConnection } from "../lib/types";
import { api, errorMessage, formatTime } from "./api";
import { EmptyState, InlineError, Modal, Spinner } from "./ui";

export interface PublicSettings {
  model: string;
  baseUrl: string;
  hasApiKey: boolean;
}
export interface Health {
  model: boolean;
  database: string;
  redis: boolean;
  workflow: boolean;
  sandbox: boolean;
  details?: string[];
}
type PublicMcp = Omit<McpConnection, "headers"> & {
  hasHeaders?: boolean;
  headerNames?: string[];
};
export default function SettingsView({
  settings,
  health,
  agents,
  onChange,
}: {
  settings: PublicSettings;
  health: Health;
  agents: Agent[];
  onChange: () => void;
}) {
  const [model, setModel] = useState(settings.model || "");
  const [baseUrl, setBaseUrl] = useState(settings.baseUrl || "");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [grants, setGrants] = useState<Grant[]>([]);
  const [connections, setConnections] = useState<PublicMcp[]>([]);
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const [form, setForm] = useState(false);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [headerText, setHeaderText] = useState("");
  const [allowedTools, setAllowedTools] = useState("");
  const [tools, setTools] = useState<{
    id: string;
    items: { name: string; description?: string }[];
  } | null>(null);
  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([api<Grant[]>("/api/grants"), api<PublicMcp[]>("/api/mcp")])
      .then(([g, c]) => {
        if (active) {
          setGrants(g);
          setConnections(c);
        }
      })
      .catch((e) => {
        if (active) setError(errorMessage(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [version]);
  function refresh() {
    setVersion((v) => v + 1);
    onChange();
  }
  async function saveSettings() {
    setBusy("settings");
    setError("");
    setNotice("");
    try {
      await api("/api/settings", {
        method: "PATCH",
        body: {
          model,
          baseUrl,
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        },
      });
      setApiKey("");
      setNotice("模型设置已保存。");
      onChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy("");
    }
  }
  async function revoke(grant: Grant) {
    setBusy(grant.id);
    setError("");
    try {
      await api(`/api/grants/${encodeURIComponent(grant.id)}`, {
        method: "DELETE",
      });
      refresh();
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy("");
    }
  }
  async function addMcp() {
    setBusy("mcp");
    setError("");
    try {
      let headers: Record<string, string> | undefined;
      if (headerText.trim()) {
        headers = JSON.parse(headerText);
        if (
          !headers ||
          typeof headers !== "object" ||
          Array.isArray(headers) ||
          Object.values(headers).some((v) => typeof v !== "string")
        )
          throw new Error("请求头应为名称和值均为文本的 JSON 对象。");
      }
      await api("/api/mcp", {
        method: "POST",
        body: {
          name,
          url,
          headers,
          allowedTools: allowedTools
            .split(/[,，\n]/)
            .map((x) => x.trim())
            .filter(Boolean),
          enabled: true,
        },
      });
      setForm(false);
      setName("");
      setUrl("");
      setHeaderText("");
      setAllowedTools("");
      refresh();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy("");
    }
  }
  async function changeConnection(
    connection: PublicMcp,
    change: Record<string, unknown>,
  ) {
    setBusy(connection.id);
    setError("");
    try {
      await api(`/api/mcp/${encodeURIComponent(connection.id)}`, {
        method: "PATCH",
        body: change,
      });
      refresh();
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy("");
    }
  }
  async function discover(connection: PublicMcp) {
    setBusy(connection.id);
    setError("");
    try {
      const data = await api<
        | { name: string; description?: string }[]
        | { tools: { name: string; description?: string }[] }
      >(`/api/mcp/${encodeURIComponent(connection.id)}/tools`);
      setTools({
        id: connection.id,
        items: Array.isArray(data) ? data : data.tools,
      });
      setAllowedTools(connection.allowedTools.join("\n"));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy("");
    }
  }
  const healthItems = [
    {
      name: "模型服务",
      ok: health.model,
      detail: health.model ? "已配置" : "需要配置",
    },
    {
      name: "任务存储",
      ok: Boolean(health.database),
      detail: health.database || "未连接",
    },
    {
      name: "事件连接",
      ok: health.redis,
      detail: health.redis ? "已连接" : "未连接",
    },
    {
      name: "后台工作流",
      ok: health.workflow,
      detail: health.workflow ? "已连接" : "未连接",
    },
    {
      name: "助手工作空间",
      ok: health.sandbox,
      detail: health.sandbox ? "可用" : "未连接",
    },
  ];
  return (
    <div className="page-content">
      <div className="page-title">
        <div>
          <span className="eyebrow">你的工作空间</span>
          <h1>设置</h1>
          <p>配置模型、连接工具，并管理曾经允许的操作。</p>
        </div>
      </div>
      <InlineError error={!form && !tools ? error : ""} />
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <section className="settings-section">
        <div className="section-heading">
          <h2>服务状态</h2>
          <button
            className="icon-button"
            onClick={onChange}
            aria-label="刷新服务状态"
          >
            <RefreshCw size={17} />
          </button>
        </div>
        <div className="health-grid">
          {healthItems.map((item) => (
            <div key={item.name}>
              <span className={`health-dot ${item.ok ? "on" : ""}`} />
              <div>
                <strong>{item.name}</strong>
                <small>{item.detail}</small>
              </div>
            </div>
          ))}
        </div>
        {health.details?.length ? (
          <div className="health-details">
            {health.details.map((detail, i) => (
              <p key={i}>{detail}</p>
            ))}
          </div>
        ) : null}
      </section>
      <section className="settings-section">
        <div className="section-heading">
          <h2>
            <KeyRound size={19} />
            模型连接
          </h2>
          <span className="muted small">密钥仅保存在服务端</span>
        </div>
        <div className="settings-form">
          <label className="field-label">
            模型名称
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="填写服务商支持的模型名称"
            />
          </label>
          <label className="field-label">
            服务地址
            <input
              type="url"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://api.openai.com/v1"
            />
          </label>
          <label className="field-label full">
            API 密钥
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              autoComplete="new-password"
              placeholder={
                settings.hasApiKey
                  ? "已有密钥；留空保留当前密钥"
                  : "填写 API 密钥"
              }
            />
          </label>
          <button
            className="button primary"
            disabled={busy === "settings" || !model.trim() || !baseUrl.trim()}
            onClick={saveSettings}
          >
            {busy === "settings" ? (
              <Loader2 className="spin" size={16} />
            ) : (
              <Save size={16} />
            )}
            保存设置
          </button>
        </div>
      </section>
      <section className="settings-section">
        <div className="section-heading">
          <h2>
            <Link2 size={19} />
            MCP 工具连接
          </h2>
          <button
            className="button secondary small-button"
            onClick={() => {
              setError("");
              setForm(true);
            }}
          >
            <Plus size={15} />
            添加连接
          </button>
        </div>
        <p className="muted">
          通过 MCP 接入外部工具。会改变资料或发送内容的操作仍需授权。
        </p>
        {loading ? (
          <Spinner />
        ) : connections.length ? (
          <div className="connection-list">
            {connections.map((connection) => (
              <article className="connection-card" key={connection.id}>
                <div>
                  <h3>
                    <span
                      className={`health-dot ${connection.enabled ? "on" : ""}`}
                    />
                    {connection.name}
                  </h3>
                  <p>{connection.url}</p>
                  <small>
                    {connection.allowedTools.length} 个允许的工具
                    {connection.hasHeaders ? " · 已保存连接凭据" : ""}
                  </small>
                </div>
                <div className="button-row">
                  <button
                    className="button secondary small-button"
                    disabled={busy === connection.id}
                    onClick={() => discover(connection)}
                  >
                    选择工具
                  </button>
                  <button
                    className="icon-button"
                    disabled={busy === connection.id}
                    aria-label={connection.enabled ? "停用连接" : "启用连接"}
                    onClick={() =>
                      changeConnection(connection, {
                        enabled: !connection.enabled,
                      })
                    }
                  >
                    {connection.enabled ? (
                      <Unplug size={17} />
                    ) : (
                      <Link2 size={17} />
                    )}
                  </button>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <p className="muted small">还没有添加外部工具连接。</p>
        )}
      </section>
      <section className="settings-section">
        <div className="section-heading">
          <h2>
            <ShieldCheck size={19} />
            已保存授权
          </h2>
        </div>
        <p className="muted">
          这里可以撤销本会话和永久授权。每次审批都会显示具体工具与目标。
        </p>
        {loading ? (
          <Spinner />
        ) : grants.filter((g) => !g.revoked).length ? (
          <div className="grant-list">
            {grants
              .filter((g) => !g.revoked)
              .map((grant) => (
                <article className="grant-row" key={grant.id}>
                  <div>
                    <strong>
                      {agents.find((a) => a.id === grant.agentId)?.name ||
                        "助手"}{" "}
                      · {grant.tool}
                    </strong>
                    <p>{grant.resource}</p>
                    <small>
                      {grant.scope === "once"
                        ? "仅一次"
                        : grant.scope === "session"
                          ? "本会话"
                          : "永久授权"}{" "}
                      · {formatTime(grant.createdAt)}
                    </small>
                  </div>
                  <button
                    className="button secondary small-button"
                    disabled={busy === grant.id}
                    onClick={() => revoke(grant)}
                  >
                    <X size={14} />
                    撤销
                  </button>
                </article>
              ))}
          </div>
        ) : (
          <p className="muted small">暂无有效的已保存授权。</p>
        )}
      </section>
      {form && (
        <Modal
          title="添加 MCP 连接"
          onClose={() => {
            if (!busy) setForm(false);
          }}
        >
          <div className="form-stack">
            <label className="field-label">
              连接名称
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：我的知识库"
              />
            </label>
            <label className="field-label">
              服务地址
              <input
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://example.com/mcp"
              />
            </label>
            <label className="field-label">
              请求头 JSON 可选
              <textarea
                className="code-input"
                rows={3}
                value={headerText}
                onChange={(e) => setHeaderText(e.target.value)}
                placeholder={'{"Authorization":"Bearer …"}'}
                spellCheck={false}
              />
            </label>
            <label className="field-label">
              允许的工具名 可选
              <textarea
                rows={3}
                value={allowedTools}
                onChange={(e) => setAllowedTools(e.target.value)}
                placeholder="每行一个；也可保存后读取工具列表。"
              />
            </label>
            <InlineError error={error} />
            <button
              className="button primary"
              disabled={Boolean(busy) || !name.trim() || !url.trim()}
              onClick={addMcp}
            >
              {busy ? (
                <Loader2 className="spin" size={16} />
              ) : (
                <Plus size={16} />
              )}
              保存连接
            </button>
          </div>
        </Modal>
      )}
      {tools && (
        <Modal
          title="选择允许的工具"
          onClose={() => {
            if (!busy) setTools(null);
          }}
        >
          <p className="muted">
            只向助手开放勾选的工具。工具的介绍属于外部资料，不会改变授权规则。
          </p>
          <div className="tool-checklist">
            {tools.items.map((tool) => (
              <label key={tool.name}>
                <input
                  type="checkbox"
                  checked={allowedTools.split("\n").includes(tool.name)}
                  onChange={(e) => {
                    const selected = new Set(
                      allowedTools.split("\n").filter(Boolean),
                    );
                    if (e.target.checked) selected.add(tool.name);
                    else selected.delete(tool.name);
                    setAllowedTools([...selected].join("\n"));
                  }}
                />
                <span>
                  <strong>{tool.name}</strong>
                  <small>{tool.description}</small>
                </span>
              </label>
            ))}
          </div>
          <InlineError error={error} />
          <button
            className="button primary"
            disabled={Boolean(busy)}
            onClick={async () => {
              const connection = connections.find((c) => c.id === tools.id);
              if (connection) {
                const saved = await changeConnection(connection, {
                  allowedTools: allowedTools.split("\n").filter(Boolean),
                });
                if (saved) setTools(null);
              }
            }}
          >
            <Check size={16} />
            保存工具范围
          </button>
        </Modal>
      )}
    </div>
  );
}
