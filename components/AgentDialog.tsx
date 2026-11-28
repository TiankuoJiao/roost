"use client";
import { useState } from "react";
import { Check, Loader2, Plus, Settings2, Users } from "lucide-react";
import type { Agent, Room } from "../lib/types";
import { api, errorMessage } from "./api";
import { Avatar, InlineError, Modal } from "./ui";

const toolOptions = [
  ["file.list", "列出文件"],
  ["file.read", "读取文件"],
  ["file.write", "写入文件"],
  ["file.delete", "删除文件"],
  ["shell.exec", "运行命令"],
  ["browser.open", "打开网页"],
  ["browser.snapshot", "读取网页"],
  ["browser.click", "点击网页"],
  ["browser.type", "网页输入"],
  ["browser.screenshot", "网页截图"],
  ["memory.search", "检索记忆"],
  ["memory.save", "保存记忆"],
  ["calendar.list", "读取日程"],
  ["calendar.create", "创建日程"],
  ["skill.run", "运行技能"],
];
export default function AgentDialog({
  agents,
  room,
  onClose,
  onChange,
}: {
  agents: Agent[];
  room?: Room;
  onClose: () => void;
  onChange: () => void;
}) {
  const [members, setMembers] = useState(room?.agentIds || []);
  const [editing, setEditing] = useState<Agent | "new" | null>(null);
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [instructions, setInstructions] = useState("");
  const [color, setColor] = useState("sage");
  const [tools, setTools] = useState(toolOptions.map((t) => t[0]));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function edit(agent: Agent | "new") {
    setEditing(agent);
    setName(agent === "new" ? "" : agent.name);
    setRole(agent === "new" ? "" : agent.role);
    setInstructions(agent === "new" ? "" : agent.instructions);
    setColor(agent === "new" ? "sage" : agent.color);
    setTools(agent === "new" ? toolOptions.map((t) => t[0]) : agent.tools);
    setError("");
  }
  async function saveAgent() {
    setBusy(true);
    setError("");
    try {
      const value = { name, role, instructions, color, tools };
      await api(
        editing === "new"
          ? "/api/agents"
          : `/api/agents/${encodeURIComponent((editing as Agent).id)}`,
        { method: editing === "new" ? "POST" : "PATCH", body: value },
      );
      setEditing(null);
      onChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function saveMembers() {
    if (!room) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/rooms/${encodeURIComponent(room.id)}`, {
        method: "PATCH",
        body: { agentIds: members },
      });
      onChange();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function toggleAgent(agent: Agent) {
    setBusy(true);
    setError("");
    try {
      await api(`/api/agents/${encodeURIComponent(agent.id)}`, {
        method: "PATCH",
        body: { enabled: !agent.enabled },
      });
      onChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={
        editing
          ? editing === "new"
            ? "创建助手"
            : `编辑 ${editing.name}`
          : room
            ? "会话里的助手"
            : "管理助手"
      }
      onClose={() => {
        if (!busy) onClose();
      }}
      wide
    >
      {editing ? (
        <div className="form-stack">
          <div className="form-columns">
            <label className="field-label">
              名字
              <input
                maxLength={40}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="群里可以用 @名字 找到它"
              />
            </label>
            <label className="field-label">
              职责
              <input
                maxLength={100}
                value={role}
                onChange={(e) => setRole(e.target.value)}
                placeholder="例如：资料调研与来源核对"
              />
            </label>
          </div>
          <label className="field-label">
            工作说明
            <textarea
              rows={5}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="它擅长什么、如何交付，以及需要遵守的偏好。"
            />
          </label>
          <label className="field-label">
            识别颜色
            <select value={color} onChange={(e) => setColor(e.target.value)}>
              <option value="sage">鼠尾草绿</option>
              <option value="lavender">浅紫</option>
              <option value="apricot">杏色</option>
              <option value="blue">浅蓝</option>
              <option value="rose">浅玫瑰</option>
            </select>
          </label>
          <fieldset className="tools-fieldset">
            <legend>可使用的工具</legend>
            <div className="tool-options">
              {toolOptions.map(([id, label]) => (
                <label key={id}>
                  <input
                    type="checkbox"
                    checked={tools.includes(id)}
                    onChange={(e) =>
                      setTools((old) =>
                        e.target.checked
                          ? [...old, id]
                          : old.filter((x) => x !== id),
                      )
                    }
                  />
                  {label}
                </label>
              ))}
            </div>
            <p className="muted small">
              开放工具不等于预先批准所有操作。命令执行、删除和外部写入仍会检查授权。
            </p>
          </fieldset>
          <InlineError error={error} />
          <div className="form-actions">
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => setEditing(null)}
            >
              返回
            </button>
            <button
              className="button primary"
              disabled={
                busy || !name.trim() || !role.trim() || !instructions.trim()
              }
              onClick={saveAgent}
            >
              {busy ? (
                <Loader2 className="spin" size={16} />
              ) : (
                <Check size={16} />
              )}
              保存助手
            </button>
          </div>
        </div>
      ) : (
        <>
          <p className="muted">
            {room
              ? "选择要加入这个会话的助手。发送时用 @名字 指定负责的角色。"
              : "为不同工作设置职责和工具；每位助手有独立的工作空间。"}
          </p>
          <div className="agent-dialog-list">
            {agents.map((agent) => (
              <div className="agent-dialog-row" key={agent.id}>
                {room ? (
                  <input
                    aria-label={`邀请 ${agent.name}`}
                    type="checkbox"
                    checked={members.includes(agent.id)}
                    disabled={!agent.enabled || busy}
                    onChange={(e) =>
                      setMembers((old) =>
                        e.target.checked
                          ? [...old, agent.id]
                          : old.filter((id) => id !== agent.id),
                      )
                    }
                  />
                ) : null}
                <Avatar agent={agent} />
                <div className="agent-info">
                  <strong>
                    {agent.name}
                    {!agent.enabled && <small>已停用</small>}
                  </strong>
                  <span>{agent.role}</span>
                </div>
                <button
                  className="icon-button"
                  aria-label={`编辑 ${agent.name}`}
                  onClick={() => edit(agent)}
                  disabled={busy}
                >
                  <Settings2 size={17} />
                </button>
                {!room && (
                  <button
                    className="text-button"
                    disabled={busy}
                    onClick={() => toggleAgent(agent)}
                  >
                    {agent.enabled ? "停用" : "启用"}
                  </button>
                )}
              </div>
            ))}
          </div>
          <InlineError error={error} />
          <div className="form-actions">
            <button className="button secondary" onClick={() => edit("new")}>
              <Plus size={16} />
              创建助手
            </button>
            {room && (
              <button
                className="button primary"
                disabled={busy || members.length === 0}
                onClick={saveMembers}
              >
                {busy ? (
                  <Loader2 className="spin" size={16} />
                ) : (
                  <Users size={16} />
                )}
                保存成员
              </button>
            )}
          </div>
        </>
      )}
    </Modal>
  );
}
