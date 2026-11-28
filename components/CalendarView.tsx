"use client";
import { useState } from "react";
import { CalendarDays, Check, Clock3, Loader2, Plus, X } from "lucide-react";
import type { Agent, CalendarItem, Room } from "../lib/types";
import { api, errorMessage, formatTime } from "./api";
import { EmptyState, InlineError, Modal } from "./ui";

export default function CalendarView({
  items,
  rooms,
  agents,
  onChange,
}: {
  items: CalendarItem[];
  rooms: Room[];
  agents: Agent[];
  onChange: () => void;
}) {
  const [form, setForm] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [roomId, setRoomId] = useState("");
  const [agentId, setAgentId] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState("scheduled");
  const room = rooms.find((r) => r.id === roomId);
  const members = agents.filter((a) => room?.agentIds.includes(a.id));
  const filtered = items
    .filter((i) => filter === "all" || i.status === filter)
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  function open() {
    const initial = rooms.find((r) => !r.archived);
    setRoomId(initial?.id || "");
    setAgentId(initial?.agentIds[0] || "");
    setError("");
    setForm(true);
  }
  async function save() {
    setError("");
    if (!dueAt || !Number.isFinite(new Date(dueAt).getTime())) {
      setError("请选择有效时间。");
      return;
    }
    setBusy(true);
    try {
      await api("/api/calendar", {
        method: "POST",
        body: {
          title,
          description,
          dueAt: new Date(dueAt).toISOString(),
          roomId,
          agentId,
        },
      });
      setForm(false);
      setTitle("");
      setDescription("");
      setDueAt("");
      onChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function cancel(id: string) {
    setBusy(true);
    setError("");
    try {
      await api(`/api/calendar/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      onChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="page-content">
      <div className="page-title">
        <div>
          <span className="eyebrow">到时间就继续</span>
          <h1>日程</h1>
          <p>把提醒或定时工作交给助手，结果会回到对应会话。</p>
        </div>
        <button
          className="button primary"
          onClick={open}
          disabled={!rooms.length}
        >
          <Plus size={16} />
          安排日程
        </button>
      </div>
      <div className="toolbar">
        <div className="segmented">
          {[
            ["scheduled", "已安排"],
            ["completed", "已触发"],
            ["all", "全部"],
          ].map(([value, label]) => (
            <button
              key={value}
              className={filter === value ? "selected" : ""}
              onClick={() => setFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="muted small">时间按当前设备时区显示</span>
      </div>
      <InlineError error={!form ? error : ""} />
      {filtered.length ? (
        <div className="calendar-list">
          {filtered.map((item) => (
            <article className={`calendar-card ${item.status}`} key={item.id}>
              <div className="calendar-date">
                <CalendarDays size={22} />
                <strong>{formatTime(item.dueAt)}</strong>
              </div>
              <div className="calendar-description">
                <h3>{item.title}</h3>
                <p>{item.description}</p>
                <small>
                  {agents.find((a) => a.id === item.agentId)?.name || "助手"} ·{" "}
                  {rooms.find((r) => r.id === item.roomId)?.name || "会话"}
                </small>
              </div>
              {item.status === "scheduled" ? (
                <button
                  className="button secondary small-button"
                  disabled={busy}
                  onClick={() => cancel(item.id)}
                >
                  <X size={13} />
                  取消
                </button>
              ) : (
                <span className="status-badge">
                  {item.status === "completed" ? (
                    <Check size={13} />
                  ) : (
                    <X size={13} />
                  )}{" "}
                  {item.status === "completed" ? "已触发" : "已取消"}
                </span>
              )}
            </article>
          ))}
        </div>
      ) : (
        <EmptyState icon={<CalendarDays size={30} />} title="还没有这类日程">
          可以在群里安排，也可以直接创建一个定时任务。
        </EmptyState>
      )}
      {form && (
        <Modal
          title="安排日程"
          onClose={() => {
            if (!busy) setForm(false);
          }}
        >
          <div className="form-stack">
            <label className="field-label">
              标题
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：整理本周调研进展"
                maxLength={160}
              />
            </label>
            <label className="field-label">
              让助手做什么
              <textarea
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="说明要完成的工作和交付要求。"
              />
            </label>
            <label className="field-label">
              执行时间
              <input
                type="datetime-local"
                value={dueAt}
                onChange={(e) => setDueAt(e.target.value)}
              />
            </label>
            <label className="field-label">
              结果发到
              <select
                value={roomId}
                onChange={(e) => {
                  setRoomId(e.target.value);
                  setAgentId(
                    rooms.find((r) => r.id === e.target.value)?.agentIds[0] ||
                      "",
                  );
                }}
              >
                {rooms
                  .filter((r) => !r.archived)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
              </select>
            </label>
            <label className="field-label">
              负责助手
              <select
                value={agentId}
                onChange={(e) => setAgentId(e.target.value)}
              >
                {members.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
            <InlineError error={error} />
            <button
              className="button primary"
              disabled={
                busy ||
                !title.trim() ||
                !description.trim() ||
                !dueAt ||
                !roomId ||
                !agentId
              }
              onClick={save}
            >
              {busy ? (
                <Loader2 className="spin" size={16} />
              ) : (
                <Clock3 size={16} />
              )}
              保存日程
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
